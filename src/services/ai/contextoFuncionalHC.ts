import type { IInterrogatorio } from '../../models/Interrogatorio';

type Fuente = Pick<IInterrogatorio, 'fase2' | 'fase2Reinicio' | 'analisisFisiologicoIA' | 'recomendacionAutomatica' | 'perfilRadar'>;

const lista = (v: unknown): any[] => Array.isArray(v) ? v : [];
const texto = (v: unknown, max = 280) => typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : undefined;
const textos = (v: unknown, max: number) => lista(v).map(s => texto(s)).filter(Boolean).slice(0, max);

// Solo se utiliza el pronóstico de esta entrevista. Las series de productos,
// el historial del chat y el resto de metadatos no son evidencia clínica.
function pronostico(perfil: Fuente['perfilRadar']) {
  if (!perfil) return undefined;
  const series = lista(perfil.json?.series);
  const paciente = series.find(s => texto(s?.nombre)?.toLowerCase() === 'paciente');
  const ejes = lista(perfil.json?.ejes).slice(0, 24).flatMap((e, i) => {
    const nombre = texto(typeof e === 'string' ? e : e?.nombre ?? e?.label ?? e?.name ?? e?.area ?? e?.disfuncion ?? e?.titulo);
    if (!nombre) return [];
    const valor = paciente?.puntajes?.[i] ?? e?.puntaje;
    const puntaje = typeof valor === 'string' && valor.trim() ? Number(valor) : valor;
    return [{ nombre, puntaje: Number.isFinite(puntaje) && puntaje >= 0 && puntaje <= 10 ? puntaje : undefined,
      clasificacion: texto(e?.clasificacion ?? e?.severidad), factores: textos(e?.factores, 4) }];
  });
  // El informe puede ser solo narrativo. Conservar líneas completas sin trasladar
  // tablas de productos, enlaces ni dosis a las propuestas de historia clínica.
  const lineas: string[] = [];
  let disponibles = 5000;
  for (const linea of String(perfil.textoAnalisis ?? '').split(/\r?\n/)) {
    const valor = texto(linea, 1200);
    if (!valor || valor.length > disponibles || /https?:|@|\b(?:productos?|suplementos?|medicamentos?|dosis|cápsulas?|tabletas?)\b|\d\s*(?:mg|mcg|ui)\b/i.test(valor)) continue;
    lineas.push(valor);
    disponibles -= valor.length + 1;
  }
  return ejes.length || lineas.length ? { ejes, textoAnalisis: lineas.join('\n') } : undefined;
}

/** La síntesis S37 y el pronóstico orientan los borradores 6 y 7, nunca el catálogo CIE-10. */
export function contextoFuncionalHC(doc?: Fuente | null) {
  if (!doc || doc.fase2Reinicio?.pendiente) return {};
  const decision = doc.fase2?.decision;
  const s37 = decision?.accion === 'generar_s37' && doc.fase2?.estado === 'confirmada' ? decision : undefined;
  const estrategias = doc.recomendacionAutomatica;
  const fuentes = [s37?.disfunciones_probables, estrategias?.estrategiasFuncionales, doc.analisisFisiologicoIA];
  const hipotesis = (fuentes.find(f => lista(f).length) ?? []).slice(0, 16).flatMap(d => {
    const nombre = texto(typeof d === 'string' ? d : d?.nombre ?? d?.disfuncion ?? d?.sistema);
    if (!nombre) return [];
    return [{ nombre, etapa: d?.etapa === 1 || d?.etapa === 2 ? d.etapa : undefined,
      certeza: texto(d?.certeza), evidencia: textos(d?.evidencia ?? d?.hallazgos, 3) }];
  });
  const nota = texto(s37?.nota_medico ?? estrategias?.llamadoAccion, 1500);
  const prioridades = textos(s37?.orden_abordaje, 10);
  const porAclarar = lista(s37?.disfunciones_a_descartar_con_paraclinicos).slice(0, 6)
    .filter(d => texto(d?.nombre)).map(d => ({ nombre: texto(d.nombre), razon: texto(d.razon), marcadores: textos(d.marcadores, 5) }));
  const alertas = textos(s37?.banderas_rojas, 8);
  const tieneSintesis = hipotesis.length || nota || prioridades.length || porAclarar.length || alertas.length;
  const pronosticoTratamiento = pronostico(doc.perfilRadar);
  return {
    ...(tieneSintesis ? { sintesisFuncional: { hipotesis, nota, prioridades, porAclarar, alertas } } : {}),
    ...(pronosticoTratamiento ? { pronosticoTratamiento } : {}),
  };
}
