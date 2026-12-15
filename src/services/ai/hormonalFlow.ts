import { randomUUID } from 'crypto';

export type FaseHormonal = 'fase1' | 'fase2';
export interface ResultadoHormonal {
  preconsulta: {
    resumen: string;
    hallazgos: { nombre: string; interpretacion: string; evidencia: string[]; certeza: string }[];
    preguntasMedico: string[]; estudiosSugeridos: string[]; alertas: string[];
  };
  pronostico: {
    resumen: string;
    ejes: { nombre: string; puntaje: number | null; clasificacion: string; factores: string[]; acciones: string[]; evolucionEsperada: string }[];
    limitaciones: string[];
  };
}
export interface TrabajoHormonal {
  revision: string;
  estado: 'pendiente' | 'procesando' | 'completado' | 'error';
  solicitadoEn: Date; generadoEn?: Date;
  intentos: number; proximoIntento?: Date; venceEn?: Date; token?: string;
  error?: string; resultado?: ResultadoHormonal;
}
export interface EntradaHormonal {
  fase: FaseHormonal; generacion: number; version: number;
  conexionOrigen?: number; respuestas: Record<string, unknown>;
}

const datosPersonales = new Set([
  's01_nombre', 's01_apellido', 's01_documento', 's01_identificacion', 's01_nacimiento',
  's01_email', 's01_telefono', 's01_celular', 's01_direccion', 's01_contacto_emergencia', 's01_como_nos_conociste',
]);
// En entrevistas anteriores el motivo de consulta se guardaba sin el prefijo s03_.
const motivoAnterior = new Set([
  'sintoma_principal', 'zona_dolor', 'intensidad', 'frecuencia_semanal', 'hora_agravamiento',
  'tiempo_evolucion', 'factores_agravantes', 'factores_aliviantes', 'limitacion_vida_diaria',
  'epoca_bienestar', 'habitos_bienestar', 'eventos_coincidentes', 'objetivo_principal',
  'objetivos_secundarios', 'disposicion_cambios', 'examenes_disponibles',
]);
const datosAdicionalesFase2 = new Set([
  'examenes_paraclinicos', 'aclaraciones_fase2', 'relatoAlertaFase2', 'rda_discapacidad', 'rda_factores_riesgo',
]);

/** Las secciones 01–36 contienen respuestas. La 37, el cierre, las causas y el chat incluyen análisis ajenos. */
function esRespuestaHormonal(id: string, fase: FaseHormonal): boolean {
  if (datosPersonales.has(id)) return false;
  if (id === 'zonasDolor' || motivoAnterior.has(id) || /^s(?:01|03)_/.test(id)) return true;
  return fase === 'fase2' && (/^s(?:0[1-9]|[12]\d|3[0-6])_/.test(id)
    || datosAdicionalesFase2.has(id) || /^rda_factor_detalle_\d+$/.test(id));
}

/** Proyección explícita también para copias antiguas que guardaban la síntesis general junto a las respuestas. */
export function filtrarEntradaHormonal({ fase, generacion, version, conexionOrigen, respuestas }: EntradaHormonal): EntradaHormonal {
  return {
    fase, generacion, version, conexionOrigen,
    respuestas: Object.fromEntries(Object.entries(respuestas).filter(([id]) => esRespuestaHormonal(id, fase))),
  };
}

/** Se persiste junto a la confirmación: no depende del navegador ni del guardado RDA posterior. */
export function prepararAnalisisHormonal(doc: { fase2Generacion?: number; conexionOrigen?: number },
  fase: FaseHormonal, respuestas: Record<string, unknown>, version: number) {
  const entrada = filtrarEntradaHormonal({
    fase, generacion: doc.fase2Generacion ?? 0, version, conexionOrigen: doc.conexionOrigen, respuestas,
  });
  const trabajo: TrabajoHormonal = { revision: randomUUID(), estado: 'pendiente', solicitadoEn: new Date(), intentos: 0 };
  return { [`analisisHormonal.${fase}`]: trabajo, [`fuentesHormonal.${fase}`]: entrada };
}

/** Quita etiquetas de catálogo sin modificar nombres, concentraciones ni condiciones clínicas. */
function limpiarReferenciaProducto(texto: string): string {
  const referencia = /\bproducto\s+(?:(?:n[úu]mero|n[.º°o]*)\s*|#\s*)?\d+\s+del\s+cat[aá]logo\b[ \t]*(?::[ \t]*)?/gi;
  if (!referencia.test(texto)) return texto;
  referencia.lastIndex = 0;
  return texto.replace(referencia, '')
    .replace(/\([ \t]*\)/g, '')
    .replace(/\([ \t]+/g, '(')
    .replace(/[ \t]+([,.;:)])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function validarResultadoHormonal(raw: string): ResultadoHormonal {
  const limpio = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const data = JSON.parse(limpio, (_key, value) => typeof value === 'string' ? limpiarReferenciaProducto(value) : value);
  const texto = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
  const lista = (v: unknown): v is string[] => Array.isArray(v) && v.every(texto);
  const p = data?.preconsulta, r = data?.pronostico;
  if (!texto(p?.resumen) || !Array.isArray(p.hallazgos) || !lista(p.preguntasMedico) || !lista(p.estudiosSugeridos) || !lista(p.alertas)
    || !p.hallazgos.every((h: any) => texto(h?.nombre) && texto(h.interpretacion) && texto(h.certeza) && lista(h.evidencia))
    || !texto(r?.resumen) || !Array.isArray(r.ejes) || r.ejes.length === 0 || !lista(r.limitaciones)
    || !r.ejes.every((e: any) => texto(e?.nombre) && (e.puntaje === null || typeof e.puntaje === 'number' && Number.isFinite(e.puntaje) && e.puntaje >= 0 && e.puntaje <= 10)
      && texto(e.clasificacion) && lista(e.factores) && lista(e.acciones) && texto(e.evolucionEsperada))
    || new Set(r.ejes.map((e: any) => e.nombre.trim().toLowerCase())).size !== r.ejes.length) {
    throw new Error('Respuesta hormonal incompleta o inválida');
  }
  // Proyección explícita: nunca persistir campos adicionales generados por el modelo.
  return {
    preconsulta: { resumen: p.resumen, hallazgos: p.hallazgos.map((h: any) => ({ nombre: h.nombre, interpretacion: h.interpretacion, evidencia: h.evidencia, certeza: h.certeza })),
      preguntasMedico: p.preguntasMedico, estudiosSugeridos: p.estudiosSugeridos, alertas: p.alertas },
    pronostico: { resumen: r.resumen, ejes: r.ejes.map((e: any) => ({ nombre: e.nombre, puntaje: e.puntaje, clasificacion: e.clasificacion,
      factores: e.factores, acciones: e.acciones, evolucionEsperada: e.evolucionEsperada })), limitaciones: r.limitaciones },
  };
}
