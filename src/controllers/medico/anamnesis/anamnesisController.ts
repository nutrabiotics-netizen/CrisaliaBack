/**
 * anamnesisController.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * MD-2 — El médico consulta y anota sobre el interrogatorio / anamnesis
 * de sus pacientes.
 *
 * Rutas:
 *   GET  /medico/anamnesis/paciente/:pacienteId        → listado de interrogatorios
 *   GET  /medico/anamnesis/:interrogatorioId           → detalle completo
 *   PUT  /medico/anamnesis/:interrogatorioId/notas     → guardar/actualizar notas médico
 */

import { Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../../../middleware/auth';
import Cita from '../../../models/Cita';
import Interrogatorio from '../../../models/Interrogatorio';
import Paciente from '../../../models/Paciente';
import CompartirHistorial from '../../../models/CompartirHistorial';
import { AppError, handleError } from '../../../utils/errors';
import { registrarAccion } from '../../../utils/auditoriaHelper';
import { filtrarEntradaHormonal, prepararAnalisisHormonal, type FaseHormonal } from '../../../services/ai/hormonalFlow';
import { borradorHistoricoVigente, vistaTerapeutica } from '../../../services/ai/sugerenciasTerapeuticas';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Verifica que el paciente esté asociado al médico por cita O por historial compartido. */
async function verificarPacienteDelMedico(
  medicoId: string,
  pacienteId: string
): Promise<boolean> {
  const [cita, compartido] = await Promise.all([
    Cita.findOne({
      medicoId: new mongoose.Types.ObjectId(medicoId),
      pacienteId: new mongoose.Types.ObjectId(pacienteId)
    }).select('_id').lean(),
    CompartirHistorial.findOne({
      medicoId,
      pacienteId,
      activo: true,
      secciones: 'interrogatorio',
    }).select('_id').lean(),
  ]);
  return cita !== null || compartido !== null;
}

// ─── Controladores ───────────────────────────────────────────────────────────

export const obtenerSugerenciasTerapeuticas = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { interrogatorioId } = req.params;
    const { citaId } = req.query;
    if (!req.userId) throw new AppError('No autorizado.', 401);
    if (!mongoose.isObjectIdOrHexString(interrogatorioId) ||
        (citaId !== undefined && (typeof citaId !== 'string' || !mongoose.isObjectIdOrHexString(citaId)))) {
      throw new AppError('Identificador inválido.', 400);
    }
    const doc = await Interrogatorio.findById(interrogatorioId)
      .select('pacienteId tipo progreso estado fase2.estado fase2Reinicio.pendiente sugerenciasFase2').lean();
    if (!doc) throw new AppError('Interrogatorio no encontrado.', 404);
    const autorizado = citaId
      ? await Cita.exists({ _id: citaId, medicoId: req.userId, pacienteId: doc.pacienteId })
      : await verificarPacienteDelMedico(req.userId, String(doc.pacienteId));
    if (!autorizado) throw new AppError('Sin acceso a esta preconsulta.', 403);
    const vigente = doc.sugerenciasFase2?.fechaInterrogatorioHistorico ? borradorHistoricoVigente(doc)
      : doc.estado === 'completado' && doc.fase2?.estado === 'confirmada' && !doc.fase2Reinicio?.pendiente;
    res.set('Cache-Control', 'private, no-store');
    res.json({ success: true, data: vistaTerapeutica(vigente ? doc.sugerenciasFase2 : undefined, citaId) });
  } catch (err: any) { handleError(err, res); }
};

