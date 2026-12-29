import type { IInterrogatorio } from '../../models/Interrogatorio';
import { preliminaresActivas } from '../../config/sugerenciasPreliminares';
import type { ResultadoClasificado } from './clasificacionProductos';
import { cargarSecciones } from './anamnesisOrchestratorService';
import { preguntasParaPrellenado, respuestasParaPrellenado } from './prellenadoHCFlow';
import { contextoClinicoRDA } from '../paciente/preguntasRDAFlow';
import { filtroGeneracionFase2 } from '../paciente/reinicioFase2Flow';

export interface RevisionTerapeutica {
  id: string;
  estado: 'procesando' | 'completado' | 'error';
  iniciadoEn: Date;
  generadoEn?: Date;
  fallidoEn?: Date;
  codigoError?: 'FORMATO_INVALIDO' | 'RESPUESTA_INCOMPLETA' | 'EVALUACION_INCOMPLETA' | 'ERROR_REVISION';
  resultado?: ResultadoClasificado;
}

export interface TrabajoTerapeutico {
  // Solo para borradores generados expresamente sobre entrevistas completas anteriores al flujo por fases.
  fechaInterrogatorioHistorico?: string;
  estado: 'solo_consulta' | 'pendiente' | 'procesando' | 'completado' | 'error';
  revision: string;
  solicitadoEn: Date;
  intentos: number;
  token?: string;
  venceEn?: Date;
  proximoIntento?: Date;
  generadoEn?: Date;
  resultado?: ResultadoClasificado;
  consultas?: Record<string, RevisionTerapeutica>;
}

export const FASE_CONFIRMADA = {
  estado: 'completado', 'fase2.estado': 'confirmada', 'fase2.decision.accion': 'generar_s37',
  'fase2Reinicio.pendiente': { $ne: true },
};

type Fuente = Pick<IInterrogatorio, 'respuestas' | 'fase1' | 'fase2' | 'fase2Generacion' | 'sugerenciasFase2' | 'analisisFisiologicoIA'>;
export function borradorHistoricoVigente(doc: Pick<IInterrogatorio, 'tipo' | 'estado' | 'progreso' | 'fase2' | 'fase2Reinicio' | 'sugerenciasFase2'>) {
  const trabajo = doc.sugerenciasFase2;
  return doc.tipo === 'primera_vez' && doc.estado === 'completado' && doc.progreso === 100 && doc.fase2 === undefined
    && !doc.fase2Reinicio?.pendiente && !!trabajo?.fechaInterrogatorioHistorico && trabajo.estado === 'completado' && !!trabajo.resultado;
}

export function filtroTrabajo(doc: Fuente) {
  if (!doc.fase2) {
    const fecha = doc.sugerenciasFase2?.fechaInterrogatorioHistorico;
    if (!fecha) throw new Error('Falta la referencia de la entrevista histórica.');
    return { tipo: 'primera_vez', estado: 'completado', progreso: 100, fase2: { $exists: false },
      'fase2Reinicio.pendiente': { $ne: true }, ...filtroGeneracionFase2(doc),
      'sugerenciasFase2.estado': 'completado', 'sugerenciasFase2.fechaInterrogatorioHistorico': fecha,
      'sugerenciasFase2.revision': doc.sugerenciasFase2!.revision };
  }
  return { ...FASE_CONFIRMADA, ...filtroGeneracionFase2(doc), 'fase2.version': doc.fase2!.version,
    'sugerenciasFase2.revision': doc.sugerenciasFase2!.revision };
}

