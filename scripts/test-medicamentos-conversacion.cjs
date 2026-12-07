const test = require('node:test');
const assert = require('node:assert/strict');
const { medicamentosConversacion: servicio, medicamentos, load, errors } = require('./antecedentes-harness.cjs');
const { snapshot } = require('./familia-conversacion-harness.cjs');
const contexto = { pacienteId: 'synthetic-patient', interrogatorioId: 'a'.repeat(24), questionId: 's01_medicamentos_actuales', version: 22, generacion: 0 };
const decision = (accion = 'aportar', contieneDatos = true, noRecuerdaMas = false) => ({ accion, contieneDatos, noRecuerdaMas });
const interpretar = async input => ({ registro: { estado: 'toma', textoOriginal: input.texto, aclaraciones: input.aclaraciones,
  medicamentos: ['vitamina C', input.aclaraciones.length ? 'acetaminofén' : 'nombre incierto'].map(nombre => ({ codigo: null, nombre,
    textoOriginal: nombre, origen: 'declarado', estadoCodificacion: 'pendiente', requiereRevisionMedica: true })) },
  preguntas: input.finalizarPendientes ? [] : [input.aclaraciones.length ? '¿Qué concentración aparece en el envase?' : '¿Puedes confirmar el nombre del segundo producto?'],
  aclaracionesSolicitadas: [], limiteAclaraciones: 8 });
const turno = (texto, d, token, interpret = interpretar) => servicio.conversarMedicamentos({ contexto, texto, token }, async () => d, interpret);

test('el contexto firmado conserva la pregunta de cada turno y no inventa contexto para borradores antiguos', async () => {
  const first = await turno('Productos de prueba', decision());
  const second = await turno('Dice quinientos miligramos', decision(), first.contexto.token, async input => {
    assert.equal(input.aclararPorProducto, true);
    assert.deepEqual([...input.preguntasPorFuente], ['¿Qué medicamentos o suplementos tomas actualmente?', first.pregunta]);
    return interpretar(input);
  });
  const estado = servicio.leerContextoMedicamentos(second.contexto.token, contexto);
  delete estado.preguntasPorFuente;
  const antiguo = require('jsonwebtoken').sign({ proposito: 'conversacion_medicamentos', ...contexto, estado }, require('./antecedentes-harness.cjs').env.JWT_SECRET);
  await turno('Una aclaración nueva', decision(), antiguo, async input => {
    assert.deepEqual([...input.preguntasPorFuente], [null, null, second.pregunta]);
    return interpretar(input);
  });
});

test('varios productos y corrección conservan el relato, sincronizan la aclaración y solo se guardan al continuar', async () => {
  const first = await turno('Uso vitamina C y un producto cuyo nombre no recuerdo bien', decision());
  assert.equal(first.registro.medicamentos.length, 2); assert.equal(first.finalizar, false); assert.equal(first.valor, undefined);
  assert.equal(servicio.preguntaMedicamentosVoz(first.contexto.token, first.contexto.revision, contexto), first.pregunta);
  const second = await turno('El nombre es acetaminofén', decision(), first.contexto.token);
  assert.equal(second.registro.textoOriginal, first.registro.textoOriginal);
  assert.deepEqual([...second.registro.aclaraciones], ['El nombre es acetaminofén']);
  assert.notEqual(second.contexto.revision, first.contexto.revision);
  const last = await turno('Guardemos lo que sé y sigamos', decision('continuar', false), second.contexto.token,
    async () => { throw Error('No reinterpretar datos ya validados al confirmar'); });
  assert.equal(last.finalizar, true);
  const saved = medicamentos.leerMedicamentos(last.valor.comprobante, { pacienteId: contexto.pacienteId,
    interrogatorioId: contexto.interrogatorioId, questionId: contexto.questionId, referencia: 'paciente', generacion: 0 });
  assert.equal(saved.medicamentos.length, 2); assert(saved.medicamentos.every(m => m.codigo === null));
  assert.deepEqual(saved.aclaraciones, ['El nombre es acetaminofén']);
  const doc = { _id: contexto.interrogatorioId, pacienteId: contexto.pacienteId, estado: 'en_proceso',
    fase1: { version: 22, preguntaId: contexto.questionId, estado: 'recopilando', preguntas: [{ id: contexto.questionId, type: 'search' }] } };
  const snap = snapshot(doc, { fase: 'fase1', ...contexto, editorToken: first.contexto.token, editorRevision: first.contexto.revision });
  assert.equal(snap.modo, 'respuesta'); assert.equal(snap.pregunta.texto, first.pregunta);
  assert.equal(snap.editorRevision, first.contexto.revision); assert.equal(JSON.stringify(snap).includes(first.contexto.token), false);
  assert.throws(() => snapshot(doc, { fase: 'fase1', ...contexto, editorToken: first.contexto.token, editorRevision: '0'.repeat(64) }));
});

