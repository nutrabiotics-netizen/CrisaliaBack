// Mismo catálogo y controlador que en producción. El agente y el almacenamiento se simulan en memoria.
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, flow, sections, seleccionar, informe } = require('./test-fase2.cjs');

const catalogo = flow.catalogoFase2(sections, { s01_sexo: 'femenino' });
const ids = preguntas => Array.from(preguntas, q => q.id);

test('un ID existente fuera de las secciones elegidas no invalida las otras cuatro preguntas', () => {
  const validas = ['s19_imo', 's26_marcadores_inflamacion', 's26_densidad_osea', 's29_fuentes_k2'];
  const decision = seleccionar(...validas);
  decision.id_pregunta.splice(1, 0, 's32_exposiciones_toxicas');
  assert.deepEqual(ids(flow.elegirPreguntasAgent(decision, catalogo, {})), validas);
});

test('la ronda mixta se guarda y avanza sin repetir la consulta al agente ni mostrar IDs descartados', async () => {
  const doc = harness().doc;
  doc.respuestas.s13_horas_sueno = '5_6h';
  const decision = {
    accion: 'entrevistar', progreso: 47,
    secciones: ['s11', 's99', 's13', 's08', 's06', 's11'],
    id_pregunta: [
      's11_inventada', 's06_toma_medicamentos', null, 's13_horas_sueno', 's31_tabaco',
      's08_psa', 's11_nivel_estres', 's06_toma_medicamentos', 's99_desconocida',
    ],
  };
  const h = harness({ doc, decisions: [decision, informe] });
  const esperadas = ['s06_toma_medicamentos', 's11_nivel_estres'];
  assert.equal((await h.send()).statusCode, 200);
  assert.equal(h.agentCalls, 1);
  assert.deepEqual(ids(h.redactInputs[0].preguntas), esperadas);
  assert.deepEqual(ids(h.doc.fase2.preguntas), esperadas);
  assert.deepEqual(h.last.decision.id_pregunta, esperadas);
  assert.deepEqual(h.doc.fase2.decision, h.last.decision);
  assert.deepEqual(h.last.decision.secciones.sort(), ['s06', 's11']);
  assert.equal(h.last.questionId, esperadas[0]);
  assert.equal((await h.send({ mensajeUsuario: 'No', valorRespuesta: 'no' })).statusCode, 200);
  assert.equal(h.last.questionId, esperadas[1]);
  assert.equal((await h.send({ accion: 'reanudar' })).statusCode, 200);
  assert.equal(h.last.questionId, esperadas[1]);
  assert.equal((await h.send({ mensajeUsuario: '4', valorRespuesta: 4 })).statusCode, 200);
  assert.equal(h.last.fase2Estado, 'decidiendo');
  assert.equal(h.agentCalls, 1);
  assert.equal(h.doc.respuestas.s06_toma_medicamentos, 'no');
  assert.equal(h.doc.respuestas.s11_nivel_estres, 4);
  assert.equal(h.doc.respuestas.s13_horas_sueno, '5_6h');
  assert.equal((await h.send({ accion: 'continuar' })).statusCode, 200);
  assert.equal(h.last.fase2Estado, 'resumen');
  assert.equal(h.agentCalls, 2);
});

test('una tabla parcial solo presenta las filas válidas solicitadas que aún no tienen respuesta', async () => {
  const doc = harness().doc;
  const tabla = catalogo.find(q => q.id === 's19_imo');
  const [contestada, pendiente, omitida] = ids(tabla.items);
  doc.respuestas[contestada] = 0;
  const decision = seleccionar(contestada, 's19_fila_inventada', pendiente, pendiente);
  const h = harness({ doc, decisions: [decision] });
  assert.equal((await h.send()).statusCode, 200);
  assert.equal(h.agentCalls, 1);
  assert.equal(h.last.questionId, tabla.id);
  assert.deepEqual(ids(h.last.tablaItems), [pendiente]);
  assert.deepEqual(h.doc.fase2.decision.id_pregunta, [pendiente]);
  assert.equal((await h.send({ mensajeUsuario: 'Respuesta de prueba', valorRespuesta: { [pendiente]: 2 } })).statusCode, 200);
  assert.equal(h.last.fase2Estado, 'decidiendo');
  assert.equal(h.doc.respuestas[contestada], 0);
  assert.equal(h.doc.respuestas[pendiente], 2);
  assert.equal(h.doc.respuestas[omitida], undefined);
});

