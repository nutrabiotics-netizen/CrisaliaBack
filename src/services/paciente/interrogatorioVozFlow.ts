import { createHash } from 'crypto';
import { AppError } from '../../utils/errors';
import { siguientePreguntaRDA, preguntasRDAParaRespuestas, respuestaRDAValida, etiquetaRespuestaRDA, confirmacionCorreccionRDA } from './preguntasRDAFlow';
import { preguntaFamiliaVoz } from '../ai/antecedentesFamiliaConversacion';
import { preguntaMedicamentosVoz } from '../ai/medicamentosConversacion';

export const PREGUNTA_EXAMENES_FASE2 = 'Mientras preparo tus preguntas, ¿tienes exámenes médicos recientes (últimos 3 meses) que quieras compartir?';

export interface VistaInterrogatorioVoz {
  fase: 'fase1' | 'fase2' | 'rda'; version: number; generacion: number; questionId: string | null;
  editorToken?: string; editorRevision?: string;
  avisoCorreccionId?: string;
}

/** Una respuesta anterior validada; sin perfil, historial completo ni objetos de catálogo. */
function respuestaAnteriorVoz(doc: any, vista: VistaInterrogatorioVoz) {
  if (vista.fase === 'rda') return;
  const fase = doc[vista.fase], respuestas = doc.respuestas || {};
  const ids = [...(fase?.turnos || [])].reverse().map((t: any) => t.respuesta?.questionId);
  // Compatibilidad con entrevistas cuyo historial de turnos ya fue recortado.
  ids.push(...[...(fase?.historial || [])].reverse().map((h: any) => h.opcionesRespondidas?.preguntaId));
  const id = ids.find((id: unknown) => typeof id === 'string' && id !== vista.questionId && Object.prototype.hasOwnProperty.call(respuestas, id));
  const q = fase?.preguntas?.find((q: any) => q.id === id);
  if (!q || !['single', 'checkbox', 'scale', 'text'].includes(q.type)) return;
  const value = respuestas[id];
  const values = Array.isArray(value) ? value : [value];
  if (!values.length || values.some((v: unknown) => !['string', 'number', 'boolean'].includes(typeof v))) return;
  const respuesta = values.map((v: any) => q.options?.find((o: any) => o.value === v)?.label ?? String(v)).join(', ');
  if (!respuesta.trim() || respuesta.length > 500 || (q.options?.length || 0) > 30) return;
  return { questionId: q.id, texto: String(q.text).slice(0, 1000), tipo: q.type, respuesta,
    opciones: (q.options || []).map((o: any) => ({ value: o.value, label: o.label })) };
}