test('desconocimiento no borra productos ni guarda solo; continuar con datos nuevos los interpreta antes', async () => {
  const first = await turno('Dos productos de prueba', decision());
  const unknown = await turno('No tengo la caja ni recuerdo más', decision('aportar', true, true), first.contexto.token);
  assert.equal(unknown.finalizar, false); assert.equal(unknown.listo, true); assert.equal(unknown.registro.medicamentos.length, 2);
  let called = false;
  const last = await turno('Corrijo un nombre y continuamos', decision('continuar', true), unknown.contexto.token, async input => {
    called = true; assert.equal(input.aclaraciones.at(-1), 'Corrijo un nombre y continuamos'); assert.equal(input.finalizarPendientes, true);
    return interpretar(input);
  });
  assert(called); assert(last.finalizar);
  const empty = await turno('Continuar', decision('continuar', false));
  assert.equal(empty.finalizar, false); assert.equal(empty.valor, undefined);
});

test('contexto ajeno, alterado o de otra versión se rechaza antes del proveedor; recuperación acotada', async () => {
  const first = await turno('Producto de prueba', decision());
  for (const patch of [{ pacienteId: 'otro' }, { questionId: 's01_enfermedades_familia' }, { version: 23 }, { generacion: 1 }])
    assert.throws(() => servicio.leerContextoMedicamentos(first.contexto.token, { ...contexto, ...patch }));
  let calls = 0;
  await assert.rejects(() => servicio.conversarMedicamentos({ contexto, texto: 'Prueba' }, async () => { calls++; return {}; }, interpretar));
  assert.equal(calls, 2);
});

test('endpoint limita cuenta, pregunta y versión antes y después de interpretar; no persiste borradores', async () => {
  let calls = 0, move = false;
  const doc = { estado: 'en_proceso', fase1: { estado: 'recopilando', preguntaId: contexto.questionId, version: contexto.version } };
  const controller = load('src/controllers/paciente/medicamentosReferidosController.ts', {
    '../../models/Interrogatorio': { findOne: q => ({ select: () => ({ lean: async () => q.pacienteId === contexto.pacienteId ? doc : null }) }) },
    '../../utils/errors': errors, '../../services/ai/medicamentosReferidos': medicamentos,
    '../../services/ai/medicamentosConversacion': { conversarMedicamentos: async () => { calls++; if (move) doc.fase1.version++; return {}; } },
  });
  const send = async (body = {}, userId = contexto.pacienteId) => {
    const res = { code: 200, status(n) { this.code = n; return this; }, json(v) { this.body = v; }, setHeader() {} };
    await controller.conversarMedicamentosReferidos({ userId, body: { ...contexto, texto: 'Texto ficticio', ...body } }, res); return res;
  };
  assert.equal((await send({}, 'otro')).code, 404); assert.equal((await send({ version: 1 })).code, 409); assert.equal(calls, 0);
  assert.equal((await send()).code, 200); move = true; assert.equal((await send()).code, 409); assert.equal(calls, 2);
});