/** Recupera trabajos fallidos o permite generar el hormonal de entrevistas anteriores, siempre con autorización clínica. */
export const reintentarAnalisisHormonal = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const fase = req.body?.fase as FaseHormonal;
    if (fase !== 'fase1' && fase !== 'fase2') throw new AppError('Fase inválida.', 400);
    if (!req.userId) throw new AppError('No autorizado.', 401);
    const doc = await Interrogatorio.findById(req.params.interrogatorioId).select('+fuentesHormonal').lean();
    if (!doc) throw new AppError('Interrogatorio no encontrado.', 404);
    if (!await verificarPacienteDelMedico(req.userId, String(doc.pacienteId))) throw new AppError('Paciente no pertenece a este médico.', 403);
    if (doc.fase2Reinicio?.pendiente || (fase === 'fase1' ? !doc.fase1?.confirmada : doc.fase2?.estado !== 'confirmada'))
      throw new AppError('Primero debe confirmarse esta fase del interrogatorio.', 409);
    const previo = doc.analisisHormonal?.[fase];
    if (previo && previo.estado !== 'error') {
      res.json({ success: true, data: { fase, estado: previo.estado } }); return;
    }
    const campos = prepararAnalisisHormonal(doc, fase, doc.respuestas || {}, (fase === 'fase1' ? doc.fase1?.version : doc.fase2?.version) || 0);
    // Conservar las respuestas de la confirmación original y quitar conclusiones de copias anteriores.
    const fuente = doc.fuentesHormonal?.[fase];
    if (fuente) campos[`fuentesHormonal.${fase}`] = filtrarEntradaHormonal(fuente);
    const campo = `analisisHormonal.${fase}`;
    const actualizado = await Interrogatorio.findOneAndUpdate({ _id: doc._id,
      ...(previo ? { [`${campo}.revision`]: previo.revision, [`${campo}.estado`]: 'error' } : { [campo]: { $exists: false } }),
      ...(doc.fase2Generacion === undefined ? { fase2Generacion: { $exists: false } } : { fase2Generacion: doc.fase2Generacion }),
      'fase2Reinicio.pendiente': { $ne: true },
      ...(fase === 'fase1' ? { 'fase1.version': doc.fase1!.version, 'fase1.confirmada': true } : { 'fase2.version': doc.fase2!.version, 'fase2.estado': 'confirmada' }),
    }, { $set: campos }, { new: true }).lean();
    if (!actualizado) throw new AppError('La entrevista cambió. Actualiza el modal.', 409);
    await registrarAccion(req, 'actualizar', 'Interrogatorio', String(doc._id), undefined, { analisis: 'hormonal', fase });
    res.status(202).json({ success: true, data: { fase, estado: 'pendiente' } });
  } catch (err: any) { handleError(err, res); }
};

/**
 * GET /medico/anamnesis/paciente/:pacienteId
 * Lista todos los interrogatorios del paciente (más reciente primero).
 */
export const listarAnamnesisDelPaciente = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const medicoId = req.userId!;
    const { pacienteId } = req.params;

    const esMiPaciente = await verificarPacienteDelMedico(medicoId, String(pacienteId));
    if (!esMiPaciente) {
      res.status(403).json({ success: false, message: 'Paciente no pertenece a este médico' });
      return;
    }

    const paciente = await Paciente.findById(pacienteId)
      .select('nombre apellido email foto')
      .lean();

    const interrogatorios = await Interrogatorio.find({ pacienteId })
      .sort({ createdAt: -1 })
      .select('_id tipo estado progreso analisisIA observacionesIA preguntasSugeridasMedico sintesisCaso objetivos notasMedico notasHistorial respuestas historiaClinica alertaMedica revisadoPorMedico revisadoEn recomendacionAutomatica.llamadoAccion perfilRadar.generadoEn analisisHormonal.fase1.estado analisisHormonal.fase2.estado createdAt updatedAt')
      .lean();

    res.json({
      success: true,
      data: { paciente, interrogatorios }
    });
  } catch (err: any) {
    handleError(err, res);
  }
};

/**
 * GET /medico/anamnesis/:interrogatorioId
 * Devuelve el interrogatorio completo (respuestas, IA, notas médico).
 */
export const obtenerAnamnesisDetalle = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const medicoId = req.userId!;
    const { interrogatorioId } = req.params;

    const interrogatorio = await Interrogatorio.findById(interrogatorioId).lean();
    if (!interrogatorio) {
      res.status(404).json({ success: false, message: 'Interrogatorio no encontrado' });
      return;
    }

    const pacienteId = interrogatorio.pacienteId.toString();
    const esMiPaciente = await verificarPacienteDelMedico(medicoId, pacienteId);
    if (!esMiPaciente) {
      res.status(403).json({ success: false, message: 'Paciente no pertenece a este médico' });
      return;
    }

    const paciente = await Paciente.findById(pacienteId)
      .select('nombre apellido email foto fechaNacimiento genero')
      .lean();

    res.json({
      success: true,
      data: { interrogatorio, paciente }
    });
  } catch (err: any) {
    handleError(err, res);
  }
};

/**
 * PUT /medico/anamnesis/:interrogatorioId/notas
 * El médico guarda o actualiza sus propias notas clínicas sobre la anamnesis.
 * Body: { notas: string }
 */
export const guardarNotasMedico = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const medicoId = req.userId!;
    const { interrogatorioId } = req.params;
    const { notas } = req.body;

    if (typeof notas !== 'string') {
      res.status(400).json({ success: false, message: 'El campo "notas" es requerido y debe ser texto.' });
      return;
    }

    const interrogatorio = await Interrogatorio.findById(interrogatorioId).lean();
    if (!interrogatorio) {
      res.status(404).json({ success: false, message: 'Interrogatorio no encontrado' });
      return;
    }

    const esMiPaciente = await verificarPacienteDelMedico(
      medicoId,
      interrogatorio.pacienteId.toString()
    );
    if (!esMiPaciente) {
      res.status(403).json({ success: false, message: 'Paciente no pertenece a este médico' });
      return;
    }

    const nuevaNota = { texto: notas.trim(), creadoEn: new Date() };

    const actualizado = await Interrogatorio.findByIdAndUpdate(
      interrogatorioId,
      { $push: { notasHistorial: nuevaNota } },
      { new: true }
    ).select('_id notasHistorial updatedAt');

    res.json({
      success: true,
      message: 'Nota agregada correctamente',
      data: actualizado
    });
  } catch (err: any) {
    handleError(err, res);
  }
};