/** Pregunta visible y última respuesta editable; nunca envía el historial clínico completo. */
export function snapshotInterrogatorioVoz(doc: any, vista: VistaInterrogatorioVoz) {
  if (!vista || !['fase1', 'fase2', 'rda'].includes(vista.fase) || !Number.isSafeInteger(vista.version) || vista.version < 0
    || !Number.isSafeInteger(vista.generacion) || vista.generacion < 0
    || !(vista.questionId === null || typeof vista.questionId === 'string' && vista.questionId.length <= 150)
    || vista.generacion !== (doc.fase2Generacion || 0) || doc.fase2Reinicio?.pendiente) {
    throw new AppError('La entrevista cambió. Retoma la pregunta visible antes de conectar la voz.', 409);
  }
  let estado: string;
  let payload: any;
  let pregunta: any;
  let cierre = false;
  const examenes = vista.fase === 'fase2' && vista.questionId === '_examenes';
  if (examenes) {
    // Esta pantalla no cambia cuando el Agent termina su preparación en paralelo.
    if (!doc.fase1?.confirmada || siguientePreguntaRDA(doc.respuestas || {}) || vista.version !== (doc.rdaVersion || 0)
      || doc.fase2 && !doc.fase2.examenesPendientes) {
      throw new AppError('La pantalla de exámenes cambió. Retoma la entrevista.', 409);
    }
    estado = 'examenes';
    payload = { respuesta: PREGUNTA_EXAMENES_FASE2, questionType: 'file_upload', opcionesData: [] };
  } else if (vista.fase === 'rda') {
    pregunta = siguientePreguntaRDA(doc.respuestas || {});
    if (!doc.fase1?.confirmada || !pregunta || vista.questionId !== pregunta.id || vista.version !== (doc.rdaVersion || 0)) {
      throw new AppError('La pregunta RDA cambió. Recarga la entrevista.', 409);
    }
    estado = 'preguntando';
    payload = { respuesta: [pregunta.text, pregunta.description].filter(Boolean).join('\n'), opcionesData: pregunta.options };
  } else {
    const fase = doc[vista.fase];
    if (!fase || fase.version !== vista.version || fase.preguntaId !== vista.questionId
      || (vista.fase === 'fase2' && !doc.fase1?.confirmada)) {
      throw new AppError('La pregunta cambió. Retoma la entrevista antes de continuar por voz.', 409);
    }
    estado = fase.estado;
    payload = fase.ultimaRespuesta || {};
    cierre = vista.fase === 'fase1' ? fase.confirmada === true : fase.estado === 'confirmada';
    if (cierre) {
      // Una fase confirmada solo permite escuchar su mensaje persistido, nunca volver a responder.
      const texto = vista.fase === 'fase1' ? payload.enfoqueAbordaje || payload.respuesta : payload.respuesta;
      if (vista.questionId !== null || (vista.fase === 'fase1' && fase.estado !== 'resumen') || typeof texto !== 'string' || !texto.trim()) {
        throw new AppError('El mensaje de cierre todavía no está disponible.', 409);
      }
      estado = 'confirmada';
      payload = { respuesta: texto, questionType: 'text', opcionesData: [] };
    }
    pregunta = fase.preguntas?.find((q: any) => q.id === fase.preguntaId);
    if (vista.fase === 'fase1' && fase.preguntaId === '_ciuo' && fase.ciuoCandidatos?.length) {
      pregunta = { type: 'single', options: [...fase.ciuoCandidatos.map((c: any) => ({ value: c.codigo, label: c.nombre })),
        { value: 'ninguna', label: 'Ninguna de estas' }] };
    }
    if (!cierre && vista.fase === 'fase2' && fase.examenesPendientes) estado = 'examenes';
  }
  if (doc.estado === 'completado' && !cierre) throw new AppError('La entrevista ya está completada.', 409);
  const medicamentos = vista.fase === 'fase1' && vista.questionId === 's01_medicamentos_actuales';
  const modo = examenes ? 'examenes' : cierre ? 'cierre' : ['alerta', 'decidiendo', 'examenes', 'confirmada'].includes(estado) ? 'pausa'
    : estado === 'resumen' ? 'revision'
    : medicamentos ? 'respuesta'
    : pregunta?.type === 'search' || payload.tipoOpciones === 'search' || payload.busqueda || pregunta?.type === 'file_upload' ? 'editor' : 'respuesta';
  const anterior = cierre || examenes ? undefined : respuestaAnteriorVoz(doc, vista);
  let seguimiento: string | undefined;
  if (vista.editorToken !== undefined || vista.editorRevision !== undefined) {
    if (vista.fase !== 'fase1' || !['s01_enfermedades_familia', 's01_medicamentos_actuales'].includes(vista.questionId || '')) throw new AppError('El seguimiento no corresponde a esta pregunta.', 409);
    seguimiento = (medicamentos ? preguntaMedicamentosVoz : preguntaFamiliaVoz)(vista.editorToken, vista.editorRevision, { pacienteId: String(doc.pacienteId),
      interrogatorioId: String(doc._id), questionId: vista.questionId!, version: vista.version, generacion: vista.generacion });
  }
  const aviso = vista.avisoCorreccionId === undefined ? undefined : confirmacionCorreccionRDA(doc);
  if (vista.avisoCorreccionId !== undefined && (typeof vista.avisoCorreccionId !== 'string' || !vista.avisoCorreccionId
    || vista.avisoCorreccionId.length > 100 || !['rda', 'fase2'].includes(vista.fase) || cierre || aviso?.id !== vista.avisoCorreccionId)) {
    throw new AppError('La corrección cambió. Retoma la pregunta visible antes de continuar por voz.', 409);
  }
  const snapshot = { fase: vista.fase, version: vista.version, generacion: vista.generacion, questionId: vista.questionId, estado, modo,
    ...(aviso ? { avisoCorreccionId: aviso.id, avisoCorreccion: aviso.texto } : {}),
    ...(vista.fase === 'rda' ? { corregiblesRda: preguntasRDAParaRespuestas(doc.respuestas || {})
      .filter(q => respuestaRDAValida(q, doc.respuestas || {}))
      .sort((a, b) => Date.parse(doc.respuestas[a.id].respondidoEn) - Date.parse(doc.respuestas[b.id].respondidoEn))
      .map(q => ({ questionId: q.id, texto: q.text, tipo: q.type,
        respuesta: etiquetaRespuestaRDA(q, doc.respuestas[q.id].valor), opciones: q.options.map(o => ({ value: o.value, label: o.label })) })) } : {}),
    ...(seguimiento ? { editorRevision: vista.editorRevision } : {}),
    pregunta: { texto: String(seguimiento || payload.respuesta || pregunta?.text || 'Revisa la información en pantalla.').slice(0, 3500),
      tipo: medicamentos ? 'text' : vista.questionId === 's01_enfermedades_familia' ? 'antecedentes_familiares' : payload.questionType || pregunta?.type || 'text',
      opciones: (payload.opcionesData || pregunta?.options || []).map((o: any) => ({ value: o.value, label: o.label })),
      items: pregunta?.items?.map((i: any) => ({ id: i.id, label: i.label })),
      columnas: pregunta?.columns, min: pregunta?.min, max: pregunta?.max },
    ...(estado === 'resumen' ? { resumen: (payload.resumenItems || []).slice(0, 8) } : {}),
    ...(anterior ? { anterior } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(snapshot)) > 24000) throw new AppError('Esta pregunta requiere completarse en pantalla.', 422);
  return { ...snapshot, revision: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex') };
}
