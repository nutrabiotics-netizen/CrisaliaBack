// Diagnóstico con relatos ficticios; no consulta Mongo ni utiliza datos de pacientes.
require('dotenv').config({ quiet: true });
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { conversarFamilia, opcionesFamilia } = require('../src/services/ai/antecedentesFamiliaConversacion.ts');
const { consultarJSON, interpretarAntecedente } = require('../src/services/ai/antecedentesCIE10.ts');
const opciones = opcionesFamilia(require('../src/data/anamnesis_sections/s01.json').questions.find(q => q.id === 's01_enfermedades_familia'));
const contexto = { pacienteId: 'synthetic-inicio', interrogatorioId: 'a'.repeat(24), questionId: 's01_enfermedades_familia', version: 1, generacion: 0 };
const casos = [
  'Mi mamá tiene diabetes.', 'mi mama tiene diabetes',
  'Pues mi mamá, ella tiene diabetes y mi papá sufre de presión alta.',
  'En mi familia mi mamá tiene diabetes, un tío también pero no me acuerdo cuál.',
  'Pues la verdad no sé de enfermedades en mi familia.',
  'Sí, diabetes tiene mi madre. Eso es lo que sé.',
  'Mi mamá tiene diabetes y mi papá también.',
  'Mi papá y mi mamá son diabéticos.',
  'Mi madre no tiene diabetes, tiene hipertensión.',
  'Pues mi mamá tiene diabetes, eso. Y mi abuela creo que algo del corazón.',
  'Mi mamá, ella, lo del azúcar, creo que le dijeron diabetes.',
  'Mi mamá tiene diabetes. Mi tío también, pero no sé qué tipo.',
];
// Un relato real requiere autorización explícita y se recibe por stdin, no queda en el código.
if (process.argv.includes('--caso-usuario')) {
  const texto = require('node:fs').readFileSync(0, 'utf8').trim();
  if (!texto || texto.length > 4000) throw Error('Relato de prueba inválido');
  casos.push(texto);
}
const filter = process.argv.find(a => a.startsWith('--casos='))?.slice(8).split(',').map(Number);
const selected = casos.map((texto, id) => ({ texto, id })).filter(c => (!filter || filter.includes(c.id)) &&
  (c.id !== 12 || process.argv.includes('--caso-usuario')));
if (!selected.length) throw Error('No hay casos habilitados para esta ejecución');
let index = 0, fallos = 0;
async function ejecutar({ texto, id }) {
  const trazas = [];
  const registrar = async (etapa, system, datos, maxTokens) => {
    if (etapa === 'coordinacion' && process.argv.includes('--forzar-reparacion') && !trazas.length) {
      const result = { accion: 'aclarar', registros: [], quitar: [], pregunta: '', explicacion: '' };
      trazas.push({ etapa, simulada: true, resultado: result }); return result;
    }
    const result = await consultarJSON(system, datos, maxTokens);
    trazas.push({ etapa, resultado: result });
    return result;
  };
  try {
    const result = await conversarFamilia({ contexto, opciones, texto },
      (system, datos, maxTokens) => registrar('coordinacion', system, datos, maxTokens),
      input => interpretarAntecedente(input, (system, datos, maxTokens) => registrar(datos.menciones ? 'seleccion' : datos.recuperar ? 'recuperacion' : 'extraccion', system, datos, maxTokens)));
    if (id === 12) { assert.equal(result.familiares[0]?.familiarId, 'madre'); assert.ok(result.pregunta.trim()); }
    console.log(JSON.stringify({ caso: id, ok: true, familiares: result.familiares.length, pregunta: result.pregunta,
      reparaciones: trazas.filter(t => t.etapa === 'coordinacion').length - 1 }));
  } catch (e) {
    fallos++;
    const segura = /^(Conversación|Asignación|Mención|Acción|Aclaración|Explicación|Extracción|Selección|Respuesta|Código|Recuperación)/.test(e.message);
    console.log(JSON.stringify({ caso: id, ok: false, tipo: e.name, codigo: e.code, http: e.$metadata?.httpStatusCode,
      causa: segura ? e.message : 'Fallo del proveedor o del contrato', trazas }));
  }
}
(async () => {
  const worker = async () => { while (index < selected.length) await ejecutar(selected[index++]); };
  await Promise.all([worker(), worker()]);
  console.log(JSON.stringify({ casos: selected.length, fallos }));process.exitCode = fallos ? 1 : 0;
})().catch(e => { console.error(e.name); process.exitCode = 1; });
