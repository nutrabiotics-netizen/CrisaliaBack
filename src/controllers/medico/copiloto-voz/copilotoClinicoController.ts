import { randomUUID } from 'crypto';
import { Response } from 'express';
import mongoose from 'mongoose';
import { CreateAttendeeCommand, DeleteAttendeeCommand } from '@aws-sdk/client-chime-sdk-meetings';
import { chimeClient } from '../../../config/awsConfig';
import { AuthRequest } from '../../../middleware/auth';
import Cita from '../../../models/Cita';
import Meeting from '../../../models/Meeting';
import Interrogatorio from '../../../models/Interrogatorio';
import Sesion from '../../../models/SesionCopilotoClinico';
import { contextoClinico } from '../../../services/medico/copiloto-voz/contextoClinico';

class ErrorCopiloto extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function configuracion() {
  const base = (process.env.COPILOTO_BPO_API_URL || '').replace(/\/$/, '');
  const agent = process.env.COPILOTO_BPO_AGENT_ID || '';
  const key = process.env.COPILOTO_BPO_API_KEY || '';
  if (!base || !agent || !key) throw new ErrorCopiloto(503, 'Falta configurar la conexión del copiloto con BPO.');
  const url = new URL(base);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new ErrorCopiloto(503, 'La conexión de BPO requiere HTTPS.');
  }
  if (!/^[a-f0-9]{24}$/i.test(agent)) throw new ErrorCopiloto(503, 'El ID del agente BPO no es válido.');
  return { base, agent, key };
}

export async function bpo<T>(path: string, method: string, body?: unknown, timeoutMs = 15000): Promise<T> {
  const cfg = configuracion();
  let response;
  try {
    response = await fetch(`${cfg.base}/copiloto-clinico/${cfg.agent}/sesiones${path}`, {
      method, headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs)
    });
  } catch {
    throw new ErrorCopiloto(503, 'No se pudo conectar con BPO. Comprueba que el backend esté iniciado y que la URL configurada sea accesible.');
  }
  if (!response.ok) {
    const error = await response.json().catch(() => null) as { detail?: unknown } | null;
    // Solo traducir errores conocidos: las respuestas remotas pueden contener datos sensibles.
    let message = 'BPO no pudo completar la operación del copiloto. Revisa la configuración del servicio.';
    if (response.status === 404) {
      message = path ? 'La sesión del copiloto ya no está disponible en BPO.'
        : 'El BPO configurado no tiene disponible la ruta del copiloto. Revisa la URL de BPO y que esté ejecutando los cambios del copiloto.';
    } else if (response.status === 401 || response.status === 403) {
      message = 'BPO rechazó el acceso al copiloto. Revisa la clave de API externa y que el agente clínico esté habilitado.';
    } else if (response.status === 410) {
      message = 'La sesión del copiloto venció. Vuelve a invitarlo a la consulta.';
    } else if (response.status === 503) {
      if (error?.detail === 'Configura el token del servidor de voz de BPO') {
        message = 'Falta configurar la conexión con el servidor de voz de BPO (VOICE_TOKEN).';
      } else if (error?.detail === 'No se pudo conectar con el servidor de voz de BPO') {
        message = 'BPO está disponible, pero no pudo conectar con el servidor de voz. Si estás probando localmente, comprueba que el túnel de voz esté activo y vuelve a invitar al copiloto.';
      } else if (error?.detail === 'El servidor LiveKit/Deepgram no pudo atender la sesión clínica') {
        message = 'El servidor de voz no pudo iniciar el copiloto. Revisa su configuración y que tenga habilitado el servicio clínico.';
      } else if (error?.detail === 'Configura el modelo conversacional de BPO'
        || error?.detail === 'La autenticación de Lambda requiere la integración AWS de este tenant') {
        message = 'Falta configurar la integración de IA del agente en BPO.';
      }
    }
    throw new ErrorCopiloto(503, message);
  }
  return response.json() as Promise<T>;
}

export async function citaAutorizada(citaId: unknown, medicoId?: string, permitirFinalizada = false) {
  if (typeof citaId !== 'string' || !mongoose.isValidObjectId(citaId)) throw new ErrorCopiloto(400, 'Cita inválida.');
  const cita = await Cita.findOne({ _id: citaId, medicoId });
  if (!cita) throw new ErrorCopiloto(404, 'Consulta no disponible.');
  if (!permitirFinalizada && ['cancelada', 'completada'].includes(cita.estado)) throw new ErrorCopiloto(409, 'La consulta ya terminó.');
  return cita;
}

type Recursos = { bpoSessionId?: string | null; meetingId?: string | null; attendeeId?: string | null };
export async function liberar(session: Recursos): Promise<void> {
  const jobs: Promise<unknown>[] = [];
  if (session.bpoSessionId) jobs.push(bpo(`/${encodeURIComponent(session.bpoSessionId)}`, 'DELETE'));
  if (session.meetingId && session.attendeeId) jobs.push(chimeClient.send(new DeleteAttendeeCommand({
    MeetingId: session.meetingId, AttendeeId: session.attendeeId
  })).catch((error: { name?: string }) => {
    if (error.name !== 'NotFoundException') throw error;
  }));
  const results = await Promise.allSettled(jobs);
  if (results.some(r => r.status === 'rejected')) throw new ErrorCopiloto(503, 'No se pudo completar el cierre remoto del copiloto. Vuelve a intentar retirarlo.');
}

