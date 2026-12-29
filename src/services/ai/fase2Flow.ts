import { normalizarRespuesta, PreguntaFase1, OpcionesRespondidas } from './fase1Flow';
export { registrarOpcionesRespondidas } from './fase1Flow';
import { contextoClinicoRDA } from '../paciente/preguntasRDAFlow';
import type { SintesisCaso, AgentDecision, AgentDecisionEntrevistar } from './anamnesisAgentService';
import { esAntecedentePersonal, esAntecedenteReferido } from './antecedentesCIE10';

export interface PreguntaFase2 extends PreguntaFase1 {
  items?: { id: string; label: string }[];
  scale_type?: string;
  seccionId: string;
  textoPaciente?: string;
}
export interface EstadoFase2 {
  examenesPendientes?: boolean;
  temasProvisionales?: string[];
  contextoRDA?: string;
  version: number;
  estado: 'preguntando' | 'decidiendo' | 'resumen' | 'confirmada' | 'alerta';
  ronda: number;
  preguntas: PreguntaFase2[];
  correccionesPendientes?: string[];
  preguntaId: string | null;
  progreso: number;
  respondidas: string[];
  historial: { rol: 'ia' | 'usuario'; texto: string; payload?: Record<string, any>; opcionesRespondidas?: OpcionesRespondidas }[];
  turnos: { id: string; respuesta: Record<string, any> }[];
  decision?: AgentDecision;
  resumenPaciente?: string[];
  ultimaRespuesta?: Record<string, any>;
}
const propia = (r: Record<string, any>, id: string) => Object.prototype.hasOwnProperty.call(r, id);

export function validarRespuestaFase2(q: PreguntaFase2, valor: unknown): { valido: boolean; valor?: any } {
  if (esAntecedentePersonal(q.id) && valor && typeof valor === 'object' && !Array.isArray(valor)) return { valido: esAntecedenteReferido(valor), valor };
  if (q.type === 'symptom_table') {
    if (!valor || typeof valor !== 'object' || Array.isArray(valor) || !q.items?.length) return { valido: false };
    const dato = valor as Record<string, unknown>;
    const valido = Object.keys(dato).length === q.items.length && q.items.every(i => typeof dato[i.id] === 'number' &&
      Number.isInteger(dato[i.id]) && Number(dato[i.id]) >= 0 && Number(dato[i.id]) <= 3);
    return { valido, valor: dato };
  }
  const resultado = normalizarRespuesta(q, valor);
  if (resultado.valido && q.type === 'scale' && typeof resultado.valor === 'number' && q.step) {
    const pasos = (resultado.valor - (q.min || 0)) / q.step;
    if (Math.abs(pasos - Math.round(pasos)) > 1e-7) return { valido: false };
  }
  return resultado;
}
export function respuestaGuardadaFase2(q: PreguntaFase2, r: Record<string, any>) {
  if (q.type !== 'symptom_table') return propia(r, q.id) && validarRespuestaFase2(q, r[q.id]).valido;
  const valores = Object.fromEntries((q.items || []).map(i => [i.id, r[i.id]]));
  return validarRespuestaFase2(q, valores).valido;
}
export function guardarRespuestaFase2(q: PreguntaFase2, valor: any, r: Record<string, any>, parentescos?: string[], nunca: string[] = []): Record<string, any> {
  const cambio = q.type === 'symptom_table' ? valor : { [q.id]: valor };
  if (q.id === 's04_enfermedades_familia') cambio.s04_parentescos = valor.map((enfermedad: string, i: number) =>
    ({ enfermedad, parentesco: parentescos?.[i]?.trim() || null }));
  if (q.type === 'symptom_table' && (nunca.length || r.sintomasNunca)) {
    cambio.sintomasNunca = [...(r.sintomasNunca || []).filter((id: string) => !propia(valor, id)), ...new Set(nunca)];
  }
  Object.assign(r, cambio); return cambio;
}
export function catalogoFase2(secciones: Record<string, any>, respuestas: Record<string, any>): PreguntaFase2[] {
  return Object.entries(secciones).filter(([id, s]) => !['s01', 's03', 's37'].includes(id) && !s.for_ai_only &&
    (!s.condition || respuestas[s.condition.field] === s.condition.value))
    .flatMap(([id, s]) => (s.questions || []).filter((q: any) =>
        (q.id !== 's04_cancer_tipo' || respuestas.s04_enfermedades_familia?.includes('cancer')) &&
        ['text', 'single', 'checkbox', 'table', 'scale', 'symptom_table'].includes(q.type))
      .map((q: any) => ({ ...q, seccionId: id })));
}
export function elegirPreguntasAgent(decision: Pick<AgentDecisionEntrevistar, 'secciones' | 'id_pregunta'>, catalogo: PreguntaFase2[], r: Record<string, any>): PreguntaFase2[] {
  const { secciones, id_pregunta: ids } = decision;
  if (!Array.isArray(secciones) || !secciones.length || secciones.length > 36) throw Error('Secciones no válidas en la decisión del Agent');
  if (ids !== undefined && (!Array.isArray(ids) || ids.length > 1000)) throw Error('Preguntas no válidas en la decisión del Agent');
  const candidatas = [...new Set(secciones)].flatMap(id => catalogo.filter(q => q.seccionId === id));
  if (!candidatas.length) throw Error('Secciones no válidas en la decisión del Agent');

  // Solo la omisión de id_pregunta permite tomar una sección completa.
  const elegidas = ids === undefined ? undefined : new Set(ids);
  const seleccion = elegidas ? candidatas.filter(q => elegidas.has(q.id) || q.items?.some(i => elegidas.has(i.id))) : candidatas;
  if (!seleccion.length) throw Error('Ningún ID seleccionado pertenece al catálogo de las secciones aplicables');
  const pendientes = seleccion.flatMap(q => {
    let pregunta = q;
    if (q.items) {
      const items = q.items.filter(i => (!elegidas || elegidas.has(q.id) || elegidas.has(i.id)) &&
        !(typeof r[i.id] === 'number' && Number.isInteger(r[i.id]) && r[i.id] >= 0 && r[i.id] <= 3));
      if (!items.length) return [];
      pregunta = { ...q, items };
    }
    return respuestaGuardadaFase2(pregunta, r) ? [] : [pregunta];
  });
  if (!elegidas) return pendientes;

  // Orden del primer ID pendiente de cada pregunta, incluso si se eligieron varias filas de una tabla.
  const porId = new Map<string, PreguntaFase2>();
  for (const q of pendientes) {
    porId.set(q.id, q);
    q.items?.forEach(item => porId.set(item.id, q));
  }
  const ordenadas = new Set<PreguntaFase2>();
  for (const id of elegidas) {
    const pregunta = porId.get(id);
    if (pregunta) ordenadas.add(pregunta);
  }
  return [...ordenadas];
}

