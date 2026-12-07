const test = require('node:test');
const assert = require('node:assert/strict');
const { familia, opciones, contexto, clasificacion, interpretar } = require('./familia-conversacion-harness.cjs');
const { semantic } = require('./antecedentes-harness.cjs');
const turn = (texto, decision, token, interpretarTurno = interpretar) => familia.conversarFamilia({ contexto, opciones, texto, token }, async () => decision, interpretarTurno);

test('una aclaración vacía se reinterpreta una sola vez con el relato original antes de llamar al intérprete clínico', async () => {
  const texto = 'Pues, joven, el que tiene diabetes es mi madre';
  let coordinaciones = 0, interpretaciones = 0;
  const result = await familia.conversarFamilia({ contexto, opciones, texto }, async (_system, datos) => {
    coordinaciones++;
    assert.equal(datos.fuentes[datos.turnoActual].texto, texto);
    if (coordinaciones === 1) return { accion: 'aclarar', registros: [], quitar: [], pregunta: '', explicacion: '' };
    assert.equal(datos.reparacion.motivo, 'Aclaración familiar inválida');
    assert.equal(interpretaciones, 0);
    return clasificacion('madre', texto);
  }, async input => { interpretaciones++; return interpretar(input); });
  assert.equal(coordinaciones, 2); assert.equal(interpretaciones, 1);
  assert.equal(result.familiares.length, 1); assert.equal(result.familiares[0].familiarId, 'madre');
  assert.equal(result.familiares[0].resultado.registro.textoOriginal, texto);
  assert.equal(result.finalizar, false); assert.match(result.pregunta, /tipo 1, tipo 2/);
});
test('la recuperación tiene un límite y no acepta registros inventados ni devuelve causas sensibles', async () => {
  let calls = 0, clinical = 0;
  await assert.rejects(() => familia.conversarFamilia({ contexto, opciones, texto: 'Un relato ficticio' }, async () => {
    calls++; return clasificacion('inventado', 'Una enfermedad no declarada');
  }, async () => { clinical++; throw Error('No debe llamarse'); }), error => {
    assert.equal(familia.diagnosticoFalloFamilia(error).etapa, 'coordinacion_validacion');
    assert.equal(familia.diagnosticoFalloFamilia(error).causa, 'Asignación familiar inválida');return true;
  });
  assert.equal(calls, 2); assert.equal(clinical, 0);
  await assert.rejects(() => familia.conversarFamilia({ contexto, opciones, texto: 'Relato privado de prueba' },
    async () => { throw Error('credencial-privada y relato sensible'); }), error => {
      const diagnostic = JSON.stringify(familia.diagnosticoFalloFamilia(error));
      assert.equal(diagnostic.includes('credencial'), false);assert.equal(diagnostic.includes('sensible'), false);
      assert.equal(familia.diagnosticoFalloFamilia(error).etapa, 'coordinacion_modelo');return true;
    });
});