// Se usan las respuestas confirmadas, sin esperar el resumen de historia clínica ni copiar productos del pronóstico.
export function entradaTerapeutica(doc: Fuente, modo: 'preliminar' | 'revision') {
  const r = doc.respuestas;
  const respuestas = respuestasParaPrellenado(r);
  for (const campo of ['s01_apellido', 's01_documento', 's01_telefono', 's01_identificacion']) delete respuestas[campo];
  const ids = [...new Set(Object.keys(respuestas).map(k => k.match(/^(s\d{2})_/)?.[1]).filter((x): x is string => !!x))];
  const catalogo = Object.values(cargarSecciones(ids)).flatMap(s => s.questions ?? []);
  const preguntas = preguntasParaPrellenado(respuestas, [...catalogo, ...(doc.fase1?.preguntas ?? []), ...(doc.fase2?.preguntas ?? [])]);
  // Etiquetas compactas para que se interpreten los códigos y escalas de las dos fases.
  const etiquetas: Record<string, unknown> = {};
  for (const q of preguntas) {
    const valor = respuestas[q.id];
    const opciones = Array.isArray(q.opciones) ? q.opciones.filter((o: any) =>
      (Array.isArray(valor) ? valor : [valor]).includes(o.value)).map((o: any) => [o.value, o.label]) : [];
    if (valor !== undefined) etiquetas[q.id] = { texto: q.texto, ...(opciones.length ? { opciones } : {}),
      ...(q.tipo === 'scale' ? { min: q.minLabel, max: q.maxLabel } : {}) };
    for (const item of q.items ?? []) etiquetas[item.id] = { texto: item.label, escala: q.escala };
  }
  const decision = doc.fase2?.decision;
  const fechaInterrogatorio = doc.sugerenciasFase2?.fechaInterrogatorioHistorico;
  const hipotesis = decision?.accion === 'generar_s37' ? decision.disfunciones_probables
    : fechaInterrogatorio && Array.isArray(doc.analisisFisiologicoIA) ? doc.analisisFisiologicoIA : [];
  const contexto = JSON.stringify({
    fechaInterrogatorio,
    respuestas, etiquetas, ...contextoClinicoRDA(r),
    examenes: Array.isArray(r.examenes_paraclinicos) ? r.examenes_paraclinicos.map(e => e?.valores).filter(Boolean) : [],
    hipotesisPorValorar: hipotesis.map(({ nombre, certeza, evidencia }) => ({ nombre, certeza, evidencia })),
    alertas: decision?.accion === 'generar_s37' ? decision.banderas_rojas : [],
  });
  const previo = modo === 'revision' && preliminaresActivas() ? doc.sugerenciasFase2?.resultado : undefined;
  const propuestaPrevia = previo ? JSON.stringify({
    medicamentos: previo.medicamentos.map(p => p.nombre), suplementos: previo.suplementos.map(p => p.nombre),
    habitos: previo.habitos.map(h => h.recomendacion), laboratorios: previo.laboratorios.map(l => l.nombre),
  }) : undefined;
  return { modo, contexto, propuestaPrevia, historica: !!fechaInterrogatorio };
}

/** El médico solo recibe la revisión de su cita, sin reservas, errores internos ni datos de otras consultas. */
export function vistaTerapeutica(trabajo?: TrabajoTerapeutico, citaId?: string) {
  if (!trabajo) return { estado: 'sin_datos' as const };
  const revision = citaId ? trabajo.consultas?.[citaId] : undefined;
  const vencida = revision?.estado === 'procesando' && Date.now() - revision.iniciadoEn.getTime() > 720_000;
  if (!preliminaresActivas() || trabajo.estado === 'solo_consulta') {
    return { estado: 'solo_consulta' as const, revision: trabajo.revision,
      consulta: vencida ? { id: revision.id, iniciadoEn: revision.iniciadoEn, estado: 'error' } : revision };
  }
  return {
    estado: trabajo.estado, revision: trabajo.revision, generadoEn: trabajo.generadoEn,
    fechaInterrogatorioHistorico: trabajo.fechaInterrogatorioHistorico,
    resultado: trabajo.estado === 'completado' ? trabajo.resultado : undefined,
    consulta: vencida ? { id: revision.id, iniciadoEn: revision.iniciadoEn, estado: 'error', codigoError: 'RESPUESTA_INCOMPLETA' } : revision,
  };
}
