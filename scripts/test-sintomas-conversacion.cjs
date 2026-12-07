const test = require('node:test');
const assert = require('node:assert/strict');
const { conversarSintomas, columnas, decision, campos } = require('./sintomas-conversacion-harness.cjs');
const { harness, accepted, complete } = require('./test-fase1.cjs');
const clone = v => JSON.parse(JSON.stringify(v));
// La frase reportada se prueba únicamente en memoria, con el proveedor sustituido; nunca se envía a la red.
const relato = 'Pues, mira, tengo un dolor pie, en el cual diría que es un dolor una intensidad de seis sobre diez, en el cual me está doliendo todo el días. Al parecer, camino entonces, por lo cual me duele mucho. En el cual lo tengo como presente unas unas seis semanas, y me alivia cuando descanso.';
const fila = campos({ 0: 'dolor pie', 1: 'seis sobre diez', 2: 'todo el días', 5: 'seis semanas', 6: 'camino entonces, por lo cual me duele mucho', 7: 'me alivia cuando descanso' });
const primera = decision({ cambios: [{ fila: null, campos: fila }] });
const turn = (texto, d, borrador) => conversarSintomas({ texto, columnas, borrador }, async () => d);

test('relato parcial conserva seis celdas y pregunta solo cómo comenzó', async () => {
  const r = await turn(relato, primera);
  assert.deepEqual(clone(r.borrador.filas), [fila]);
  assert.equal(r.finalizar, false);
  assert.match(r.borrador.pregunta, /cómo comenzó/);
  assert.equal(r.borrador.filas[0][columnas[3]], undefined, 'caminar agrava, no acredita el inicio');
  assert.equal(r.borrador.filas[0][columnas[4]], undefined);
});
test('aclaraciones, correcciones, varios síntomas y eliminación conservan las demás celdas', async () => {
  let r = await turn(relato, primera);
  r = await turn('Empezó poco a poco', decision({ cambios: [{ fila: 0, campos: campos({ 3: 'poco a poco' }) }] }), r.borrador);
  assert.match(r.borrador.pregunta, /hora del día/);
  r = await turn('Me equivoqué, es ocho. También tengo cansancio.', decision({ cambios: [
    { fila: 0, campos: campos({ 1: 'ocho' }) }, { fila: null, campos: campos({ 0: 'cansancio' }) },
  ] }), r.borrador);
  assert.equal(r.borrador.filas.length, 2); assert.equal(r.borrador.filas[0][columnas[5]], 'seis semanas');
  assert.equal(r.borrador.filas[0][columnas[1]], 'ocho');
  r = await turn('Quita el cansancio', decision({ eliminar: [{ fila: 1, evidencia: 'Quita el cansancio' }] }), r.borrador);
  assert.equal(r.borrador.filas.length, 1);
});
test('no recordar permite continuar sin inventar datos; continuar procesa también los detalles nuevos', async () => {
  let r = await turn(relato, primera);
  r = await turn('No recuerdo más detalles', decision({ noRecuerdaMas: true }), r.borrador);
  assert.equal(r.finalizar, false); assert.match(r.borrador.pregunta, /guardar y continuar/);
  r = await turn('Me pasa por la noche, guarda y continúa', decision({ accion: 'continuar', evidenciaAccion: 'guarda y continúa',
    cambios: [{ fila: 0, campos: campos({ 4: 'por la noche' }) }] }), r.borrador);
  assert.equal(r.finalizar, true); assert.equal(r.borrador.filas[0][columnas[4]], 'por la noche');
  assert.equal(r.borrador.filas[0][columnas[3]], undefined);
});
test('continuar sin un síntoma no inventa ausencia; ausencia explícita sí permite avanzar', async () => {
  const r = await turn('Continúa', decision({ accion: 'continuar', evidenciaAccion: 'Continúa' }));
  assert.equal(r.finalizar, false);
  const s = await turn('No tengo síntomas', decision({ accion: 'sin_sintomas', evidenciaAccion: 'No tengo síntomas' }));
  assert.equal(s.finalizar, true); assert.equal(s.borrador.filas.length, 0);
});
test('rechaza celdas inventadas, números transformados, índices ajenos y borrados sin evidencia', async () => {
  for (const invalid of [
    decision({ cambios: [{ fila: null, campos: campos({ 0: 'dolor pie', 1: '6' }) }] }),
    decision({ cambios: [{ fila: 9, campos: campos({ 1: 'seis sobre diez' }) }] }),
    decision({ eliminar: [{ fila: 0, evidencia: 'Borra todo' }] }),
    decision({ cambios: [{ fila: null, campos: { diagnostico: 'dolor pie' } }] }),
  ]) {
    let calls = 0;
    await assert.rejects(conversarSintomas({ texto: relato, columnas, borrador: { filas: [fila], pregunta: 'Intensidad' } }, async () => { calls++; return invalid; }), /No pudimos organizar/);
    assert.equal(calls, 2, 'una sola reparación del contrato');
  }
});
test('borrador persistente, reanudación, versión, reintento idempotente y confirmación por voz', async () => {
  let d = primera;
  const interpretar = input => conversarSintomas(input, async () => d);
  const h = harness({ interpret: accepted, sintomas: interpretar }); await complete(h, 's03_sintomas_tabla');
  const previo = h.doc.fase1.version;
  const result = await h.send(relato);
  assert.equal(result.statusCode, 200);
  assert.equal(h.last.questionId, 's03_sintomas_tabla');
  assert.deepEqual(h.last.borradorTablaSintomas, [fila]);
  assert.equal(h.doc.respuestas.s03_sintomas_tabla, undefined);
  assert.match(h.last.respuesta, /cómo comenzó/);
  const calls = h.aiCalls;
  const replay = await h.send(relato, result.request);
  assert.deepEqual(replay.body.data, result.body.data); assert.equal(h.aiCalls, calls);
  const stale = await h.send(relato, { version: previo });
  assert.equal(stale.statusCode, 409); assert.equal(h.aiCalls, calls);
  const reload = harness({ doc: h.doc, interpret: accepted, sintomas: interpretar });
  const resumed = await reload.send('', { accion: 'reanudar' });
  assert.deepEqual(resumed.body.data.borradorTablaSintomas, [fila]);
  d = decision({ accion: 'continuar', evidenciaAccion: 'Guarda y continúa' });
  const final = await reload.send('Guarda y continúa', { requestId: 'unique-after-reload' });
  assert.equal(final.statusCode, 200); assert.equal(reload.last.questionId, 's03_limitacion');
  assert.deepEqual(reload.doc.respuestas.s03_sintomas_tabla, [fila]);
  assert.equal(reload.doc.fase1.borradorSintomas, undefined);
});
test('mezcla edición manual y voz sin perder celdas, y respeta confirmación manual', async () => {
  const h = harness({ interpret: accepted, sintomas: input => conversarSintomas(input, async () =>
    decision({ cambios: [{ fila: 0, campos: campos({ 1: 'cinco' }) }] })) });
  await complete(h, 's03_sintomas_tabla');
  const result = await h.send('Cinco', { borradorTablaSintomas: [campos({ 0: 'Molestia escrita', 5: 'Un mes' })] });
  assert.equal(result.statusCode, 200);
  assert.equal(h.last.borradorTablaSintomas[0][columnas[5]], 'Un mes');
  const selected = h.last.borradorTablaSintomas;
  await h.send('Confirmar tabla', { valorRespuesta: selected });
  assert.deepEqual(h.doc.respuestas.s03_sintomas_tabla, selected);
  assert.equal(h.doc.fase1.borradorSintomas, undefined);
});
test('mantiene las alertas de urgencia y valoración presencial del flujo', async () => {
  for (const flag of ['alertaUrgente', 'alertaPresencial']) {
    const h = harness({ interpret: accepted, sintomas: input => conversarSintomas(input, async () => decision({ [flag]: true })) });
    await complete(h, 's03_sintomas_tabla');
    const r = await h.send('Relato sintético para comprobar el enrutamiento de alertas');
    assert.equal(r.statusCode, 200); assert.equal(h.last[flag], true);
    if (flag === 'alertaUrgente') { assert.equal(h.doc.fase1.estado, 'alerta'); assert.equal(h.last.questionId, null); }
    assert.equal(h.doc.respuestas.s03_sintomas_tabla, undefined);
  }
});
test('un fallo del proveedor o un borrador inválido no cambia la versión ni el registro', async () => {
  const h = harness({ interpret: accepted, sintomas: input => conversarSintomas(input, async () => { throw Error('Provider offline'); }) });
  await complete(h, 's03_sintomas_tabla'); const before = h.doc;
  assert.equal((await h.send(relato)).statusCode, 503); assert.deepEqual(h.doc, before);
  assert.equal((await h.send(relato, { borradorTablaSintomas: [{ unknown: 'inventado' }] })).statusCode, 400);
  assert.deepEqual(h.doc, before);
});