function fallo(res: Response, error: unknown): void {
  res.status(error instanceof ErrorCopiloto ? error.status : 500).json({ success: false,
    message: error instanceof ErrorCopiloto ? error.message : 'No se pudo conectar el copiloto clínico.' });
}

export async function iniciarCopilotoClinico(req: AuthRequest, res: Response): Promise<void> {
  const sessionId = randomUUID();
  const resources: Recursos = {};
  let claimed = false;
  try {
    configuracion();
    const cita = await citaAutorizada(req.body?.citaId, req.userId);
    const meeting = cita.modalidad === 'virtual' ? await Meeting.findOne({
      meetingId: cita.meetingId, citaId: cita._id, status: { $in: ['created', 'active'] }
    }) : null;
    if (cita.modalidad === 'virtual' && (!meeting || req.body?.meetingId !== cita.meetingId)) {
      throw new ErrorCopiloto(409, 'Conéctate a la llamada de esta consulta antes de invitar al copiloto.');
    }
    const preconsulta = await Interrogatorio.findOne({ pacienteId: cita.pacienteId,
      ...(cita.prellenadoHCIA?.interrogatorioId ? { _id: cita.prellenadoHCIA.interrogatorioId } : { estado: 'completado' })
    }).sort({ updatedAt: -1 }).select('analisisIA historiaClinica alertaMedica objetivos').lean();
    let contexto: Record<string, unknown>;
    try {
      contexto = contextoClinico(cita.modalidad, cita.motivoConsulta, cita.prellenadoHCIA?.campos, preconsulta, req.body?.borrador);
    } catch (error) { throw new ErrorCopiloto(422, (error as Error).message); }
    const previous = await Sesion.findOne({ citaId: cita._id });
    if (previous?.activa && previous.leaseUntil > new Date()) throw new ErrorCopiloto(409, 'Ya hay un copiloto activo en esta consulta.');
    if (previous) await liberar(previous);
    try {
      await Sesion.findOneAndUpdate({ citaId: cita._id, $or: [{ activa: false }, { leaseUntil: { $lte: new Date() } }] }, {
        $set: { sessionId, medicoId: req.userId, activa: true, leaseUntil: new Date(Date.now() + 60000),
          expiresAt: new Date(Date.now() + 2 * 3600000) },
        $unset: { bpoSessionId: '', attendeeId: '', meetingId: '' }
      }, { upsert: true, new: true });
      claimed = true;
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw new ErrorCopiloto(409, 'Ya hay un copiloto iniciándose en esta consulta.');
      throw error;
    }
    const remote = await bpo<{ session_id: string; livekit: { url: string; token: string; room: string; bot_identity: string } }>('', 'POST', { contexto });
    resources.bpoSessionId = remote.session_id;
    let attendee;
    if (meeting) {
      const result = await chimeClient.send(new CreateAttendeeCommand({ MeetingId: meeting.meetingId,
        ExternalUserId: `copiloto-${sessionId}`, Capabilities: { Audio: 'Send', Video: 'None', Content: 'None' } }));
      attendee = result.Attendee;
      if (!attendee?.AttendeeId) throw new Error('Chime no creó el participante');
      resources.meetingId = meeting.meetingId;
      resources.attendeeId = attendee.AttendeeId;
    }
    await Sesion.updateOne({ sessionId }, { $set: resources });
    res.json({ success: true, data: { sessionId, livekit: remote.livekit,
      meeting: meeting?.meetingData, attendee, modalidad: cita.modalidad } });
  } catch (error) {
    if (claimed) {
      try {
        await liberar(resources);
        await Sesion.updateOne({ sessionId }, { $set: { activa: false }, $unset: { bpoSessionId: '', attendeeId: '', meetingId: '' } });
      } catch {
        await Sesion.updateOne({ sessionId }, { $set: { ...resources, leaseUntil: new Date() } });
      }
    }
    fallo(res, error);
  }
}

export async function cerrarCopilotoClinico(req: AuthRequest, res: Response): Promise<void> {
  try {
    const session = await Sesion.findOne({ sessionId: req.params.sessionId, medicoId: req.userId });
    if (session) {
      await liberar(session);
      await Sesion.updateOne({ sessionId: session.sessionId }, { $set: { activa: false },
        $unset: { bpoSessionId: '', attendeeId: '', meetingId: '' } });
    }
    res.json({ success: true });
  } catch (error) { fallo(res, error); }
}

export async function mantenerCopilotoClinico(req: AuthRequest, res: Response): Promise<void> {
  try {
    const session = await Sesion.findOne({ sessionId: req.params.sessionId, medicoId: req.userId, activa: true,
      leaseUntil: { $gt: new Date() }, expiresAt: { $gt: new Date() } });
    if (!session) throw new ErrorCopiloto(410, 'La sesión del copiloto venció.');
    try {
      await citaAutorizada(String(session.citaId), req.userId);
      if (session.meetingId && !await Meeting.exists({ meetingId: session.meetingId, status: { $in: ['created', 'active'] } })) {
        throw new ErrorCopiloto(410, 'La llamada terminó.');
      }
    } catch (error) { await liberar(session); throw error; }
    if (!session.bpoSessionId) throw new ErrorCopiloto(410, 'La sesión no terminó de iniciar.');
    await bpo(`/${encodeURIComponent(session.bpoSessionId)}/latido`, 'POST', {});
    await Sesion.updateOne({ sessionId: session.sessionId, activa: true }, { $set: { leaseUntil: new Date(Date.now() + 60000) } });
    res.json({ success: true });
  } catch (error) { fallo(res, error); }
}