/** El historial y las reanudaciones deben reflejar únicamente la selección ejecutada. */
export function acotarDecisionEntrevista(decision: AgentDecisionEntrevistar, preguntas: PreguntaFase2[]): AgentDecisionEntrevistar {
  const secciones = new Set(preguntas.map(q => q.seccionId));
  const ids = new Set(preguntas.flatMap(q => [q.id, ...(q.items || []).map(item => item.id)]));
  return {
    ...decision,
    secciones: [...new Set(decision.secciones.filter(id => secciones.has(id)))],
    ...(decision.id_pregunta && { id_pregunta: [...new Set(decision.id_pregunta.filter(id => ids.has(id)))] }),
  };
}
export function textoRespaldoFase2(q: PreguntaFase2) {
  if (esAntecedentePersonal(q.id)) {
    const grupos: Record<string, string> = {
      s05_dx_metabolicas: 'el azúcar, la tiroides, las hormonas o el peso',
      s05_dx_cardiovascular: 'el corazón, la presión arterial o la respiración',
      s05_dx_digestivas: 'el estómago, el intestino o el hígado',
      s05_dx_neurologicas: 'la memoria, los nervios, el ánimo o la salud mental',
      s05_dx_inmunologicas: 'las defensas, los huesos, los músculos o las articulaciones',
    };
    return grupos[q.id] ? `¿Qué enfermedades te han diagnosticado relacionadas con ${grupos[q.id]}? Cuéntanos con tus palabras; si no conoces ninguna, puedes indicarlo.`
      : '¿Te han diagnosticado alguna otra enfermedad que no hayas mencionado? Cuéntanos con tus palabras.';
  }
  if (q.text.includes('?')) return q.text;
  if (q.type === 'symptom_table' && (q.id.startsWith('s09_') || ['s30_omega3_consumo', 's30_omega6_consumo'].includes(q.id))) return '¿Con qué frecuencia consumes cada uno de estos alimentos? Marca una opción en cada fila.';
  if (q.type === 'symptom_table') return q.scale_type === 'intensity'
    ? '¿Qué tan intensa es cada una de estas molestias o sensaciones? Marca una opción en cada fila.'
    : '¿Con qué frecuencia te ocurre cada una de las situaciones de esta lista? Marca una opción en cada fila.';
  if (q.id.startsWith('s05_dx_')) return '¿Un profesional de salud te ha diagnosticado alguna de estas enfermedades? Puedes marcar varias opciones.';
  if (q.type === 'checkbox') return 'De las opciones de esta lista, ¿cuáles se aplican a ti? Puedes marcar varias.';
  if (q.type === 'table') return '¿Qué información puedes compartir sobre lo que aparece en esta tabla? Añade lo que recuerdes.';
  return `¿Qué puedes contarme sobre lo siguiente: ${q.text.charAt(0).toLowerCase() + q.text.slice(1)}?`;
}
export function presentarPreguntaFase2(q: PreguntaFase2): Record<string, any> {
  if (esAntecedentePersonal(q.id)) return { respuesta: textoRespaldoFase2(q), questionId: q.id, opciones: [], opcionesData: [],
    questionType: 'search', tipoOpciones: 'search', busqueda: { source: 'cie10', semantica: true }, finRonda: false };
  return { respuesta: q.textoPaciente || textoRespaldoFase2(q), questionId: q.id, opciones: q.options?.map(o => o.label) || [], opcionesData: q.options,
    questionType: q.type, tipoOpciones: q.type === 'symptom_table' ? 'tabla' : q.type === 'table' ? 'tabla_dinamica' : q.type === 'scale' ? 'scale' : q.type === 'checkbox' ? 'checkbox' : 'single',
    tablaItems: q.items, tablaEscala: q.scale_type === 'intensity' ? 'intensidad' : 'frecuencia', columnas: q.columns,
    scaleData: q.type === 'scale' ? { min: q.min, max: q.max, step: q.step, minLabel: q.minLabel, maxLabel: q.maxLabel, required: q.required !== false } : undefined,
    finRonda: false };
}
export function contextoClinicoFase2(r: Record<string, any>): Record<string, any> {
  const pruebas: string[] = r.laboratoriosBD?.informes?.flatMap((doc: any) =>
    doc.valores.map((v: any) => v.nombre)) || [];
  const desconocidos = [
    ...(r.s29_nivel_vitamina_d === 'no_se' && !pruebas.some(n => /vitamina d\b/i.test(n)) ? ['vitamina D'] : []),
    ...([r.s31_perfil_lipidico].flat().includes('no_conozco') && !pruebas.some(n => /colesterol|triglic[eé]ridos/i.test(n)) ? ['perfil lipídico'] : [])
  ];
  return { ...(desconocidos.length && { resultadosDesconocidos: desconocidos,
    interpretacion: 'Se desconoce el resultado. No se sabe si se tomó la prueba. No afirmar que está pendiente o no realizada.' }),
    ...(typeof r.s11_nivel_estres === 'number' && { escalaEstres: r.s11_nivel_estres + '/10 (0 nada, 10 extremo)' }),
    ...Object.fromEntries(Object.entries(r).filter(([id]) => !['s01_nombre', 's01_contacto_emergencia', 's01_nacimiento'].includes(id) &&
    (/^s\d{2}_/.test(id) || id === 'examenes_paraclinicos' || id === 'zonasDolor' || id === 'sintomasNunca' || id === 'aclaraciones_fase2'))), ...contextoClinicoRDA(r) };
}
export function medicacionFase2(r: Record<string, any>) {
  return JSON.stringify({ declaradaEnFase1: r.s01_medicamentos_actuales ?? null, detalle: r.s06_detalle_tabla ?? r.s06_detalle ?? null });
}
function preguntaValida(p: unknown): p is string {
  return typeof p === 'string' && p.trim().length <= 1000 && /^¿\s*\S[\s\S]*\?$/.test(p.trim());
}

