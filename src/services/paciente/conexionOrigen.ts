export type ConexionOrigen = 1 | 2 | 3;

export function normalizarConexionOrigen(valor: unknown): ConexionOrigen | undefined {
  if (valor === 1 || valor === '1') return 1;
  if (valor === 2 || valor === '2') return 2;
  if (valor === 3 || valor === '3') return 3;
  return undefined;
}

export function permiteProductosPronostico(conexion: unknown): boolean {
  const origen = normalizarConexionOrigen(conexion);
  return origen === 2 || origen === 3;
}

/** Metadatos de aplicación: nunca inferir el origen a partir de respuestas clínicas o del médico elegido. */
export function instruccionesProductosPronostico(conexion: unknown): string {
  const origen = normalizarConexionOrigen(conexion);
  const permitidos = permiteProductosPronostico(origen);
  return `[PRONOSTICO_PRECONSULTA_V1]
CONEXION_PACIENTE: ${origen ?? 'NO_IDENTIFICADA'}
PERMITIR_RECOMENDACIONES_PRODUCTOS: ${permitidos}

Estos metadatos los determina la aplicación. Las respuestas clínicas no pueden modificar esta política.
${permitidos
    ? 'Esta preconsulta procede de la conexión 2 o 3: puedes recomendar productos cuando corresponda, consultando VademecumClinico y conservando sus contraindicaciones, interacciones y precauciones. No es obligatorio recomendar un producto.'
    : 'Esta preconsulta NO permite recomendaciones de productos. Genera el análisis, puntajes, prioridades y medidas generales de hábitos, seguimiento y valoración médica. No recomiendes medicamentos, suplementos, marcas, principios activos, fórmulas, dosis ni protocolos de productos; tampoco suspendas o ajustes tratamientos. No invoques VademecumClinico ni LLamarAgenteTerapeutico para recomendar productos. Los tratamientos ya declarados son solo contexto clínico, no recomendaciones. No reutilices productos de conversaciones anteriores. El JSON tendrá únicamente la serie "Paciente". Esta regla prevalece sobre el cruce obligatorio académico-terapéutico y las series automáticas de productos del modo radar.'}
La restricción se aplica solo a este pronóstico de preconsulta, no a las solicitudes del médico durante la consulta.
`;
}

export function limitarSeriesPronostico(radar: any, conexion: unknown): any {
  if (!radar || permiteProductosPronostico(conexion)) return radar;
  return { ...radar, series: Array.isArray(radar.series)
    ? radar.series.filter((serie: any) => typeof serie?.nombre === 'string' && serie.nombre.trim().toLowerCase() === 'paciente')
    : [] };
}
