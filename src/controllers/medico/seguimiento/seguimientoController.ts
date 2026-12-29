/**
 * seguimientoController.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * MD-2 — Seguimiento clínico de pacientes del médico.
 *
 * Rutas:
 *   GET /medico/seguimiento                   → lista pacientes con estado de seguimiento
 *   GET /medico/seguimiento/paciente/:id      → detalle de seguimiento de un paciente
 */

import { Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../../../middleware/auth';
import Cita from '../../../models/Cita';
import Interrogatorio from '../../../models/Interrogatorio';
import HistoriaClinica from '../../../models/HistoriaClinica';
import Paraclinico from '../../../models/Paraclinico';
import Paciente from '../../../models/Paciente';
import CompartirHistorial from '../../../models/CompartirHistorial';
import { handleError } from '../../../utils/errors';
import { elegirProximaCita } from '../../../utils/citaFechaHora';

// Campos usados por buildTextoNarrativoS03, incluidos los interrogatorios antiguos.
const camposMotivo = [
  's03_sintomas_tabla', 's03_limitacion', 's03_evento_inicio', 's03_ultima_vez_bien',
  's03_objetivo_a', 's03_objetivo_b', 's03_objetivo_c', 's03_objetivo_d',
  'sintoma_principal', 'intensidad', 'frecuencia_semanal', 'hora_agravamiento', 'tiempo_evolucion',
  'factores_agravantes', 'factores_aliviantes', 'limitacion_vida_diaria', 'eventos_coincidentes',
  'epoca_bienestar', 'objetivo_principal', 'objetivos_secundarios',
];
const proyeccionMotivo = Object.fromEntries(camposMotivo.map(k => [k, '$respuestas.' + k]));

function porId<T extends { _id: unknown }>(filas: T[]) {
  return new Map(filas.map(f => [String(f._id), f]));
}

// ─── Listar pacientes con su estado de seguimiento ───────────────────────────

/**
 * GET /medico/seguimiento
 * Para cada paciente del médico, devuelve:
 *  - Datos básicos del paciente
 *  - Próxima cita (si existe)
 *  - Última cita completada
 *  - Progreso anamnesis (última)
 *  - Total historias clínicas
 */
export const listarSeguimiento = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const medicoId = req.userId!;
    const medicoObjId = new mongoose.Types.ObjectId(medicoId);

    // 1. Pacientes por citas + pacientes que compartieron historial
    const [idsPorCita, compartidos] = await Promise.all([
      Cita.distinct('pacienteId', { medicoId: medicoObjId }),
      CompartirHistorial.find({ medicoId, activo: true }).select('pacienteId secciones').lean(),
    ]);

    const idsPorCompartir = compartidos.map(c => c.pacienteId.toString());
    const compartidoMap = new Map(compartidos.map(c => [c.pacienteId.toString(), c.secciones]));

    // Unión sin duplicados
    const pacientesIds = [...new Set([
      ...idsPorCita.map((id: any) => id.toString()),
      ...idsPorCompartir,
    ])].map(id => new mongoose.Types.ObjectId(id));


    if (pacientesIds.length === 0) {
      res.json({ success: true, data: [] });
      return;
    }

    const vista = req.query.vista;
    const tarjetas = vista === 'dashboard' || vista === 'pacientes';
    const conCita = new Set(idsPorCita.map(String));
    const permitidos = (seccion: 'interrogatorio' | 'paraclinicos') => pacientesIds.filter(id =>
      conCita.has(String(id)) || compartidoMap.get(String(id))?.includes(seccion));
    const ahora = new Date();
    const dia = ahora.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
    const inicioDia = new Date(dia + 'T00:00:00.000Z');
    const filtro = { medicoId: medicoObjId, pacienteId: { $in: pacientesIds } };

    // Las tarjetas no usan ni el historial de citas completadas ni el recuento de historias.
    const [perfiles, citas, ultimas, historias, interrogatorios, laboratorios] = await Promise.all([
      Paciente.find({ _id: { $in: pacientesIds } })
        .select(vista === 'pacientes' ? 'nombre apellido fechaNacimiento numeroDocumento'
          : tarjetas ? 'nombre apellido fechaNacimiento' : 'nombre apellido email foto fechaNacimiento').lean(),
      Cita.find({ ...filtro, fecha: { $gte: inicioDia },
        estado: { $in: ['pendiente', 'confirmada', 'en_espera', 'en_consulta'] } })
        .select('pacienteId fecha hora tipo modalidad estado').lean(),
      tarjetas ? [] : Cita.aggregate([
        { $match: { ...filtro, estado: 'completada' } },
        { $sort: { fecha: -1, _id: -1 } },
        { $group: { _id: '$pacienteId', cita: { $first: {
          _id: '$_id', fecha: '$fecha', hora: '$hora', tipo: '$tipo',
        } } } },
      ]),
      tarjetas ? [] : HistoriaClinica.aggregate([
        { $match: { ...filtro, activo: { $ne: false } } },
        { $group: { _id: '$pacienteId', total: { $sum: 1 } } },
      ]),
      Interrogatorio.aggregate([
        { $match: { pacienteId: { $in: permitidos('interrogatorio') } } },
        { $sort: { createdAt: -1, _id: -1 } },
        { $group: { _id: '$pacienteId', resumen: { $first: {
          _id: '$_id', tipo: '$tipo', estado: '$estado', progreso: { $ifNull: ['$progreso', 0] },
          revisadoPorMedico: { $ifNull: ['$revisadoPorMedico', null] }, updatedAt: '$updatedAt',
          tieneAnalisisIA: { $ne: [{ $ifNull: ['$analisisIA', ''] }, ''] },
          ...(!tarjetas && { notasMedico: { $ifNull: ['$notasMedico', null] } }),
          ...(vista === 'pacientes' && {
            motivo: proyeccionMotivo,
            tieneAlertaMedica: { $ne: [{ $ifNull: ['$alertaMedica.motivo', ''] }, ''] },
            tienePerfilRadar: { $or: [
              { $ifNull: ['$perfilRadar.generadoEn', false] },
              { $ifNull: ['$analisisHormonal.fase1', false] },
              { $ifNull: ['$analisisHormonal.fase2', false] },
            ] },
          }),
        } } } },
      ]),
      !tarjetas ? [] : Paraclinico.aggregate([
        { $match: { pacienteId: { $in: permitidos('paraclinicos') } } },
        { $group: { _id: '$pacienteId', total: { $sum: 1 },
          pendientes: { $sum: { $cond: ['$revisadoPorMedico', 0, 1] } } } },
      ]),
    ]);

    const perfilesPorId = porId(perfiles);
    const ultimaPorId = porId(ultimas);
    const historiasPorId = porId(historias);
    const anamnesisPorId = porId(interrogatorios);
    const labsPorId = porId(laboratorios);
    const citasPorId = new Map<string, typeof citas>();
    for (const cita of citas) {
      const id = String(cita.pacienteId);
      const grupo = citasPorId.get(id) ?? [];
      grupo.push(cita);
      citasPorId.set(id, grupo);
    }

    const data = pacientesIds.flatMap(id => {
      const clave = String(id);
      const paciente = perfilesPorId.get(clave);
      if (!paciente) return [];
      const proxima = elegirProximaCita(citasPorId.get(clave) ?? [], ahora);
      const secciones = compartidoMap.get(clave);
      const labs = labsPorId.get(clave);
      return [{
        paciente,
        proximaCita: proxima && { _id: proxima._id, fecha: proxima.fecha, hora: proxima.hora,
          tipo: proxima.tipo, modalidad: proxima.modalidad, estado: proxima.estado },
        anamnesis: anamnesisPorId.get(clave)?.resumen ?? null,
        historialCompartido: secciones ? { activo: true, secciones } : null,
        ...(tarjetas
          ? { paraclinicos: { total: labs?.total ?? 0, pendientes: labs?.pendientes ?? 0 } }
          : { ultimaCita: ultimaPorId.get(clave)?.cita ?? null,
              totalHistoriasClinicas: historiasPorId.get(clave)?.total ?? 0 }),
      }];
    });

    res.json({ success: true, data });
  } catch (err: any) {
    handleError(err, res);
  }
};

