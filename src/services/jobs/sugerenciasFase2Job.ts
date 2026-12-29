import { randomUUID } from 'crypto';
import { preliminaresActivas } from '../../config/sugerenciasPreliminares';
import Interrogatorio from '../../models/Interrogatorio';
import { cargarClasificadorProductos } from '../ai/catalogoClasificacionService';
import { recomendarMedicamentosConsulta } from '../ai/crisaliaAgentService';
import { enriquecerLaboratorios } from '../ai/laboratoriosSugeridos';
import { entradaTerapeutica, FASE_CONFIRMADA, filtroTrabajo } from '../ai/sugerenciasTerapeuticas';

const MAX_INTENTOS = 3;
let temporizador: ReturnType<typeof setInterval> | undefined;
let activo = false;

// La reserva se comparte entre las instancias del API y el servidor de transcripción.
// Las escrituras internas no cambian el orden de las preconsultas del paciente.
export async function procesarSugerenciasFase2(): Promise<void> {
  if (activo || !preliminaresActivas()) return;
  activo = true;
  try {
    const ahora = new Date(), token = randomUUID();
    const doc = await Interrogatorio.findOneAndUpdate({
      ...FASE_CONFIRMADA,
      $or: [
        { 'sugerenciasFase2.estado': 'pendiente', $or: [
          { 'sugerenciasFase2.proximoIntento': { $exists: false } },
          { 'sugerenciasFase2.proximoIntento': { $lte: ahora } },
        ] },
        { 'sugerenciasFase2.estado': 'procesando', 'sugerenciasFase2.venceEn': { $lte: ahora } },
      ],
    }, {
      $set: { 'sugerenciasFase2.estado': 'procesando', 'sugerenciasFase2.token': token,
        'sugerenciasFase2.venceEn': new Date(Date.now() + 720_000) },
      $inc: { 'sugerenciasFase2.intentos': 1 },
    }, { new: true, sort: { 'sugerenciasFase2.solicitadoEn': 1 }, timestamps: false }).select('+sugerenciasFase2').lean();
    if (!doc) return;
    const { intentos } = doc.sugerenciasFase2!;
    const filtro = { _id: doc._id, ...filtroTrabajo(doc), 'sugerenciasFase2.token': token };
    const liberar = { 'sugerenciasFase2.token': 1, 'sugerenciasFase2.venceEn': 1 };
    try {
      // Incluye la recuperación de una interrupción durante el último intento.
      if (intentos > MAX_INTENTOS) throw new Error('INTENTOS_AGOTADOS');
      const clasificador = await cargarClasificadorProductos();
      const sugerencias = await recomendarMedicamentosConsulta({
        entrevistaConfirmada: entradaTerapeutica(doc, 'preliminar'),
        instruccionesClasificacion: clasificador.instrucciones, timeoutMs: 600_000,
      });
      const resultado = clasificador.resultado(await enriquecerLaboratorios(sugerencias));
      const escritura = await Interrogatorio.updateOne(filtro, {
        $set: { 'sugerenciasFase2.estado': 'completado', 'sugerenciasFase2.resultado': resultado, 'sugerenciasFase2.generadoEn': new Date() },
        $unset: { ...liberar, 'sugerenciasFase2.proximoIntento': 1 },
      }, { timestamps: false });
      console.info('[SugerenciasFase2] generación terminada', { ms: Date.now() - ahora.getTime(), intentos, vigente: !!escritura.matchedCount });
    } catch {
      const reintentar = intentos < MAX_INTENTOS;
      await Interrogatorio.updateOne(filtro, { $set: {
        'sugerenciasFase2.estado': reintentar ? 'pendiente' : 'error',
        ...(reintentar ? { 'sugerenciasFase2.proximoIntento': new Date(Date.now() + intentos * 30_000) } : {}),
      }, $unset: liberar }, { timestamps: false });
      console.warn('[SugerenciasFase2] generación fallida', { intentos, reintentar });
    }
  } catch {
    console.warn('[SugerenciasFase2] no se pudo procesar la cola');
  } finally { activo = false; }
}

export function iniciarSugerenciasFase2Job(): void {
  if (temporizador || !preliminaresActivas()) return;
  void procesarSugerenciasFase2();
  temporizador = setInterval(() => { void procesarSugerenciasFase2(); }, 5000);
  temporizador.unref();
}
