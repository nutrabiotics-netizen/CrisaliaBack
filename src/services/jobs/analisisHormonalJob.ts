import { randomUUID } from 'crypto';
import Interrogatorio from '../../models/Interrogatorio';
import { generarAnalisisHormonal } from '../ai/hormonalAgentService';
import type { FaseHormonal, TrabajoHormonal } from '../ai/hormonalFlow';

const MAX_INTENTOS = 3;
let ejecutando = false;
let temporizador: ReturnType<typeof setInterval> | undefined;

/** Reserva persistida: dos servidores no procesan el mismo trabajo; los leases vencidos se recuperan. */
export async function procesarSiguienteHormonal(fase: FaseHormonal): Promise<boolean> {
  const campo = `analisisHormonal.${fase}`;
  const ahora = new Date(), token = randomUUID();
  const doc = await Interrogatorio.findOneAndUpdate({
    ...(fase === 'fase1' ? { 'fase1.confirmada': true } : { 'fase2.estado': 'confirmada', 'fase2Reinicio.pendiente': { $ne: true } }),
    [`${campo}.intentos`]: { $lt: MAX_INTENTOS },
    $or: [
      { [`${campo}.estado`]: 'pendiente', $or: [{ [`${campo}.proximoIntento`]: { $exists: false } }, { [`${campo}.proximoIntento`]: { $lte: ahora } }] },
      { [`${campo}.estado`]: 'procesando', [`${campo}.venceEn`]: { $lte: ahora } },
    ],
  }, { $set: { [`${campo}.estado`]: 'procesando', [`${campo}.token`]: token, [`${campo}.venceEn`]: new Date(Date.now() + 360000) },
    $inc: { [`${campo}.intentos`]: 1 } }, { new: true, sort: { [`${campo}.solicitadoEn`]: 1 } })
    .select('+fuentesHormonal').lean();
  if (!doc) return false;
  const trabajo = doc.analisisHormonal![fase] as TrabajoHormonal;
  const filtro = { _id: doc._id, [`${campo}.token`]: token, [`${campo}.revision`]: trabajo.revision,
    ...(fase === 'fase2' ? { 'fase2.estado': 'confirmada', 'fase2Reinicio.pendiente': { $ne: true },
      ...(doc.fase2Generacion === undefined ? { fase2Generacion: { $exists: false } } : { fase2Generacion: doc.fase2Generacion }) } : {}) };
  try {
    const entrada = doc.fuentesHormonal?.[fase];
    if (!entrada) throw new Error('Falta la información confirmada');
    const resultado = await generarAnalisisHormonal(entrada, String(doc._id));
    await Interrogatorio.updateOne(filtro, { $set: { [`${campo}.estado`]: 'completado', [`${campo}.resultado`]: resultado,
      [`${campo}.generadoEn`]: new Date() }, $unset: { [`${campo}.token`]: 1, [`${campo}.venceEn`]: 1, [`${campo}.error`]: 1, [`${campo}.proximoIntento`]: 1 } });
  } catch {
    const reintentar = trabajo.intentos < MAX_INTENTOS;
    await Interrogatorio.updateOne(filtro, { $set: {
      [`${campo}.estado`]: reintentar ? 'pendiente' : 'error',
      [`${campo}.error`]: 'No se pudo completar la evaluación hormonal.',
      ...(reintentar ? { [`${campo}.proximoIntento`]: new Date(Date.now() + trabajo.intentos * 30000) } : {}),
    }, $unset: { [`${campo}.token`]: 1, [`${campo}.venceEn`]: 1 } });
    console.warn('[Hormonal] evaluación pendiente o fallida', { fase, intento: trabajo.intentos });
  }
  return true;
}

export async function procesarPendientesHormonales(): Promise<void> {
  if (ejecutando) return;
  ejecutando = true;
  try {
    // Si el proceso murió durante el último intento, ofrecer reintento en lugar de dejarlo procesando para siempre.
    for (const fase of ['fase1', 'fase2'] as const) {
      const c = `analisisHormonal.${fase}`;
      await Interrogatorio.updateMany({ [`${c}.estado`]: 'procesando', [`${c}.intentos`]: { $gte: MAX_INTENTOS }, [`${c}.venceEn`]: { $lte: new Date() } },
        { $set: { [`${c}.estado`]: 'error', [`${c}.error`]: 'La generación se interrumpió. Puedes reintentar.' }, $unset: { [`${c}.token`]: 1, [`${c}.venceEn`]: 1 } });
    }
    await Promise.all([procesarSiguienteHormonal('fase1'), procesarSiguienteHormonal('fase2')]);
  } catch { console.warn('[Hormonal] no se pudo consultar o actualizar la cola'); }
  finally { ejecutando = false; }
}

export function iniciarAnalisisHormonalJob(): void {
  if (temporizador) return;
  void procesarPendientesHormonales();
  temporizador = setInterval(() => { void procesarPendientesHormonales(); }, 5000);
  temporizador.unref();
}
