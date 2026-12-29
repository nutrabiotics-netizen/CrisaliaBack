import { Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../../../middleware/auth';
import Cita from '../../../models/Cita';
import Interrogatorio from '../../../models/Interrogatorio';
import { cargarSecciones } from '../../../services/ai/anamnesisOrchestratorService';
import { contextoClinicoRDA } from '../../../services/paciente/preguntasRDAFlow';
import { preguntasParaPrellenado, respuestasParaPrellenado, camposFaltantesPrellenadoHC } from '../../../services/ai/prellenadoHCFlow';
import { generarPrellenadoHC, MODELO_PRELLENADO_HC } from '../../../services/ai/prellenadoHCService';
import { contextoFuncionalHC } from '../../../services/ai/contextoFuncionalHC';

const VERSION_PRELLENADO = 6;

/** Una generación inicial por cita. Solo un reintento explícito recupera un fallo. */
export const prellenadoHCConsulta = async (req: AuthRequest, res: Response): Promise<void> => {
  const { citaId } = req.params;
  if (!req.userId) { res.status(401).json({ message: 'Usuario no autenticado.' }); return; }
  if (!mongoose.isValidObjectId(citaId)) { res.status(400).json({ message: 'Cita inválida.' }); return; }
  const filtro = { _id: citaId, medicoId: req.userId };
  try {
    let cita = await Cita.findOne(filtro).select('pacienteId estado +prellenadoHCIA').lean();
    if (!cita) { res.status(404).json({ message: 'Cita no encontrada.' }); return; }
    const diagnosticosPendientes = (dato: any) => !['cancelada', 'completada'].includes(cita!.estado) && dato?.estado === 'completado' && dato.version === 3 &&
      Array.isArray(dato.campos?.diagnosticos) && dato.campos.diagnosticos.length === 0;
    const clasificacionPendiente = (dato: any) => !['cancelada', 'completada'].includes(cita!.estado) && dato?.estado === 'completado' && [3, 4].includes(dato.version) &&
      Array.isArray(dato.campos?.diagnosticos) && dato.campos.diagnosticos.some((d: any) => !d?.tipo || !d?.relacionado);
    const estadoGuardado = async (dato: any) => {
      if (diagnosticosPendientes(dato) || clasificacionPendiente(dato)) return 'incompleto';
      if (dato?.estado === 'procesando' && Date.now() - new Date(dato.iniciadoEn).getTime() > 120000) return 'fallido';
      // Los resultados anteriores no comprobaban cobertura. Revisar el mismo
      // interrogatorio de origen, sin regenerar ni cambiar el registro al leerlo.
      if (dato?.estado === 'completado' && (dato.version ?? 1) < 2 && dato.interrogatorioId) {
        const origen = await Interrogatorio.findOne({ _id: dato.interrogatorioId, pacienteId: cita!.pacienteId }).select('respuestas').lean();
        if (origen && camposFaltantesPrellenadoHC(dato.campos ?? {}, respuestasParaPrellenado(origen.respuestas)).length) return 'incompleto';
      }
      return dato?.estado ?? 'no_iniciado';
    };
    const responder = async (dato: any) => {
      const estado = await estadoGuardado(dato);
      const diagnosticosParciales = estado === 'procesando' && Array.isArray(dato?.diagnosticosParciales) && dato.diagnosticosParciales.length > 0
        ? { campos: { diagnosticos: dato.diagnosticosParciales }, revisionCie10: { sinCodigo: [], revisarRelacion: true } }
        : {};
      res.status(estado === 'procesando' ? 202 : 200).json({ success: true, data: {
        estado, revision: dato?.iniciadoEn ? new Date(dato.iniciadoEn).toISOString() : undefined,
        ...diagnosticosParciales,
        ...(estado === 'completado' ? { campos: dato.campos ?? {}, modelo: dato.modelo, camposAnteriores: dato.camposAnteriores } : {}),
        ...(estado === 'completado' && dato.revisionCie10 ? { revisionCie10: dato.revisionCie10 } : {}),
        ...(diagnosticosPendientes(dato) ? { campos: dato.campos, motivoReintento: 'diagnosticos' } : {}),
        ...(clasificacionPendiente(dato) ? { campos: dato.campos, motivoReintento: 'clasificacion' } : {}),
      } });
    };
    const anterior = cita.prellenadoHCIA;
    const estado = await estadoGuardado(anterior);
    const revisionAnterior = anterior?.iniciadoEn ? new Date(anterior.iniciadoEn).toISOString() : undefined;
    const reintentar = req.method === 'POST' && req.body?.reintentar === true &&
      !!revisionAnterior && req.body?.revision === revisionAnterior && ['incompleto', 'fallido'].includes(estado);
    if (req.method === 'GET' || (anterior && !reintentar)) { await responder(anterior); return; }
    if (['cancelada', 'completada'].includes(cita.estado)) {
      res.status(409).json({ message: 'Esta cita ya no admite el llenado inicial.' }); return;
    }
    const iniciadoEn = new Date(Math.max(Date.now(), new Date(anterior?.iniciadoEn ?? 0).getTime() + 1));
    const camposAnteriores = anterior?.campos ?? anterior?.camposAnteriores;
    // Comparar también la revisión evita que dos clics reintenten el mismo fallo.
    const condicion = reintentar ? { 'prellenadoHCIA.estado': anterior!.estado, 'prellenadoHCIA.iniciadoEn': anterior!.iniciadoEn }
      : { 'prellenadoHCIA.estado': { $exists: false } };
    const tomada = await Cita.findOneAndUpdate({ ...filtro, ...condicion,
      estado: { $nin: ['cancelada', 'completada'] } },
    { $set: { prellenadoHCIA: { estado: 'procesando', iniciadoEn, modelo: MODELO_PRELLENADO_HC, version: VERSION_PRELLENADO,
      ...(camposAnteriores ? { camposAnteriores } : {}) } } }, { new: true }).lean();
    if (!tomada) {
      cita = await Cita.findOne(filtro).select('pacienteId estado +prellenadoHCIA').lean();
      if (!cita) { res.status(404).json({ message: 'Cita no encontrada.' }); return; }
      await responder(cita.prellenadoHCIA); return;
    }
    const filtroGeneracion = { ...filtro, 'prellenadoHCIA.iniciadoEn': iniciadoEn, 'prellenadoHCIA.estado': 'procesando' };
    try {
      const interrogatorio = await Interrogatorio.findOne({ pacienteId: cita.pacienteId }).sort({ createdAt: -1 })
        .select('respuestas fase1.preguntas fase2.preguntas fase2.estado fase2.decision fase2Reinicio.pendiente ' +
          'analisisFisiologicoIA recomendacionAutomatica.estrategiasFuncionales recomendacionAutomatica.llamadoAccion perfilRadar.json perfilRadar.textoAnalisis').lean();
      const respuestas = respuestasParaPrellenado(interrogatorio?.respuestas);
      const rda = contextoClinicoRDA(interrogatorio?.respuestas ?? {});
      if (!Object.keys(respuestas).length && !Object.keys(rda).length) {
        await Cita.updateOne(filtroGeneracion, { $set: { 'prellenadoHCIA.estado': 'sin_datos', 'prellenadoHCIA.completadoEn': new Date() } });
        await responder({ estado: 'sin_datos', iniciadoEn }); return;
      }
      const ids = [...new Set(Object.keys(respuestas).map(k => k.match(/^(s\d{2})_/)?.[1]).filter((id): id is string => !!id))];
      const catalogo = Object.values(cargarSecciones(ids)).flatMap((s: any) => s.questions ?? []);
      const preguntas = preguntasParaPrellenado(respuestas, [...catalogo, ...(interrogatorio?.fase1?.preguntas ?? []), ...(interrogatorio?.fase2?.preguntas ?? [])]);
      const { revisionCie10, ...campos } = await generarPrellenadoHC({
        respuestas, preguntas, datosRDADeclarados: rda, ...contextoFuncionalHC(interrogatorio),
      }, async (diagnosticosParciales) => {
        await Cita.updateOne(filtroGeneracion, { $set: { 'prellenadoHCIA.diagnosticosParciales': diagnosticosParciales } });
      });
      if (camposFaltantesPrellenadoHC(campos, respuestas).length) throw new Error('PRELLENADO_INCOMPLETO');
      const resultado = { estado: 'completado', campos, camposAnteriores, revisionCie10, iniciadoEn, version: VERSION_PRELLENADO, modelo: MODELO_PRELLENADO_HC };
      await Cita.updateOne(filtroGeneracion, { $set: { 'prellenadoHCIA.estado': resultado.estado, 'prellenadoHCIA.campos': campos,
        ...(revisionCie10 && { 'prellenadoHCIA.revisionCie10': revisionCie10 }),
        'prellenadoHCIA.interrogatorioId': interrogatorio?._id, 'prellenadoHCIA.completadoEn': new Date() } });
      await responder(resultado);
    } catch (error) {
      // Los fallos del borrador clínico siguen requiriendo un reintento explícito.
      const estado = error instanceof Error && error.message === 'PRELLENADO_INCOMPLETO' ? 'incompleto' : 'fallido';
      await Cita.updateOne(filtroGeneracion, { $set: { 'prellenadoHCIA.estado': estado, 'prellenadoHCIA.completadoEn': new Date() } });
      await responder({ estado, iniciadoEn });
    }
  } catch {
    res.status(500).json({ message: 'No se pudo consultar el llenado inicial de la historia clínica.' });
  }
};