export const editarNotaMedico = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const medicoId = req.userId!;
    const interrogatorioId = String(req.params.interrogatorioId);
    const notaId = String(req.params.notaId);
    const { texto } = req.body;

    if (typeof texto !== 'string' || !texto.trim()) {
      res.status(400).json({ success: false, message: 'El campo "texto" es requerido.' });
      return;
    }

    const interrogatorio = await Interrogatorio.findById(interrogatorioId).lean();
    if (!interrogatorio) { res.status(404).json({ success: false, message: 'Interrogatorio no encontrado' }); return; }

    const esMiPaciente = await verificarPacienteDelMedico(medicoId, interrogatorio.pacienteId.toString());
    if (!esMiPaciente) { res.status(403).json({ success: false, message: 'Acceso no autorizado' }); return; }

    if (!mongoose.Types.ObjectId.isValid(notaId)) {
      res.status(400).json({ success: false, message: 'ID de nota inválido' });
      return;
    }

    const actualizado = await Interrogatorio.findOneAndUpdate(
      { _id: interrogatorioId, 'notasHistorial._id': new mongoose.Types.ObjectId(String(notaId)) },
      { $set: { 'notasHistorial.$.texto': texto.trim() } },
      { new: true }
    ).select('_id notasHistorial updatedAt');

    if (!actualizado) { res.status(404).json({ success: false, message: 'Nota no encontrada' }); return; }

    res.json({ success: true, message: 'Nota actualizada', data: actualizado });
  } catch (err: any) {
    handleError(err, res);
  }
};

export const eliminarNotaMedico = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const medicoId = req.userId!;
    const interrogatorioId = String(req.params.interrogatorioId);
    const notaId = String(req.params.notaId);

    const interrogatorio = await Interrogatorio.findById(interrogatorioId).lean();
    if (!interrogatorio) { res.status(404).json({ success: false, message: 'Interrogatorio no encontrado' }); return; }

    const esMiPaciente = await verificarPacienteDelMedico(medicoId, interrogatorio.pacienteId.toString());
    if (!esMiPaciente) { res.status(403).json({ success: false, message: 'Acceso no autorizado' }); return; }

    if (!mongoose.Types.ObjectId.isValid(notaId)) {
      res.status(400).json({ success: false, message: 'ID de nota inválido' });
      return;
    }

    const actualizado = await Interrogatorio.findByIdAndUpdate(
      interrogatorioId,
      { $pull: { notasHistorial: { _id: new mongoose.Types.ObjectId(String(notaId)) } } },
      { new: true }
    ).select('_id notasHistorial updatedAt');

    res.json({ success: true, message: 'Nota eliminada', data: actualizado });
  } catch (err: any) {
    handleError(err, res);
  }
};

export const marcarPreconsultaRevisada = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const medicoId = req.userId;
    const { interrogatorioId } = req.params;

    if (!medicoId) {
      res.status(401).json({ success: false, message: 'No autorizado' });
      return;
    }

    const actualizado = await Interrogatorio.findByIdAndUpdate(
      interrogatorioId,
      { $set: { revisadoPorMedico: medicoId, revisadoEn: new Date() } },
      { new: true }
    ).select('_id revisadoPorMedico revisadoEn updatedAt');

    if (!actualizado) {
      res.status(404).json({ success: false, message: 'Interrogatorio no encontrado' });
      return;
    }

    await registrarAccion(req, 'actualizar', 'Interrogatorio', String(interrogatorioId));

    res.json({ success: true, message: 'Preconsulta marcada como revisada', data: actualizado });
  } catch (err: any) {
    handleError(err, res);
  }
};

export const quitarRevisionPreconsulta = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const medicoId = req.userId;
    const { interrogatorioId } = req.params;

    if (!medicoId) {
      res.status(401).json({ success: false, message: 'No autorizado' });
      return;
    }

    const actualizado = await Interrogatorio.findByIdAndUpdate(
      interrogatorioId,
      { $set: { revisadoPorMedico: null, revisadoEn: null } },
      { new: true }
    ).select('_id revisadoPorMedico revisadoEn updatedAt');

    if (!actualizado) {
      res.status(404).json({ success: false, message: 'Interrogatorio no encontrado' });
      return;
    }

    await registrarAccion(req, 'actualizar', 'Interrogatorio', String(interrogatorioId));

    res.json({ success: true, message: 'Revisión quitada', data: actualizado });
  } catch (err: any) {
    handleError(err, res);
  }
};
