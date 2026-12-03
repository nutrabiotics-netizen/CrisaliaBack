import { Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../../../middleware/auth';
import Sesion from '../../../models/SesionCopilotoClinico';
import Resumen from '../../../models/ResumenCopilotoClinico';
import { bpo, citaAutorizada, liberar } from './copilotoClinicoController';

const fields = ['hallazgosMedico', 'sugerenciasIA', 'pendientes'] as const;
export function validarContenido(value: unknown): Record<typeof fields[number], string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Contenido inválido');
  const v = value as Record<string, unknown>;
  if (fields.some(k => typeof v[k] !== 'string' || (v[k] as string).length > 4000)) throw new Error('Contenido inválido');
  return Object.fromEntries(fields.map(k => [k, (v[k] as string).trim()])) as Record<typeof fields[number], string>;
}
function publico(doc: any) {
  return { id: String(doc._id), sessionId: doc.sessionId, estado: doc.estado,
    borrador: doc.borrador, contenido: doc.contenido, alcanceParcial: !!doc.alcanceParcial,
    generadoEn: doc.generadoEn, revisadoEn: doc.revisadoEn, version: doc.version || 0 };
}
function fallo(res: Response, error: unknown, message: string) {
  const status = Number((error as { status?: number })?.status);
  res.status([400, 404, 409].includes(status) ? status : 503).json({ success: false, message });
}

export async function finalizarConResumen(req: AuthRequest, res: Response): Promise<void> {
  let session: any;
  let record: any;
  let cleanup = false;
  let remoteId: string | undefined;
  let result: ReturnType<typeof publico> | undefined;
  let failure: unknown;
  try {
    const sessionId = String(req.params.sessionId || '');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) { res.status(400).json({ success: false, message: 'Sesión inválida.' }); return; }
    record = await Resumen.findOne({ sessionId, medicoId: req.userId }).select('+bpoSessionId');
    session = await Sesion.findOne({ sessionId, medicoId: req.userId });
    const citaId = record?.citaId || session?.citaId;
    if (!citaId) { res.status(404).json({ success: false, message: 'Sesión no disponible.' }); return; }
    await citaAutorizada(String(citaId), req.userId, true);
    if (record?.estado === 'borrador' || record?.estado === 'guardado') {
      res.json({ success: true, data: publico(record) }); return;
    }
    if (!record) {
      if (!session?.bpoSessionId) { res.status(409).json({ success: false, message: 'La sesión no alcanzó a iniciar.' }); return; }
      record = await Resumen.findOneAndUpdate({ sessionId, medicoId: req.userId }, { $setOnInsert: {
        sessionId, medicoId: req.userId, citaId, bpoSessionId: session.bpoSessionId, estado: 'procesando'
      } }, { upsert: true, new: true }).select('+bpoSessionId');
    }
    cleanup = true;
    remoteId = record.bpoSessionId;
    // Retirar el participante de Chime al empezar; BPO congela los intercambios
    // y detiene LiveKit antes de redactar el borrador.
    if (session) await liberar({ meetingId: session.meetingId, attendeeId: session.attendeeId });
    const remote = await bpo<{ resumen: unknown; alcanceParcial: boolean }>(
      `/${encodeURIComponent(remoteId!)}/resumen`, 'POST', {}, 90000);
    const contenido = validarContenido(remote.resumen);
    record = await Resumen.findOneAndUpdate({ _id: record._id, medicoId: req.userId, estado: { $ne: 'guardado' } },
      { $set: { estado: 'borrador', borrador: contenido, alcanceParcial: remote.alcanceParcial === true, generadoEn: new Date() } },
      { new: true, runValidators: true });
    if (!record) throw new Error('El resumen cambió durante la generación');
    result = publico(record);
  } catch (error) {
    failure = error;
    if (record) {
      try { await Resumen.updateOne({ _id: record._id, medicoId: req.userId, estado: { $in: ['procesando', 'error'] } }, { $set: { estado: 'error' } }); }
      catch { /* no exponer errores de base de datos con contenido clínico */ }
    }
  } finally {
    if (cleanup) {
      // BPO conserva solo el snapshot temporal solicitado para el resumen;
      // DELETE sigue siendo seguro aunque la llamada de generación haya fallado.
      try { await liberar({ bpoSessionId: remoteId || session?.bpoSessionId,
        meetingId: session?.meetingId, attendeeId: session?.attendeeId }); } catch { /* el lease limita una desconexión remota */ }
      try { await Sesion.updateOne({ sessionId: req.params.sessionId, medicoId: req.userId },
        { $set: { activa: false }, $unset: { bpoSessionId: '', meetingId: '', attendeeId: '' } }); }
      catch { failure = new Error('No se confirmó el cierre'); }
    }
  }
  if (failure) fallo(res, failure, 'No se pudo completar el resumen y el cierre. Puedes reintentar recuperar el resumen durante los próximos 30 minutos.');
  else res.json({ success: true, data: result });
}

export async function listarResumenes(req: AuthRequest, res: Response): Promise<void> {
  try {
    const cita = await citaAutorizada(req.params.citaId, req.userId, true);
    const docs = await Resumen.find({ citaId: req.params.citaId, medicoId: req.userId }).sort({ createdAt: -1 }).limit(100);
    res.json({ success: true, data: docs.map(publico), consultaCerrada: ['cancelada', 'completada'].includes(cita.estado) });
  } catch (error) { fallo(res, error, 'No se pudieron consultar los resúmenes de esta consulta.'); }
}

export async function guardarResumen(req: AuthRequest, res: Response): Promise<void> {
  try {
    if (!mongoose.isValidObjectId(req.params.resumenId)) { res.status(400).json({ success: false, message: 'Resumen inválido.' }); return; }
    const doc = await Resumen.findOne({ _id: req.params.resumenId, medicoId: req.userId });
    if (!doc) { res.status(404).json({ success: false, message: 'Resumen no disponible.' }); return; }
    await citaAutorizada(String(doc.citaId), req.userId);
    let contenido;
    try { contenido = validarContenido(req.body?.contenido); }
    catch { res.status(422).json({ success: false, message: 'Revisa los tres apartados; cada uno admite hasta 4000 caracteres.' }); return; }
    if (req.body?.revisado !== true || !Number.isInteger(req.body?.version) || req.body.version < 0 || !Object.values(contenido).some(Boolean)) {
      res.status(422).json({ success: false, message: 'Revisa el borrador y confirma su contenido antes de guardarlo.' }); return;
    }
    const saved = await Resumen.findOneAndUpdate({ _id: doc._id, medicoId: req.userId, estado: 'borrador', version: req.body.version },
      { $set: { contenido, estado: 'guardado', revisadoEn: new Date(), revisadoPor: req.userId }, $inc: { version: 1 } },
      { new: true, runValidators: true });
    if (!saved) { res.status(409).json({ success: false, message: 'El resumen ya cambió o fue guardado. Recarga para ver su estado.' }); return; }
    res.json({ success: true, data: publico(saved) });
  } catch (error) { fallo(res, error, 'No se pudo guardar el resumen. Comprueba que la consulta siga abierta.'); }
}
