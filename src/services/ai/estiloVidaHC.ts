import alimentacion from '../../data/anamnesis_sections/s09.json';
import ejercicio from '../../data/anamnesis_sections/s10.json';
import estres from '../../data/anamnesis_sections/s11.json';
import vacunas from '../../data/anamnesis_sections/s27.json';
import tabaco from '../../data/anamnesis_sections/s31.json';
import entorno from '../../data/anamnesis_sections/s32.json';
import actividad from '../../data/anamnesis_sections/s33.json';
import apoyo from '../../data/anamnesis_sections/s36.json';
import { contextoClinicoRDA } from '../paciente/preguntasRDAFlow';

// La preconsulta y «Llenar HC» comparten las mismas etiquetas de las respuestas.
const fuentes = new Set([
  's09_regimen_alimentario', 's09_num_comidas', 's09_habitos', 's09_evita_alimentos',
  's10_ejercicio_frecuencia', 's10_ejercicio_intensidad', 's10_ejercicio_tipo', 's33_horas_actividad',
  's31_tabaco', 's31_tabaco_cigarrillos', 's31_tabaco_desde_cuando', 's31_tabaco_suspension',
  's32_exposiciones_toxicas', 's32_alcohol', 's32_adicciones', 's32_contaminacion_ciudad', 's32_lugares_cercanos',
  's27_toxicos', 's33_toxicos_mitocondriales',
  's11_nivel_estres', 's11_manejo_estres', 's11_carga_estres_dominios', 's36_comunidad_cercana', 's36_frecuencia_contacto',
  's27_vacunas_recientes', 's27_cambios_vacuna',
]);

interface Pregunta {
  id: string;
  text: string;
  options?: { value: string; label: string }[];
  items?: { id: string; label: string }[];
}

const preguntas: Pregunta[] = [
  ...alimentacion.questions, ...ejercicio.questions, ...estres.questions, ...vacunas.questions,
  ...tabaco.questions, ...entorno.questions, ...actividad.questions, ...apoyo.questions,
].filter(q => fuentes.has(q.id));

export function estiloVidaDeclarado(respuestas: Record<string, unknown> = {}): Record<string, unknown> {
  // El complemento de voz se acota sin truncar negaciones, dosis ni tablas.
  return prepararEstiloVida(respuestas, 6000).datos;
}

/** Identifica también las claves originales para no repetirlas como síntomas en el prompt. */
export function prepararEstiloVida(respuestas: Record<string, unknown>, limite = Infinity) {
  const datos: Record<string, unknown> = {};
  const incluidas = new Set<string>();
  let disponibles = limite;
  function incluir(clave: string, valor: unknown, ids: string[]) {
    const longitud = JSON.stringify({ [clave]: valor }).length;
    if (longitud > disponibles) return;
    disponibles -= longitud;
    datos[clave] = valor;
    ids.forEach(id => incluidas.add(id));
  }
  const { exposicionDeclarada } = contextoClinicoRDA(respuestas);
  if (exposicionDeclarada) incluir('exposicionDeclarada', exposicionDeclarada,
    Object.keys(respuestas).filter(id => id === 'rda_factores_riesgo' || id.startsWith('rda_factor_detalle_')));
  for (const q of preguntas) {
    if (q.id === 's11_carga_estres_dominios') {
      // Las filas de esta tabla se guardan por su propio ID, incluyendo ceros.
      const filas = (q.items ?? []).filter(i => typeof respuestas[i.id] === 'number');
      if (filas.length) incluir(q.text + ' (0 a 3)', Object.fromEntries(filas.map(i => [i.label, respuestas[i.id]])), filas.map(i => i.id));
      continue;
    }
    let valor = respuestas[q.id];
    const etiqueta = (opcion: unknown) => q.options?.find(o => o.value === opcion)?.label ?? opcion;
    if (q.id === 's33_toxicos_mitocondriales' && Array.isArray(valor) && valor.includes('vacunas')) {
      incluir('Inmunizaciones', etiqueta('vacunas'), [q.id]);
      valor = valor.filter(v => v !== 'vacunas');
    }
    if (valor == null || valor === '' || (Array.isArray(valor) && !valor.length)) continue;
    incluir(q.text, Array.isArray(valor) ? valor.map(etiqueta) : etiqueta(valor), [q.id]);
  }
  return { datos, incluidas };
}
