/** Vista numérica para comparar cantidades expresadas. Las evidencias originales no se reescriben. */
const normalizar = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const menores: Record<string, number> = { cero: 0, un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5,
  seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15,
  dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, veintiun: 21, veintiuno: 21,
  veintiuna: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26,
  veintisiete: 27, veintiocho: 28, veintinueve: 29 };
const decenas: Record<string, number> = { treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90 };
const centenas: Record<string, number> = { cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300,
  trescientas: 300, cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500, seiscientos: 600,
  seiscientas: 600, setecientos: 700, setecientas: 700, ochocientos: 800, ochocientas: 800, novecientos: 900, novecientas: 900 };

function menorDeCien(p: string[]): number | undefined {
  if (p.length === 1) return menores[p[0]] ?? decenas[p[0]];
  if (p.length === 3 && decenas[p[0]] && p[1] === 'y' && menores[p[2]] > 0 && menores[p[2]] < 10)
    return decenas[p[0]] + menores[p[2]];
  return undefined;
}
function menorDeMil(p: string[]): number | undefined {
  if (p.length === 1 && /^\d+$/.test(p[0]) && Number(p[0]) < 1000) return Number(p[0]);
  if (!centenas[p[0]]) return menorDeCien(p);
  if (p.length === 1) return centenas[p[0]];
  const resto = menorDeCien(p.slice(1));
  if (p[0] !== 'cien' && resto !== undefined && resto > 0) return centenas[p[0]] + resto;
  return undefined;
}
function menorDeMillon(p: string[]): number | undefined {
  const indice = p.indexOf('mil');
  if (indice < 0) return menorDeMil(p);
  if (p.lastIndexOf('mil') !== indice) return;
  const miles = indice ? menorDeMil(p.slice(0, indice)) : 1;
  const resto = indice === p.length - 1 ? 0 : menorDeMil(p.slice(indice + 1));
  if (miles !== undefined && miles > 0 && resto !== undefined) return miles * 1000 + resto;
  return undefined;
}
function entero(p: string[]): number | undefined {
  if (p.length === 1 && /^\d+$/.test(p[0])) {
    const n = Number(p[0]); return Number.isSafeInteger(n) && n <= 999999999 ? n : undefined;
  }
  const indices = p.flatMap((v, i) => ['millon', 'millones'].includes(v) ? [i] : []);
  if (!indices.length) return menorDeMillon(p);
  if (indices.length !== 1 || indices[0] === 0) return;
  const indice = indices[0], millones = menorDeMil(p.slice(0, indice));
  const resto = indice === p.length - 1 ? 0 : menorDeMillon(p.slice(indice + 1));
  if (millones !== undefined && millones > 0 && resto !== undefined) return millones * 1000000 + resto;
  return undefined;
}
function numero(p: string[]): string | undefined {
  if (['medio', 'media'].includes(p[p.length - 1])) {
    if (p.length === 1) return '0.5';
    const base = p[p.length - 2] === 'y' ? entero(p.slice(0, -2)) : undefined;
    return base === undefined ? undefined : `${base}.5`;
  }
  const indices = p.flatMap((v, i) => ['coma', 'punto'].includes(v) ? [i] : []);
  if (!indices.length) { const n = entero(p); return n === undefined ? undefined : String(n); }
  if (indices.length !== 1) return;
  const indice = indices[0], parteEntera = entero(p.slice(0, indice)), cola = p.slice(indice + 1);
  if (parteEntera === undefined || !cola.length) return;
  const digitos = cola.map(t => /^\d$/.test(t) ? Number(t) : menores[t]);
  const decimal = digitos.every(n => n !== undefined && n < 10) ? digitos.join('') : entero(cola)?.toString();
  return decimal === undefined ? undefined : `${parteEntera}.${decimal}`;
}
const palabras = [...Object.keys(menores), ...Object.keys(decenas), ...Object.keys(centenas), 'mil', 'millon', 'millones', 'y', 'coma', 'punto', 'medio', 'media'];
const token = `(?:${palabras.join('|')}|\\d+)`;
const secuencia = new RegExp(`\\b${token}(?:\\s+${token})*\\b`, 'g');
function vistaNumerica(s: string): string {
  return normalizar(s).replace(/\bpor ciento\b/g, '%').replace(secuencia, literal => numero(literal.split(/\s+/)) ?? literal.replace(/\d/g, '?'));
}
export function numerosExpresados(s: string): string[] {
  return vistaNumerica(s).match(/\d+(?:[.,]\d+)?/g) || [];
}
export function concentracionesExpresadas(s: string): string[] {
  const n = vistaNumerica(s).replace(/microgramos?|µg|μg/g, 'mcg').replace(/miligramos?/g, 'mg').replace(/mililitros?/g, 'ml')
    .replace(/gramos?/g, 'g').replace(/unidades internacionales/g, 'ui').replace(/,/g, '.')
    .replace(/\bde\s+(?=(?:mcg|mg|ml|g|ui)\b)/g, '');
  return [...n.matchAll(/(?<![\w.-])\d+(?:\.\d+)?\s*(?:mcg|mg|ml|g|ui|%)(?![a-z])(?:\s*(?:\/|por)\s*(?:\d+(?:\.\d+)?\s*)?(?:ml|g)(?![a-z]))?/g)]
    .map(m => m[0].replace(/\s+/g, '').replace('por', '/'));
}