test('relato natural, aclaración contextual y continuación mantienen a la madre sin guardar antes de tiempo', async () => {
  const texto = 'Pues en mi casa la que sufre de diabetes desde hace años es mi madre';
  const first = await turn(texto, clasificacion('madre', texto));
  assert.equal(first.familiares[0].familiarId, 'madre');
  assert.equal(first.finalizar, false);
  assert.match(first.pregunta, /tipo 1, tipo 2/);
  assert.equal(familia.preguntaFamiliaVoz(first.contexto.token, first.contexto.revision, contexto), first.pregunta);
  const second = await turn('Pues es la segunda, la tipo dos', clasificacion('madre', 'Pues es la segunda, la tipo dos'), first.contexto.token);
  assert.equal(second.familiares.length, 1); assert.equal(second.listo, true);
  assert.equal(second.familiares[0].resultado.registro.textoOriginal, texto);
  assert.equal(second.familiares[0].resultado.registro.aclaraciones[0], 'Pues es la segunda, la tipo dos');
  assert.notEqual(first.contexto.revision, second.contexto.revision);
  const last = await turn('No, sigamos', { accion: 'terminar', registros: [], quitar: [] }, second.contexto.token);
  assert.equal(last.finalizar, true);
  const record = semantic.leerSugerencia(last.valor.familiares[0].comprobante, { pacienteId: contexto.pacienteId,
    interrogatorioId: contexto.interrogatorioId, questionId: contexto.questionId, generacion: 0, referencia: '01:madre' });
  assert.equal(record.textoOriginal, texto);
});
test('no permite terminar con una aclaración pendiente; no lo sé conserva el relato', async () => {
  const first = await turn('Mi mamá tiene diabetes', clasificacion('madre', 'Mi mamá tiene diabetes'));
  const blocked = await turn('Sigamos', { accion: 'terminar', registros: [], quitar: [] }, first.contexto.token);
  assert.equal(blocked.finalizar, false); assert.equal(blocked.pregunta, first.pregunta);
  const unknown = await turn('No lo sé', clasificacion('madre', 'No lo sé'), blocked.contexto.token);
  assert.equal(unknown.familiares[0].resultado.registro.enfermedades.length, 1); assert.equal(unknown.listo, true);
});
test('relato sin parentesco conserva las fuentes hasta identificar al familiar', async () => {
  const first = await turn('Hay alguien con diabetes', { accion: 'aclarar', pregunta: '¿Qué familiar tiene diabetes?', registros: [], quitar: [] });
  assert.equal(first.familiares.length, 0);
  const next = await turn('Es mi mamá', { accion: 'registrar', quitar: [], registros: [{ clave: 'madre',
    fragmentos: [{ fuente: 0, texto: 'Hay alguien con diabetes' }, { fuente: 1, texto: 'Es mi mamá' }] }] }, first.contexto.token);
  assert.equal(next.familiares[0].resultado.registro.textoOriginal, 'Hay alguien con diabetes');
  assert.equal(familia.leerContextoFamilia(next.contexto.token, contexto).sinAsignar.length, 0);
});
test('separa varios familiares sin copiar todo el turno a cada uno', async () => {
  const first = await turn('Mi madre tiene diabetes y mi padre hipertensión', { accion: 'registrar', quitar: [], registros: [
    { clave: 'madre', fragmentos: [{ fuente: 0, texto: 'Mi madre tiene diabetes' }] },
    { clave: 'padre', fragmentos: [{ fuente: 0, texto: 'mi padre hipertensión' }] },
  ] });
  assert.equal(first.familiares.length, 2);
  assert.equal(first.familiares[1].resultado.registro.textoOriginal, 'mi padre hipertensión');
});
test('rechaza evidencia inventada, parentescos no permitidos y decisiones mal formadas', async () => {
  for (const decision of [clasificacion('inventado', 'Diabetes'), clasificacion('madre', 'Dato que no dijo'),
    clasificacion('madre', 'Diabetes', 9), { accion: 'explicar', registros: [], quitar: [] }]) {
    await assert.rejects(() => turn('Diabetes', decision));
  }
});
test('el seguimiento hablado exige firma, revisión, propietario, versión y generación vigentes', async () => {
  const first = await turn('Mi mamá tiene diabetes', clasificacion('madre', 'Mi mamá tiene diabetes'));
  for (const patch of [{ pacienteId: 'otro' }, { interrogatorioId: 'b'.repeat(24) }, { questionId: 'otra' }, { version: 22 }, { generacion: 1 }]) {
    assert.throws(() => familia.preguntaFamiliaVoz(first.contexto.token, first.contexto.revision, { ...contexto, ...patch }));
  }
  assert.throws(() => familia.preguntaFamiliaVoz(first.contexto.token + 'x', first.contexto.revision, contexto));
  assert.throws(() => familia.preguntaFamiliaVoz(first.contexto.token, 'a'.repeat(64), contexto));
});