test('omitir id_pregunta mantiene la selección por sección, con prioridad y sin duplicados', () => {
  const decision = { accion: 'entrevistar', secciones: ['s13', 's11', 's13'] };
  const esperadas = ['s13', 's11'].flatMap(s => ids(catalogo.filter(q => q.seccionId === s)));
  assert.deepEqual(ids(flow.elegirPreguntasAgent(decision, catalogo, {})), esperadas);
});

test('una lista explícita vacía o inválida pide una corrección sin abrir toda la sección', async () => {
  for (const lista of [[], [null, 's11_inventada', 's31_tabaco']]) {
    const decision = { accion: 'entrevistar', secciones: ['s11'], id_pregunta: lista };
    const h = harness({ decisions: [decision, seleccionar('s13_horas_sueno')] });
    assert.equal((await h.send()).statusCode, 200);
    assert.equal(h.agentCalls, 2);
    assert.ok(h.agentInputs[1].errorDecision);
    assert.equal(h.last.questionId, 's13_horas_sueno');
    assert.equal(h.doc.fase2.ronda, 1);
    assert.equal(h.doc.fase2.historial.length, 1);
  }
});

test('dos selecciones sin preguntas utilizables liberan el turno sin perder el avance anterior', async () => {
  const descartada = seleccionar('s11_nivel_estres', 's11_inventada');
  const h = harness({ decisions: [seleccionar('s11_nivel_estres'), descartada, descartada, informe] });
  await h.send();
  await h.send({ mensajeUsuario: '3', valorRespuesta: 3 });
  const anterior = h.doc;
  const fallo = await h.send({ accion: 'continuar' });
  assert.equal(fallo.statusCode, 503);
  assert.equal(h.agentCalls, 3);
  assert.equal(h.doc.fase2Operacion, undefined);
  assert.deepEqual(h.doc.fase2, anterior.fase2);
  assert.deepEqual(h.doc.respuestas, anterior.respuestas);
  assert.equal((await h.send(fallo.request)).statusCode, 200);
  assert.equal(h.last.fase2Estado, 'resumen');
});

for (const [id, valor] of [
  ['s35_examenes_alterados', 'ninguno'],
  ['s32_adicciones', 'ninguna'],
  ['s24_alimentacion_baja', 'no_baja_ninguno'],
]) {
  test(id + ' solo admite la opción excluyente por separado, con etiquetas o valores', () => {
    const q = catalogo.find(q => q.id === id);
    const excluyente = q.options.find(o => o.value === valor);
    const otras = q.options.filter(o => o.value !== valor);
    for (const clave of ['value', 'label']) {
      const sola = flow.validarRespuestaFase2(q, [excluyente[clave]]);
      assert.equal(sola.valido, true);
      assert.deepEqual(Array.from(sola.valor), [valor]);
      for (const otra of otras) {
        assert.equal(flow.validarRespuestaFase2(q, [excluyente[clave], otra[clave]]).valido, false);
        assert.equal(flow.validarRespuestaFase2(q, [otra[clave], excluyente[clave]]).valido, false);
      }
      assert.equal(flow.validarRespuestaFase2(q, otras.slice(0, 2).map(o => o[clave])).valido, true);
    }
  });
}

test('una combinación contradictoria no se guarda y se puede corregir en la misma pregunta', async () => {
  const id = 's35_examenes_alterados';
  const h = harness({ decisions: [seleccionar(id, 's11_nivel_estres')] });
  await h.send();
  const antes = h.doc.fase2;
  const invalida = await h.send({ mensajeUsuario: 'Selección de prueba', valorRespuesta: ['Ninguno', 'TSH elevada'] });
  assert.equal(invalida.statusCode, 400);
  assert.equal(h.doc.respuestas[id], undefined);
  assert.deepEqual(h.doc.fase2, antes);
  assert.equal((await h.send({ mensajeUsuario: 'Ninguno', valorRespuesta: ['Ninguno'] })).statusCode, 200);
  assert.deepEqual(h.doc.respuestas[id], ['ninguno']);
  assert.equal(h.last.questionId, 's11_nivel_estres');
  assert.equal(h.agentCalls, 1);
});