// Nunca guardar directamente el objeto libre del agente ni arrastrar campos adicionales.
function leerSintesisCaso(valor: unknown): SintesisCaso | undefined {
  const s = valor as Partial<SintesisCaso> | null;
  const texto = (v: unknown, max: number): v is string =>
    typeof v === 'string' && !!v.trim() && v.trim().length <= max;
  if (s?.version !== 1 || !texto(s.titulo, 120) || !texto(s.resumen, 600)
    || !Array.isArray(s.etiquetas) || s.etiquetas.length > 5
    || !Array.isArray(s.gruposPreguntas) || !s.gruposPreguntas.length || s.gruposPreguntas.length > 8) return;

  const etiquetas: SintesisCaso['etiquetas'] = [];
  for (const e of s.etiquetas) {
    if (!texto(e?.tipo, 32) || !/^[a-z][a-z0-9_]*$/.test(e.tipo) || !texto(e.valor, 80)) return;
    if (!etiquetas.some(item => item.valor.toLowerCase() === e.valor.trim().toLowerCase())) {
      etiquetas.push({ tipo: e.tipo, valor: e.valor.trim() });
    }
  }
  const gruposPreguntas: SintesisCaso['gruposPreguntas'] = [];
  const vistas = new Set<string>();
  let total = 0;
  for (const grupo of s.gruposPreguntas) {
    if (!texto(grupo?.titulo, 80) || !texto(grupo.descripcion, 240)
      || !Array.isArray(grupo.preguntas) || !grupo.preguntas.length) return;
    total += grupo.preguntas.length;
    if (total > 8 || !grupo.preguntas.every(preguntaValida)) return;
    const titulo = grupo.titulo.trim();
    if (gruposPreguntas.some(g => g.titulo.toLowerCase() === titulo.toLowerCase())) return;
    const preguntas = grupo.preguntas.map(p => p.trim()).filter(p => {
      if (vistas.has(p)) return false;
      vistas.add(p);
      return true;
    });
    if (preguntas.length) gruposPreguntas.push({ titulo, descripcion: grupo.descripcion.trim(), preguntas });
  }
  return { version: 1, titulo: s.titulo.trim(), resumen: s.resumen.trim(), etiquetas, gruposPreguntas };
}

