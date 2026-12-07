// Exclusivamente datos inventados para esta prueba. No lee Mongo ni registros de pacientes.
require('dotenv').config({ quiet: true });
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { conversarSintomas } = require('../src/services/ai/sintomasConversacion');
const columnas = require('../src/data/anamnesis_sections/s03.json').questions.find(q => q.id === 's03_sintomas_tabla').columns;
(async () => {
  let borrador;
  async function turn(texto) { const r = await conversarSintomas({ texto, columnas, borrador }); borrador = r.borrador; return r; }
  let r = await turn('Pues, verá, tengo un dolor hombro, diría una intensidad de cuatro sobre diez, me molesta todos los días. Cuando levanto el brazo me duele mucho. Lo tengo presente unas unas tres semanas y se me alivia cuando descanso.');
  assert.equal(r.finalizar, false); assert.equal(borrador.filas.length, 1);
  for (const i of [0, 1, 2, 5, 6, 7]) assert(borrador.filas[0][columnas[i]], 'falta detalle explícito ' + i);
  assert.equal(borrador.filas[0][columnas[3]], undefined);
  assert.equal(borrador.filas[0][columnas[4]], undefined);
  assert.match(borrador.pregunta, /cómo comenzó/);
  console.log(JSON.stringify({ etapa: 'relato natural parcial', celdas: Object.keys(borrador.filas[0]).length, pregunta: borrador.pregunta }));
  r = await turn('Pues fue apareciendo de a poquito, no de golpe.');
  assert(borrador.filas[0][columnas[3]]); assert.match(borrador.pregunta, /hora del día/);
  r = await turn('Ay, dije mal la intensidad, en realidad es ocho sobre diez.');
  assert.match(borrador.filas[0][columnas[1]], /ocho/); assert.equal(borrador.filas.length, 1);
  r = await turn('Suele ser peor por la noche.');
  assert(borrador.filas[0][columnas[4]]); assert.match(borrador.pregunta, /otra molestia/); assert.equal(r.finalizar, false);
  r = await turn('Por ahora dejémoslo así y pasemos a la siguiente pregunta, por favor.');
  assert.equal(r.finalizar, true); assert.equal(r.alertaUrgente, false);
  console.log(JSON.stringify({ ok: true, aclaracion: true, correccion: true, confirmacion: true }));
})().catch(e => { console.error(e.name + ': ' + e.message); process.exitCode = 1; });
