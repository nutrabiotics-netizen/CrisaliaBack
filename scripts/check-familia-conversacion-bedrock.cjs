// Solo relatos ficticios; no conecta a Mongo ni escribe respuestas de pacientes.
require('dotenv').config({ quiet: true });
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { conversarFamilia, opcionesFamilia, preguntaFamiliaVoz } = require('../src/services/ai/antecedentesFamiliaConversacion.ts');
const opciones = opcionesFamilia(require('../src/data/anamnesis_sections/s01.json').questions.find(q => q.id === 's01_enfermedades_familia'));
const contexto = { pacienteId: 'synthetic-family', interrogatorioId: 'a'.repeat(24), questionId: 's01_enfermedades_familia', version: 1, generacion: 0 };
async function turno(texto, anterior) {
  return conversarFamilia({ contexto, opciones, texto, token: anterior?.contexto.token });
}
(async () => {
  const natural = await turno('Pues mira, en casa la que lleva años con diabetes es mi madre, que yo recuerde.');
  assert.equal(natural.familiares[0].familiarId, 'madre');
  assert.ok(natural.pendiente); assert.match(natural.pregunta, /diabetes|tipo/i);
  assert.equal(preguntaFamiliaVoz(natural.contexto.token, natural.contexto.revision, contexto), natural.pregunta);
  console.log(JSON.stringify({ caso: 'relato_natural_y_pregunta_visible', ok: true }));
  const tipo = await turno('Es tipo dos, eso sí lo sé.', natural);
  assert.equal(tipo.familiares.length, 1); assert.equal(tipo.listo, true);
  assert.match(tipo.familiares[0].resultado.registro.aclaraciones.join(' '), /tipo dos/);
  console.log(JSON.stringify({ caso: 'aclaracion_contextual', ok: true }));
  const fin = await turno('No, por ahora eso es todo, podemos seguir.', tipo);
  assert.equal(fin.finalizar, true); assert.equal(fin.valor.familiares.length, 1);
  console.log(JSON.stringify({ caso: 'continuacion_por_voz', ok: true }));
  const ambiguo = await turno('De mis abuelos, sé que uno tenía diabetes.');
  assert.equal(ambiguo.familiares.length, 0); assert.equal(ambiguo.finalizar, false);
  const asignado = await turno('Era mi abuelo de parte de papá.', ambiguo);
  assert.equal(asignado.familiares[0].familiarId, 'abuelo_paterno');
  assert.match(asignado.familiares[0].resultado.registro.textoOriginal, /diabetes/);
  console.log(JSON.stringify({ caso: 'parentesco_aclarado_sin_perder_relato', ok: true }));
})().catch(e => { console.error(JSON.stringify({ ok: false, tipo: e.name, codigo: e.code, estadoHTTP: e.$metadata?.httpStatusCode,
  detalle: e.name === 'AssertionError' || /^(Conversación|Asignación|Mención|Acción|Aclaración|Explicación|Extracción|Selección|Respuesta|Código|Recuperación)/.test(e.message) ? e.message : 'No se completó la prueba' })); process.exitCode = 1; });
