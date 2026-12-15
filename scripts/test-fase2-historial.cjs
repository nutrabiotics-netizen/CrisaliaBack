// Controlador y contrato de voz reales, con el agente y la persistencia en memoria.
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, seleccionar, informe } = require('./test-fase2.cjs');
const { snapshot } = require('./familia-conversacion-harness.cjs');

function sinHistorial(res) {
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.guardado, true);
  assert.equal(Object.hasOwn(res.body.data, 'historial'), false);
}

function voz(doc, data) {
  const vista = snapshot(doc, { fase: 'fase2', generacion: doc.fase2Generacion || 0,
    version: data.fase2Version, questionId: data.questionId });
  assert.equal(vista.pregunta.texto, data.respuesta);
  assert.equal(Object.hasOwn(vista, 'historial'), false);
  return vista;
}

test('preparar y continuar no transfieren el historial en la creación, la lectura ni el reintento', async () => {
  const h = harness();
  const preparada = await h.send({ accion: 'preparar' });
  sinHistorial(preparada);
  assert.equal(preparada.body.data.examenesPendientes, true);
  assert.deepEqual((await h.send(preparada.request)).body, preparada.body);
  sinHistorial(await h.send({ accion: 'preparar' }));
  const activa = await h.send({ accion: 'continuar' });
  sinHistorial(activa);
  assert.equal(activa.body.data.examenesPendientes, false);
  assert.deepEqual((await h.send(activa.request)).body, activa.body);
  assert.deepEqual((await h.send({ accion: 'continuar' })).body, activa.body);
  assert.equal(h.agentCalls, 1);
  assert.equal(h.doc.fase2.historial.length, 1);
  const lecturaAnterior = await h.send();
  assert.deepEqual(lecturaAnterior.body.data.historial, h.doc.fase2.historial);
});

test('una ronda con historial largo conserva la selección previa, la voz y la recarga completa', async t => {
  const inicial = harness({ decisions: [seleccionar('s06_toma_medicamentos')] });
  await inicial.send({ accion: 'continuar' });
  const respuesta = await inicial.send({ accion: 'responder', mensajeUsuario: 'No', valorRespuesta: 'no' });
  sinHistorial(respuesta);
  const doc = inicial.doc;
  const anteriores = Array.from({ length: 200 }, (_, i) => ({
    rol: i % 2 ? 'usuario' : 'ia', texto: 'Historial sintético ' + i + '. ' + 'Prueba de tamaño. '.repeat(60),
  }));
  doc.fase2.historial.unshift(...anteriores);
  const h = harness({ doc, decisions: [seleccionar('s11_nivel_estres')] });
  const nueva = await h.send({ accion: 'continuar', requestId: 'otra-ronda' });
  sinHistorial(nueva);
  const guardado = h.doc;
  assert.deepEqual(guardado.fase2.historial.slice(0, -1), doc.fase2.historial);
  assert.equal(guardado.fase2.historial.at(-1).payload.questionId, 's11_nivel_estres');
  assert.deepEqual(guardado.fase2.ultimaRespuesta, nueva.body.data);
  assert.deepEqual((await h.send(nueva.request)).body, nueva.body);
  assert.equal(h.agentCalls, 1);
  assert.deepEqual(h.doc.fase2.historial, guardado.fase2.historial);
  const vista = voz(guardado, nueva.body.data);
  assert.equal(vista.modo, 'respuesta');
  assert.equal(JSON.stringify(vista).includes('Historial sintético'), false);

  const recarga = harness({ doc: guardado });
  const retomada = await recarga.send({ accion: 'reanudar', requestId: 'recarga-larga' });
  assert.equal(recarga.agentCalls, 0);
  const { historial, ...actual } = retomada.body.data;
  assert.deepEqual(historial, guardado.fase2.historial);
  assert.deepEqual(historial.find(m => m.opcionesRespondidas).opcionesRespondidas, respuesta.body.data.opcionesRespuestaAnterior);
  assert.deepEqual(actual, nueva.body.data);
  assert.deepEqual(voz(recarga.doc, actual), vista);
  // Ambas respuestas representan la misma pregunta. Solo cambia la transferencia del historial.
  const completa = Buffer.byteLength(JSON.stringify(retomada.body));
  const parcial = Buffer.byteLength(JSON.stringify(nueva.body));
  assert.ok(completa > 200000 && parcial < completa / 10);
  t.diagnostic(`JSON sin comprimir, ${historial.length} mensajes: ${completa} bytes con historial, ${parcial} bytes al continuar (${(100 * (1 - parcial / completa)).toFixed(2)}% menos).`);
});

test('reanudar al cambiar de ronda incluye todos los mensajes aunque se repita el requestId', async () => {
  const h = harness();
  await h.send({ accion: 'continuar' });
  await h.send({ accion: 'responder', mensajeUsuario: '4', valorRespuesta: 4 });
  assert.equal(h.last.fase2Estado, 'decidiendo');
  const revision = await h.send({ accion: 'reanudar' });
  assert.equal(revision.body.data.fase2Estado, 'resumen');
  assert.deepEqual(revision.body.data.historial, h.doc.fase2.historial);
  const anterior = h.doc.fase2;
  assert.deepEqual((await h.send(revision.request)).body, revision.body);
  assert.deepEqual(h.doc.fase2, anterior);
  assert.equal(h.agentCalls, 2);
});

test('editar el resumen, revisar por voz y confirmar preservan el chat sin repetirlo entre turnos', async () => {
  const h = harness({ interpret: () => ({ respuestas: [{ id: 's11_nivel_estres', valor: 3 }] }) });
  await h.send({ accion: 'continuar' });
  await h.send({ accion: 'responder', mensajeUsuario: '4', valorRespuesta: 4 });
  sinHistorial(await h.send({ accion: 'continuar' }));
  assert.equal(voz(h.doc, h.last).modo, 'revision');
  sinHistorial(await h.send({ accion: 'editar', mensajeUsuario: 'Corregir a tres' }));
  assert.equal(h.doc.respuestas.s11_nivel_estres, 3);
  const revision = await h.send({ accion: 'continuar' });
  sinHistorial(revision);
  const vista = voz(h.doc, h.last);
  assert.equal(vista.modo, 'revision');
  assert.deepEqual(vista.resumen, h.last.resumenItems);
  await h.send({ accion: 'reanudar' });
  assert.deepEqual(h.last.historial, h.doc.fase2.historial);
  assert.equal(h.last.historial.filter(m => m.texto === 'Corregir a tres').length, 1);
  const fin = await h.send({ accion: 'confirmar', mensajeUsuario: 'Sí' });
  sinHistorial(fin);
  assert.equal(fin.body.data.finFase2, true);
  assert.equal(voz(h.doc, h.last).modo, 'cierre');
  assert.deepEqual((await h.send(fin.request)).body, fin.body);
  sinHistorial(await h.send({ accion: 'continuar' }));
  await h.send({ accion: 'reanudar' });
  assert.equal(h.last.fase2Estado, 'confirmada');
  assert.deepEqual(h.last.historial, h.doc.fase2.historial);
  assert.equal(h.last.historial.filter(m => m.texto === 'Sí').length, 1);
  assert.equal(h.agentCalls, 3);
});
