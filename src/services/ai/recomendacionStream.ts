export const CATEGORIAS_RECOMENDACION = ['medicamentos', 'suplementos', 'habitos', 'laboratorios'] as const;
export type CategoriaRecomendacion = typeof CATEGORIAS_RECOMENDACION[number];
export type ItemRecomendacion = Record<string, any>;
export type ResultadoRecomendaciones = Record<CategoriaRecomendacion, ItemRecomendacion[]>;

// Solo códigos y nombres del esquema. Nunca adjuntar texto clínico ni errores de JSON.parse.
export class ErrorFormatoRecomendaciones extends Error {
  constructor(
    readonly codigoError: 'FORMATO_INVALIDO' | 'RESPUESTA_INCOMPLETA',
    readonly etapa: string,
    readonly categoria?: CategoriaRecomendacion,
    readonly campo?: string,
  ) { super('RECOMMENDATIONS_INVALID_STREAM'); }
}

function campoInvalido(categoria: CategoriaRecomendacion, item: ItemRecomendacion): string | undefined {
  const fields = categoria === 'habitos' ? ['categoria', 'recomendacion', 'razon']
    : categoria === 'laboratorios' ? ['nombre', 'tipo', 'indicacion', 'prioridad']
    : ['nombre', 'concentracion', 'unidadMedida', 'dosis', 'frecuencia', 'indicacion', 'componentes'];
  const titulo = categoria === 'habitos' ? 'recomendacion' : 'nombre';
  return fields.find(key => typeof item[key] !== 'string' || (key === titulo && !item[key].trim()));
}

export function validarItemRecomendacion(categoria: CategoriaRecomendacion, value: unknown): value is ItemRecomendacion {
  return !!value && typeof value === 'object' && !Array.isArray(value) && !campoInvalido(categoria, value);
}

// Solo para la segunda lectura de la respuesta terminada. No deducir pautas,
// concentraciones ni unidades, ni completar textos clínicos o alertas ausentes.
function normalizarPresentacion(categoria: CategoriaRecomendacion, item: ItemRecomendacion) {
  if (categoria !== 'medicamentos' && categoria !== 'suplementos') return;
  for (const key of ['concentracion', 'unidadMedida', 'dosis', 'frecuencia', 'componentes']) {
    if (item[key] == null) item[key] = '';
  }
  if (typeof item.concentracion === 'number' && Number.isFinite(item.concentracion)
    && item.concentracion >= 0 && item.concentracion <= Number.MAX_SAFE_INTEGER) {
    item.concentracion = String(item.concentracion);
  }
  if (Array.isArray(item.componentes) && item.componentes.every((v: unknown) => typeof v === 'string')) {
    item.componentes = item.componentes.join('\n');
  }
}

/** Solo emite objetos cerrados de los cuatro arrays. Nunca interpreta JSON incompleto como un producto. */
export class LectorRecomendaciones {
  private text = '';
  private pos = 0;
  private state: 'root' | 'key' | 'colon' | 'array' | 'item' | 'itemAfterComma' | 'separator' | 'fieldEnd' | 'done' = 'root';
  private category!: CategoriaRecomendacion;
  private seen = new Set<string>();
  private result: ResultadoRecomendaciones = { medicamentos: [], suplementos: [], habitos: [], laboratorios: [] };

  constructor(private readonly onItem: (category: CategoriaRecomendacion, item: ItemRecomendacion) => void,
    private readonly lecturaFinal = false) {}

  private fail(campo?: string): never {
    throw new ErrorFormatoRecomendaciones('FORMATO_INVALIDO', this.state, this.category, campo);
  }

  private parse(end: number) {
    try { return JSON.parse(this.text.slice(this.pos, end)); }
    catch { this.fail(); }
  }

  // Localiza un valor completo respetando strings, escapes, objetos y arrays anidados.
  private endOfValue(start: number): number | undefined {
    let quoted = false, escaped = false;
    const stack: string[] = [];
    for (let i = start; i < this.text.length; i++) {
      const ch = this.text[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') { quoted = false; if (!stack.length) return i + 1; }
      } else if (ch === '"') quoted = true;
      else if (ch === '{' || ch === '[') stack.push(ch);
      else if (ch === '}' || ch === ']') {
        if (stack.pop() !== (ch === '}' ? '{' : '[')) this.fail();
        if (!stack.length) return i + 1;
      }
    }
    return undefined;
  }

  push(chunk: string): void {
    this.text += chunk;
    if (this.text.length > 512_000) this.fail();
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (/\s/.test(ch)) { this.pos++; continue; }
      if (this.state === 'root') {
        // Bedrock puede envolver el JSON en un preámbulo o un bloque Markdown.
        // Ese texto nunca se entrega a la interfaz.
        if (ch !== '{') { this.pos++; continue; }
        this.pos++; this.state = 'key';
      } else if (this.state === 'key') {
        if (ch !== '"') this.fail();
        const end = this.endOfValue(this.pos);
        if (end === undefined) return;
        const key = this.parse(end);
        if (!CATEGORIAS_RECOMENDACION.includes(key) || this.seen.has(key)) this.fail();
        this.category = key; this.seen.add(key); this.pos = end; this.state = 'colon';
      } else if (this.state === 'colon') {
        if (ch !== ':') this.fail();
        this.pos++; this.state = 'array';
      } else if (this.state === 'array') {
        if (ch !== '[') this.fail();
        this.pos++; this.state = 'item';
      } else if (this.state === 'item' || this.state === 'itemAfterComma') {
        if (ch === ']' && this.state === 'item') { this.pos++; this.state = 'fieldEnd'; continue; }
        if (ch !== '{') this.fail();
        const end = this.endOfValue(this.pos);
        if (end === undefined) return;
        const item = this.parse(end);
        if (this.lecturaFinal) normalizarPresentacion(this.category, item);
        const campo = campoInvalido(this.category, item);
        if (campo) this.fail(campo);
        this.result[this.category].push(item);
        this.pos = end; this.state = 'separator';
        this.onItem(this.category, item);
      } else if (this.state === 'separator') {
        if (ch !== ',' && ch !== ']') this.fail();
        this.pos++; this.state = ch === ',' ? 'itemAfterComma' : 'fieldEnd';
      } else if (this.state === 'fieldEnd') {
        if (ch !== ',' && ch !== '}') this.fail();
        this.pos++; this.state = ch === ',' ? 'key' : 'done';
      } else return;
    }
  }

  finish(): ResultadoRecomendaciones {
    if (this.state !== 'done' || this.seen.size !== CATEGORIAS_RECOMENDACION.length) {
      throw new ErrorFormatoRecomendaciones('RESPUESTA_INCOMPLETA', this.state, this.category);
    }
    if (!/^(?:\s|```|<\/answer>)*$/.test(this.text.slice(this.pos))) this.fail();
    return this.result;
  }
}

/** Reutiliza el mismo lector para exigir las cuatro categorías únicas y un cierre válido. */
export function leerRecomendacionesCompletas(texto: string): ResultadoRecomendaciones {
  const lector = new LectorRecomendaciones(() => {}, true);
  lector.push(texto);
  return lector.finish();
}