// ─── Detalle de seguimiento de un paciente ────────────────────────────────────

/**
 * GET /medico/seguimiento/paciente/:pacienteId
 * Devuelve la línea de tiempo clínica del paciente:
 *  - Todas las citas (ordenadas desc)
 *  - Todos los interrogatorios
 *  - Últimas 5 historias clínicas
 *  - Evolución del progreso de anamnesis
 */
export const obtenerSeguimientoPaciente = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const medicoId = req.userId!;
    const { pacienteId } = req.params;
    const medicoObjId = new mongoose.Types.ObjectId(medicoId);
    const pacienteObjId = new mongoose.Types.ObjectId(String(pacienteId));

    // Verificar que el paciente pertenece a este médico
    const tieneCita = await Cita.findOne({ medicoId: medicoObjId, pacienteId: pacienteObjId })
      .select('_id')
      .lean();
    if (!tieneCita) {
      res.status(403).json({ success: false, message: 'Paciente no pertenece a este médico' });
      return;
    }

    const ahora = new Date();

    const [paciente, citas, interrogatorios, historias] = await Promise.all([
      Paciente.findById(pacienteId)
        .select('nombre apellido email foto fechaNacimiento genero telefono')
        .lean(),

      Cita.find({ medicoId: medicoObjId, pacienteId: pacienteObjId })
        .sort({ fecha: -1 })
        .select('fecha hora tipo modalidad estado createdAt')
        .lean(),

      Interrogatorio.find({ pacienteId: pacienteObjId })
        .sort({ createdAt: -1 })
        .select('tipo estado progreso analisisIA objetivos observacionesIA notasMedico createdAt updatedAt')
        .lean(),

      HistoriaClinica.find({
        medicoId: medicoObjId,
        pacienteId: pacienteObjId,
        activo: { $ne: false }
      })
        .sort({ fechaRegistro: -1 })
        .limit(5)
        .select('fechaRegistro motivo diagnostico tipo createdAt')
        .lean()
    ]);

    // Evolución progreso anamnesis
    const evolucionAnamnesis = interrogatorios.map((i: any) => ({
      _id: i._id,
      tipo: i.tipo,
      estado: i.estado,
      progreso: i.progreso ?? 0,
      fecha: i.createdAt
    }));

    // Próxima cita
    const proximaCita = elegirProximaCita(citas, ahora);

    res.json({
      success: true,
      data: {
        paciente,
        proximaCita,
        totalCitas: citas.length,
        citas,
        evolucionAnamnesis,
        ultimoInterrogatorio: interrogatorios[0] ?? null,
        ultimasHistorias: historias
      }
    });
  } catch (err: any) {
    handleError(err, res);
  }
};
