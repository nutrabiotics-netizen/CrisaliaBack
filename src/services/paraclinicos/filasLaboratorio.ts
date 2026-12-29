export interface LineaOCR {
  text: string;
  Top: number;
  Left: number;
  Height: number;
  page?: number;
}

const centro = (l: LineaOCR) => l.Top + l.Height / 2;

// Anclar al centro del nombre, no acumular el desplazamiento de cada celda.
export function ordenarLineas(lineas: LineaOCR[]) {
  const filas: LineaOCR[][] = [];
  for (const l of [...lineas].sort((a,b)=>a.Left-b.Left)) {
    const fila = filas.filter(([a])=>a.page===l.page &&
      Math.abs(centro(l)-centro(a)) <= 0.68*Math.max(a.Height,l.Height))
      .sort(([a],[b])=>Math.abs(centro(l)-centro(a))-Math.abs(centro(l)-centro(b)))[0];
    if (fila) fila.push(l);
    else filas.push([l]);
  }
  return filas.sort(([a],[b])=>(a.page??1)-(b.page??1)||centro(a)-centro(b))
    .map(fila=>fila.map(l=>l.text.trim()).join('\t')).join('\n');
}

export interface FilaLaboratorio {
  nombre:string; valor:string; unidad:string; referencia?:string; bandera?:string; evidencia:string;
}
const numero=/^[<>≤≥]?\s*[-+]?\d+(?:[.,]\d+)?$/;
const marca=/^(\*{1,3}|↑|↓|H|L)$/;
const unidadValida=/^(?:%|(?:[xX×]\s*10\^\d+|[a-zA-Zµμ°]+)(?:\/[a-zA-Zµμ]+)?)$/;
export function leerFilas(texto:string) {
  const filas:FilaLaboratorio[]=[];
  let ambiguas=0;
  for (const evidencia of texto.split('\n')) {
    const [nombre,...celdas]=evidencia.split('\t').map(s=>s.trim());
    if (!nombre || !/[a-záéíóú]/i.test(nombre) || celdas.length<2) continue;
    const bandera=marca.test(celdas[0]) ? celdas.shift() : undefined;
    const [valor,unidad,...intervalo]=celdas;
    if (!valor || !numero.test(valor)) continue;
    if (!unidad || !unidadValida.test(unidad) || intervalo.length>2 ||
        (intervalo.length===2 && !intervalo.every(x=>numero.test(x)))) {ambiguas++;continue;}
    filas.push({nombre,valor,unidad,referencia:intervalo.join(' ')||undefined,bandera,evidencia});
  }
  return {filas,ambiguas};
}
