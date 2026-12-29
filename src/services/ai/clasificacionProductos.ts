import complementos from '../../data/clasificacion_catalogo_complementaria.json';
import type { CategoriaRecomendacion, ItemRecomendacion, ResultadoRecomendaciones } from './recomendacionStream';

export type CategoriaEntrega = CategoriaRecomendacion | 'pendientesClasificacion';
type ConValoracion = ResultadoRecomendaciones & { pendientesValoracion?: { nombre: string; tipo: 'medicamento' | 'suplemento'; motivo: string }[] };
export type ResultadoClasificado = ConValoracion & { pendientesClasificacion?: ItemRecomendacion[] };
export interface MaterialClasificable {
  codigo?: string;
  nombre?: string;
  marca?: string;
  categoria?: string;
  registroSanitario?: string;
}
type TipoProducto = 'medicamento' | 'suplemento' | 'otro' | 'pendiente';
interface Clasificacion {
  tipo: TipoProducto;
  categoriaCatalogo: string;
  fuentes: string[];
  motivo?: string;
}
const normalizar = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function tipoCategoria(value: string): TipoProducto | undefined {
  const categoria = normalizar(value);
  if (['MEDICAMENTO', 'MEDICAMENTOS', 'MEDICAMENTOSMAGISTRAL', 'FITOTERAPEUTICOS', 'FITOTERAPEUTICO'].includes(categoria)) return 'medicamento';
  if (['SUPLEMENTODIETARIO', 'SUPLEMENTOSDIETARIOS', 'SUPLEMENTO', 'SUPLEMENTOS'].includes(categoria)) return 'suplemento';
  if (['ALIMENTO', 'COSMETICOACEITESESENCIALES', 'COSMETICO'].includes(categoria)) return 'otro';
  return undefined;
}

/** Identidad exacta normalizada: no busca coincidencias parciales ni deduce el tipo de la dosis o la vía. */
export function crearClasificadorProductos(materiales: MaterialClasificable[]) {
  const catalogo = new Map<string, Clasificacion>();
  function registrar(names: string[], value: Clasificacion) {
    for (const name of names) {
      const key = normalizar(name);
      if (!key) continue;
      const previous = catalogo.get(key);
      if (previous && previous.tipo !== value.tipo) {
        catalogo.set(key, { tipo: 'pendiente', categoriaCatalogo: previous.categoriaCatalogo + ' / ' + value.categoriaCatalogo,
          fuentes: [...new Set([...previous.fuentes, ...value.fuentes])], motivo: 'Las fuentes del catálogo discrepan sobre la categoría. Requiere revisión.' });
      } else catalogo.set(key, previous ? { ...previous, fuentes: [...new Set([...previous.fuentes, ...value.fuentes])] } : value);
    }
  }
  for (const material of materiales) {
    const categoria = material.categoria?.trim() || '';
    const tipo = tipoCategoria(categoria);
    if (!tipo) continue;
    // Un registro que contradice la categoría impide clasificar automáticamente.
    const registro = material.registroSanitario || '';
    const tipoRegistro = /\bSD\s*\d{4}[-\s]/i.test(registro) ? 'suplemento'
      : /\b(?:\d{4}M(?:B|BT)?-|PF[MT]\d{4}-)/i.test(registro) ? 'medicamento' : undefined;
    const conflicto = tipoRegistro && tipoRegistro !== tipo;
    registrar([material.codigo || '', material.nombre || '', material.marca || ''], {
      tipo: conflicto ? 'pendiente' : tipo, categoriaCatalogo: categoria,
      fuentes: ['catalogo_materiales:' + (material.codigo || material.nombre || '')],
      ...(conflicto ? { motivo: 'La categoría y el registro sanitario del catálogo no coinciden. Requiere revisión.' } : {}),
    });
  }
  for (const item of complementos.productos) {
    registrar([item.nombre, ...item.aliases], { tipo: tipoCategoria(item.categoria)!, categoriaCatalogo: item.categoria, fuentes: [item.fuente] });
  }

  function clasificar(item: ItemRecomendacion): { category: CategoriaEntrega; item: ItemRecomendacion } {
    const clasificacion = catalogo.get(normalizar(typeof item.nombre === 'string' ? item.nombre : '')) || {
      tipo: 'pendiente' as const, categoriaCatalogo: '', fuentes: [],
      motivo: 'El catálogo no documenta una categoría verificable para este producto. Requiere revisión.',
    };
    const category = clasificacion.tipo === 'medicamento' ? 'medicamentos' : clasificacion.tipo === 'suplemento' ? 'suplementos' : 'pendientesClasificacion';
    return { category, item: { ...item, clasificacionCatalogo: { ...clasificacion,
      ...(clasificacion.tipo === 'otro' ? { motivo: `El catálogo lo identifica como ${clasificacion.categoriaCatalogo.toLowerCase()}, fuera de medicamentos y suplementos.` } : {}),
    } } };
  }
  function resultado(value: ConValoracion): ResultadoClasificado {
    const result: ResultadoClasificado = { medicamentos: [], suplementos: [], habitos: value.habitos || [], laboratorios: value.laboratorios || [] };
    if (value.pendientesValoracion?.length) result.pendientesValoracion = value.pendientesValoracion;
    for (const item of [...(value.medicamentos || []), ...(value.suplementos || [])]) {
      const classified = clasificar(item);
      if (classified.category === 'pendientesClasificacion') (result.pendientesClasificacion ||= []).push(classified.item);
      else result[classified.category].push(classified.item);
    }
    return result;
  }
  // La clasificación no añade productos ni concede acceso al catálogo hormonal.
  const instrucciones = [
    'CLASIFICACIÓN DOCUMENTADA DEL CATÁLOGO PARA COLOMBIA:',
    'Clasifica por el catálogo, no por ser una marca Nutrabiotics, su vía de administración ni la sección donde apareció previamente.',
    ...[...catalogo.entries()].filter(([, c]) => ['medicamento', 'suplemento'].includes(c.tipo) && !/MAGISTRAL/i.test(c.categoriaCatalogo))
      .map(([name, c]) => `${name}: ${c.tipo}.`),
    'Incluye los medicamentos clínicamente pertinentes que hayan superado la evaluación terapéutica. No los omitas ni los traslades a suplementos para dejar medicamentos vacío.',
    'No existe una cuota mínima: no añadas, sustituyas ni reclasifiques productos para conseguir al menos un medicamento. Si no hay uno pertinente y respaldado, medicamentos queda vacío.',
    'La categoría no cambia las contraindicaciones, las precauciones ni el respaldo documental. Tampoco habilita productos excluidos ni acceso hormonal.',
  ].join('\n');
  return { clasificar, resultado, instrucciones };
}
