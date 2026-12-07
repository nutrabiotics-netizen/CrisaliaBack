import { randomUUID } from 'crypto';
import type { Response } from 'express';
import type { AuthRequest } from '../../middleware/auth';
import Interrogatorio from '../../models/Interrogatorio';
import Sesion from '../../models/SesionInterrogatorioVoz';
import { snapshotInterrogatorioVoz } from '../../services/paciente/interrogatorioVozFlow';
import { AppError, handleError } from '../../utils/errors';

function configuracion() {
  const base = (process.env.INTERROGATORIO_BPO_API_URL || process.env.COPILOTO_BPO_API_URL || '').replace(/\/$/, '');
  const agent = process.env.INTERROGATORIO_BPO_AGENT_ID || '';
  const key = process.env.INTERROGATORIO_BPO_API_KEY || '';
  if (!base || !/^[a-f\d]{24}$/i.test(agent) || !key) throw new AppError('La conversación por voz todavía no está configurada.', 503);
  let url: URL;
  try { url = new URL(base); } catch { throw new AppError('La conexión de voz no está configurada correctamente.', 503); }
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) throw new AppError('La conexión de voz requiere HTTPS.', 503);
  return { base, agent, key };
}

export async function llamarInterrogatorioBPO(path: string, method: string, body?: unknown): Promise<any> {
  const cfg = configuracion();
  let response: globalThis.Response;
  try {
    response = await fetch(`${cfg.base}/interrogatorio-voz/${cfg.agent}/sesiones${path}`, {
      method, headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
  } catch { throw new AppError('No pudimos conectar la voz. Puedes seguir respondiendo en pantalla.', 503); }
  if (!response.ok) throw new AppError(response.status === 410 ? 'La sesión de voz venció. Vuelve a conectarla.'
    : 'El servicio de voz no pudo completar la operación. Puedes reintentar.', response.status === 410 ? 410 : 503);
  return response.json();
}

async function documento(req: AuthRequest) {
  const id = req.params.interrogatorioId;
  if (!req.userId) throw new AppError('No autenticado', 401);
  if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) throw new AppError('Interrogatorio inválido', 400);
  const doc = await Interrogatorio.findOne({ _id: id, pacienteId: req.userId, tipo: 'primera_vez' }).lean();
  if (!doc) throw new AppError('Interrogatorio no disponible', 404);
  return doc;
}

export const iniciarInterrogatorioVoz = async (req: AuthRequest, res: Response): Promise<void> => {
  const sessionId = randomUUID();
  let claimed = false;
  let remoteId: string | undefined;
  try {
    configuracion();
    const doc = await documento(req);
    const snapshot = snapshotInterrogatorioVoz(doc, req.body?.vista);
    const anterior = await Sesion.findOne({ interrogatorioId: doc._id });
    if (anterior?.activa && anterior.leaseUntil > new Date()) throw new AppError('Ya hay una conversación activa para esta entrevista.', 409);
    if (anterior?.bpoSessionId) await llamarInterrogatorioBPO(`/${encodeURIComponent(anterior.bpoSessionId)}`, 'DELETE');
    try {
      await Sesion.findOneAndUpdate({ interrogatorioId: doc._id, $or: [{ activa: false }, { leaseUntil: { $lte: new Date() } }] }, {
        $set: { sessionId, pacienteId: req.userId, activa: true, sequence: 0, leaseUntil: new Date(Date.now() + 60000), expiresAt: new Date(Date.now() + 7200000) },
        $unset: { bpoSessionId: '' },
      }, { upsert: true, new: true });
      claimed = true;
    } catch (error: any) {
      if (error.code === 11000) throw new AppError('Ya se está iniciando la conversación.', 409);
      throw error;
    }
    const remote = await llamarInterrogatorioBPO('', 'POST', { snapshot });
    remoteId = remote.session_id;
    if (typeof remoteId !== 'string' || !/^[\w-]{32}$/.test(remoteId) || !remote.livekit?.token || !remote.livekit?.url) throw new AppError('El servicio de voz no entregó una sesión válida.', 503);
    await Sesion.updateOne({ sessionId }, { $set: { bpoSessionId: remoteId } });
    res.json({ success: true, data: { sessionId, livekit: remote.livekit, snapshot } });
  } catch (error: any) {
    if (claimed) {
      let cerrada = !remoteId;
      if (remoteId) try { await llamarInterrogatorioBPO(`/${encodeURIComponent(remoteId)}`, 'DELETE'); cerrada = true; } catch { /* expiración remota */ }
      try { await Sesion.updateOne({ sessionId }, { $set: { activa: false, leaseUntil: new Date(), ...(cerrada ? {} : { bpoSessionId: remoteId }) } }); }
      catch { /* La reserva local y la sesión remota expiran sin latidos. */ }
    }
    handleError(error, res);
  }
};

async function sesion(req: AuthRequest) {
  if (!req.userId) throw new AppError('No autenticado', 401);
  if (!/^[a-f\d]{24}$/i.test(String(req.params.interrogatorioId)) || typeof req.params.sessionId !== 'string'
    || !/^[a-f\d-]{36}$/i.test(req.params.sessionId)) throw new AppError('Sesión inválida', 400);
  const session = await Sesion.findOne({ sessionId: req.params.sessionId, interrogatorioId: req.params.interrogatorioId,
    pacienteId: req.userId, activa: true, leaseUntil: { $gt: new Date() }, expiresAt: { $gt: new Date() } });
  if (!session?.bpoSessionId) throw new AppError('La sesión de voz venció. Vuelve a conectarla.', 410);
  return session;
}

export const sincronizarInterrogatorioVoz = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const session = await sesion(req);
    const snapshot = snapshotInterrogatorioVoz(await documento(req), req.body?.vista);
    const siguiente = await Sesion.findOneAndUpdate({ sessionId: session.sessionId, activa: true }, { $inc: { sequence: 1 } }, { new: true });
    if (!siguiente) throw new AppError('La sesión terminó.', 410);
    await llamarInterrogatorioBPO(`/${encodeURIComponent(session.bpoSessionId!)}/estado`, 'PUT', { snapshot, sequence: siguiente.sequence });
    res.json({ success: true, data: { snapshot } });
  } catch (error: any) { handleError(error, res); }
};

export const latidoInterrogatorioVoz = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const session = await sesion(req);
    await documento(req);
    await llamarInterrogatorioBPO(`/${encodeURIComponent(session.bpoSessionId!)}/latido`, 'POST', {});
    await Sesion.updateOne({ sessionId: session.sessionId, activa: true }, { $set: { leaseUntil: new Date(Date.now() + 60000) } });
    res.json({ success: true });
  } catch (error: any) { handleError(error, res); }
};

export const cerrarInterrogatorioVoz = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const session = await Sesion.findOne({ sessionId: req.params.sessionId, interrogatorioId: req.params.interrogatorioId, pacienteId: req.userId });
    if (session) {
      if (session.bpoSessionId) await llamarInterrogatorioBPO(`/${encodeURIComponent(session.bpoSessionId)}`, 'DELETE');
      await Sesion.updateOne({ sessionId: session.sessionId }, { $set: { activa: false }, $unset: { bpoSessionId: '' } });
    }
    res.json({ success: true });
  } catch (error: any) { handleError(error, res); }
};