export function validarDecisionFase2(d: any): AgentDecision {
  if (!d || !['entrevistar', 'generar_s37', 'alerta_medica'].includes(d.accion)) throw Error('Decisión incompleta del Agent');
  if (d.progreso !== undefined && (typeof d.progreso !== 'number' || !Number.isFinite(d.progreso))) throw Error('Progreso inválido del Agent');
  if (d.accion === 'generar_s37') {
    if (!Array.isArray(d.disfunciones_probables) || d.disfunciones_probables.length > 100 || d.disfunciones_probables.some((x: any) =>
      !x || typeof x.nombre !== 'string' || !x.nombre.trim() ||
      (x.evidencia !== undefined && (!Array.isArray(x.evidencia) || x.evidencia.some((e: any) => typeof e !== 'string'))) ||
      (x.productos !== undefined && (!Array.isArray(x.productos) || x.productos.some((p: any) => typeof p !== 'string'))))) throw Error('Informe incompleto del Agent');
    const { sintesisCaso: entrada, ...informe } = d;
    const sintesisCaso = leerSintesisCaso(entrada);
    // Una presentación incompleta no debe bloquear una entrevista con preguntas válidas.
    const lista = sintesisCaso?.gruposPreguntas.flatMap(g => g.preguntas) ?? d.preguntas_medico
      ?? (Array.isArray(entrada?.gruposPreguntas) ? entrada.gruposPreguntas.flatMap((g: any) => g?.preguntas) : []);
    if (!Array.isArray(lista) || lista.length < 1 || lista.length > 8 || !lista.every(preguntaValida)) {
      throw Error('El informe generar_s37 debe incluir preguntas_medico en sintesisCaso.gruposPreguntas: entre 1 y 8 preguntas para el MD, entre ¿ y ?, de máximo 1000 caracteres');
    }
    const preguntasMedico = [...new Set<string>(lista.map((p: string) => p.trim()))];
    return { ...informe, ...(sintesisCaso && { sintesisCaso }), preguntas_medico: preguntasMedico,
      disfunciones_probables: d.disfunciones_probables.map((x: any) => ({ ...x, productos: x.productos || [] })) };
  }
  if (d.accion === 'alerta_medica' && (typeof d.motivo !== 'string' || !d.motivo.trim() || typeof d.instruccion !== 'string')) throw Error('Alerta incompleta del Agent');
  return d;
}
