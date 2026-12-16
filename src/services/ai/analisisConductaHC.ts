type Propuesta = { seccion: string; contenido: string };

const clavesAnalisis = new Set(['analisis', 'analisis_plan', 'analisis_plan_tratamiento', 'analisis_y_plan', 'analisisyplan']);
const clavesConducta = new Set(['conducta', 'plan', 'conducta_plan', 'plan_tratamiento', 'recomendaciones']);

// Admitir encabezados antiguos incluso en la misma línea ("... cuadro. Plan: 1) ...").
// No partir en palabras del relato como "refiere un plan de alimentación".
const encabezado = /(?:^|[\s;])(?:#{1,4}\s*)?\**(an[aá]lisis(?: cl[ií]nico)?(?: y plan)?|conducta(?:\s*\/\s*plan)?|plan(?: de tratamiento| de manejo| terap[eé]utico)?|recomendaciones)\**[ \t]*:\**[ \t]*/gi;
const accion = /^(?:(?:[-*•]|\d+[.)])\s*)?(?:considerar )?(?:solicitar|indicar|iniciar|prescribir|programar|remitir|suspender|ordenar|aumentar|disminuir|derivar|control (?:en|con)|seguimiento (?:en|con)|se (?:solicita|indica|ordena|recomienda|programa)n?)\b/i;
const sinDatos = /^(?:no reportad[oa]|no aplica|sin (?:datos|informaci[oó]n)(?: nueva)?|null)\.?$/i;

/**
 * Una sola propuesta por destino. Si el modelo mezcla secciones se separan
 * antes de aplicar los bloqueos de edición y validación de cada una.
 */
export function separarAnalisisConducta(propuestas: Propuesta[]): Propuesta[] {
  const otras: Propuesta[] = [];
  const analisis = new Map<string, string>();
  const conducta = new Map<string, string>();
  const agregar = (segmento: string, esPlan: boolean) => {
    // Un plan enumerado puede venir en un párrafo. Separar los marcadores
    // explícitos, conservando decimales, unidades y demás cifras.
    const enumerado = /(?:^|\s)1\)\s+/.test(segmento) && /\s2\)\s+/.test(segmento);
    const texto = enumerado ? segmento.replace(/[ \t]+(?=\d{1,2}\)\s+)/g, '\n') : segmento;
    const lineas = esPlan ? texto.split(/\n+/) : texto.split(/\n+|(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚ0-9])/);
    for (const linea of lineas) {
      const valor = linea.trim();
      if (!valor || sinDatos.test(valor)) continue;
      const destino = esPlan || accion.test(valor) ? conducta : analisis;
      const clave = valor.replace(/^(?:[-*•]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').replace(/\.$/, '').toLowerCase();
      if (clave && !destino.has(clave)) destino.set(clave, valor);
    }
  };
  for (const propuesta of propuestas) {
    const { seccion, contenido } = propuesta;
    let esPlan = clavesConducta.has(seccion);
    if (!esPlan && !clavesAnalisis.has(seccion)) {
      otras.push(propuesta);
      continue;
    }
    let inicio = 0;
    for (const marca of contenido.matchAll(encabezado)) {
      agregar(contenido.slice(inicio, marca.index), esPlan);
      esPlan = !/^an[aá]lisis/i.test(marca[1]);
      inicio = marca.index! + marca[0].length;
    }
    agregar(contenido.slice(inicio), esPlan);
  }
  if (analisis.size) otras.push({ seccion: 'analisis_plan', contenido: [...analisis.values()].join(' ') });
  if (conducta.size) otras.push({ seccion: 'recomendaciones', contenido: [...conducta.values()].join('\n') });
  return otras;
}
