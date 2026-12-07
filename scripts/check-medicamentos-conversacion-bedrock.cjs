// Solo relatos sintéticos; no consulta Mongo ni guarda datos clínicos.
require('dotenv').config({ quiet: true });
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { conversarMedicamentos } = require('../src/services/ai/medicamentosConversacion');
const { leerMedicamentos, interpretarMedicamentos } = require('../src/services/ai/medicamentosReferidos');
const { concentracionesExpresadas } = require('../src/utils/cantidadesMedicamentos');
const contexto = { pacienteId: 'synthetic-patient', interrogatorioId: 'a'.repeat(24), questionId: 's01_medicamentos_actuales', version: 22, generacion: 0 };
(async () => {
  let token;
  const turn = async texto => {
    const r = await conversarMedicamentos({ contexto, texto, token }); token = r.contexto.token; return r;
  };
  if (process.argv.includes('--grupo-antiguo')) {
    const texto = 'Uso vitamina D y vitamina E.';
    const aclaraciones = ['Dice cuatrocientas unidades internacionales.'];
    const preguntasPorFuente = ['¿Qué suplementos tomas?', '¿Qué cantidad aparece junto al nombre de vitamina D y vitamina E en el envase?'];
    const first = await interpretarMedicamentos({ texto, aclaraciones, preguntasPorFuente, aclararPorProducto: true });
    assert(first.registro.medicamentos.every(m => m.concentracion === undefined), 'no asignar una respuesta singular a ambos productos');
    assert.match(first.preguntas[0], /Mencionaste.*cuatrocientas.*corresponde/);
    console.log(JSON.stringify({ etapa: 'dato conservado pendiente de atribucion', pregunta: first.preguntas[0] }));
    const second = await interpretarMedicamentos({ texto, aclaraciones: [...aclaraciones, 'A los dos, ambos tienen esa misma cantidad.'],
      preguntasPorFuente: [...preguntasPorFuente, first.preguntas[0]], aclararPorProducto: true });
    assert.equal(second.registro.medicamentos.length, 2);
    assert(second.registro.medicamentos.every(m => concentracionesExpresadas(m.concentracion || '').includes('400ui')));
    assert(!/Mencionaste|cantidad aparece|letras aparecen/.test(second.preguntas[0]));
    console.log(JSON.stringify({ ok: true, ambiguedadAclarada: true, cantidadConservada: true, pregunta: second.preguntas[0] }));
    return;
  }
  if (process.argv.includes('--cantidades')) {
    const first = await turn('Uso vitamina B12 y también cefalexina.');
    assert.match(first.pregunta, /vitamina B12/i);
    assert(!/cefalexina/i.test(first.pregunta), 'una sola pregunta por producto');
    const second = await turn('Sí, dice quinientos microgramos.');
    const vitamina = second.registro.medicamentos.find(m => /vitamina B12/i.test(m.textoOriginal));
    const medicamento = second.registro.medicamentos.find(m => /cefalexina/i.test(m.textoOriginal));
    assert(vitamina && medicamento);
    assert.deepEqual(concentracionesExpresadas(vitamina.concentracion || ''), ['500mcg']);
    assert.equal(medicamento.concentracion, undefined, 'no trasladar la cantidad al otro producto');
    assert(!/cantidad aparece|letras aparecen/.test(second.pregunta), 'no pedir otra vez el dato reconocido');
    assert.equal(second.finalizar, false);
    assert.equal(second.registro.aclaraciones[0], 'Sí, dice quinientos microgramos.');
    console.log(JSON.stringify({ ok: true, cantidadHablada: true, atribucionCorrecta: true, pregunta: second.pregunta }));
    return;
  }
  const relato = 'Por las mañanas uso vitamina B12 y otro producto; creo que se llama acetaminofeno.';
  const first = await turn(relato);
  assert.equal(first.registro.medicamentos.length, 2); assert.equal(first.finalizar, false); assert(first.pregunta.trim());
  console.log(JSON.stringify({ etapa: 'relato sintetico', productos: first.registro.medicamentos.length, pregunta: first.pregunta }));
  const second = await turn('Me corrijo: el segundo es acetaminofén. Ahora no tengo los envases y no recuerdo más detalles de ninguno.');
  assert.equal(second.registro.medicamentos.length, 2); assert.equal(second.finalizar, false); assert.equal(second.listo, true);
  assert(second.registro.medicamentos.every(m => m.codigo === null));
  console.log(JSON.stringify({ etapa: 'correccion y desconocimiento', listo: second.listo, pregunta: second.pregunta }));
  const last = await turn('Sí, guardemos lo que te conté y pasemos a la siguiente pregunta.');
  assert.equal(last.finalizar, true);
  const registro = leerMedicamentos(last.valor.comprobante, { pacienteId: contexto.pacienteId, interrogatorioId: contexto.interrogatorioId,
    questionId: contexto.questionId, generacion: 0, referencia: 'paciente' });
  assert.equal(registro.medicamentos.length, 2); assert.equal(registro.textoOriginal, relato);
  assert(registro.aclaraciones.some(t => t.includes('Me corrijo')));
  console.log(JSON.stringify({ ok: true, productos: registro.medicamentos.length, originalConservado: true, aclaracionConservada: true }));
})().catch(error => { console.error(JSON.stringify({ error: error.name, detalle: error.name === 'AssertionError' ? error.message : 'No se completó la prueba sintética' })); process.exitCode = 1; });
