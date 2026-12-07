// Código real con Mongo, BPO y Bedrock sustituidos; no lee .env ni usa pacientes reales.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const crypto = require('node:crypto');
class AppError extends Error { constructor(message, statusCode) { super(message); this.statusCode = statusCode; } }
const errors = { AppError, handleError: (e, res) => res.status(e.statusCode || 500).json({ success: false, message: e.message }) };
function load(file, deps, env = {}, fetch = () => { throw Error('Red no permitida'); }) {
  const code = ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'process', 'fetch', code)(id => {
    if (id in deps) return deps[id]; throw Error('Import no simulado: ' + id);
  }, module, module.exports, { env }, fetch);
  return module.exports;
}
const rdaQuestion = { id: 'rda-1', type: 'single', text: 'Pregunta RDA', options: [{ value: 'no', label: 'No' }] };
const { snapshotInterrogatorioVoz: snapshot } = load('services/paciente/interrogatorioVozFlow.ts', {
  crypto, '../../utils/errors': errors, './preguntasRDAFlow': { siguientePreguntaRDA: r => r.rdaCompleta ? undefined : rdaQuestion, preguntasRDAParaRespuestas: () => [] },
  '../ai/antecedentesFamiliaConversacion': require('./familia-conversacion-harness.cjs').familia,
  '../ai/medicamentosConversacion': require('./antecedentes-harness.cjs').medicamentosConversacion,
});
const id = 'a'.repeat(24), sid = '12345678-1234-1234-1234-123456789012';
const vista = { fase: 'fase1', version: 2, generacion: 0, questionId: 'q1' };
function documento() { return { _id: id, estado: 'en_proceso', respuestas: { privado: 'NO ENVIAR' },
  fase1: { version: 2, preguntaId: 'q1', estado: 'recopilando', preguntas: [{ id: 'q1', type: 'single', text: 'Pregunta', options: [{ value: 'si', label: 'Sí' }] }],
    ultimaRespuesta: { respuesta: 'Texto visible', oculto: 'NO ENVIAR' }, historial: [{ texto: 'NO ENVIAR' }] } }; }
test('snapshot deriva pregunta visible, filtra perfil/historial y datos adicionales del navegador', () => {
  const result = snapshot(documento(), { ...vista, secreto: 'NO ENVIAR', pregunta: { texto: 'NO ENVIAR' } });
  assert.equal(result.pregunta.texto, 'Texto visible');
  assert.deepEqual(result.pregunta.opciones, [{ value: 'si', label: 'Sí' }]);
  assert.equal(JSON.stringify(result).includes('NO ENVIAR'), false);
  assert.equal(result.revision, snapshot(documento(), vista).revision);
});
test('versiones, pregunta y generación antiguas se rechazan antes de hablar', () => {
  for (const patch of [{ version: 1 }, { questionId: 'otra' }, { generacion: 1 }, { version: -1 }, { fase: 'inventada' }]) {
    assert.throws(() => snapshot(documento(), { ...vista, ...patch }), e => e.statusCode === 409);
  }
  const doc = documento(); doc.fase2Reinicio = { pendiente: true };
  assert.throws(() => snapshot(doc, vista), e => e.statusCode === 409);
  delete doc.fase2Reinicio; doc.estado = 'completado';
  assert.throws(() => snapshot(doc, vista), e => e.statusCode === 409);
});

test('voz incluye la categoría guardada anterior al seguimiento sin copiar historial ni perfil', () => {
  const doc = documento();
  doc.fase1.preguntas.push({ id: 'tipo_alergia', text: '¿A qué tipo de sustancias tienes alergia?', type: 'single',
    options: [{ value: 'medicamentos', label: 'Medicamentos' }, { value: 'alimentos', label: 'Alimentos' }] });
  doc.fase1.turnos = [{ respuesta: { questionId: 'tipo_alergia' } }, { respuesta: { questionId: 'q1' } }];
  doc.respuestas.tipo_alergia = 'medicamentos';
  const before = snapshot(doc, vista);
  assert.deepEqual(before.anterior, { questionId: 'tipo_alergia', texto: '¿A qué tipo de sustancias tienes alergia?', tipo: 'single',
    respuesta: 'Medicamentos', opciones: doc.fase1.preguntas[1].options });
  assert.equal(JSON.stringify(before).includes('NO ENVIAR'), false);
  doc.respuestas.tipo_alergia = 'alimentos';
  const after = snapshot(doc, vista);
  assert.equal(after.anterior.respuesta, 'Alimentos'); assert.notEqual(after.revision, before.revision);
  const forged = snapshot(doc, { ...vista, anterior: { respuesta: 'Inventada' } });
  assert.equal(forged.anterior.respuesta, 'Alimentos');
});

test('el contexto anterior omite objetos, respuestas largas y campos no guardados', () => {
  const doc = documento();
  doc.fase1.preguntas.push({ id: 'anterior', text: 'Pregunta anterior', type: 'text' });
  doc.fase1.turnos = [{ respuesta: { questionId: 'anterior' } }];
  for (const value of [undefined, { codigo: 'privado' }, 'x'.repeat(501), [{ codigo: 'privado' }]]) {
    doc.respuestas.anterior = value;
    assert.equal(snapshot(doc, vista).anterior, undefined);
  }
});
test('editor, resumen y pausas nunca se presentan como respuesta ordinaria', () => {
  const doc = documento(); doc.fase1.ultimaRespuesta.busqueda = { source: 'cie10' };
  assert.equal(snapshot(doc, vista).modo, 'editor');
  doc.fase1.estado = 'resumen'; assert.equal(snapshot(doc, vista).modo, 'revision');
  doc.fase1.estado = 'alerta'; assert.equal(snapshot(doc, vista).modo, 'pausa');
  doc.fase1.confirmada = true;
  assert.throws(() => snapshot(doc, vista));
  doc.fase2 = { ...doc.fase1, confirmada: false, estado: 'preguntando', examenesPendientes: true };
  assert.equal(snapshot(doc, { ...vista, fase: 'fase2' }).modo, 'pausa');
});
test('RDA requiere fase1 confirmada y pregunta canónica pendiente', () => {
  const doc = documento(), view = { ...vista, fase: 'rda', version: 0, questionId: 'rda-1' };
  assert.throws(() => snapshot(doc, view)); doc.fase1.confirmada = true;
  assert.equal(snapshot(doc, view).pregunta.texto, 'Pregunta RDA');
  doc.respuestas.rdaCompleta = true; assert.throws(() => snapshot(doc, view));
});

test('la pantalla de exámenes tiene voz estable durante la preparación y no expone la ronda oculta', () => {
  const doc = documento(); doc.fase1.confirmada = true; doc.respuestas.rdaCompleta = true; doc.rdaVersion = 3;
  const view = { fase: 'fase2', questionId: '_examenes', version: 3, generacion: 0 };
  const before = snapshot(doc, view);
  assert.equal(before.modo, 'examenes'); assert.equal(before.pregunta.tipo, 'file_upload');
  assert.equal(before.pregunta.texto, 'Mientras preparo tus preguntas, ¿tienes exámenes médicos recientes (últimos 3 meses) que quieras compartir?');
  doc.fase2 = { version: 10, preguntaId: 'q-oculta', estado: 'preguntando', examenesPendientes: true,
    preguntas: [{ id: 'q-oculta', type: 'single', text: 'PREGUNTA TODAVÍA OCULTA' }], ultimaRespuesta: { respuesta: 'PREGUNTA TODAVÍA OCULTA', resumenItems: ['PRIVADO'] } };
  const ready = snapshot(doc, view); assert.equal(ready.revision, before.revision);
  assert.equal(ready.anterior, undefined); assert.equal(ready.resumen, undefined);
  assert.equal(JSON.stringify(ready).includes('OCULTA'), false);
  doc.fase2.version++; assert.equal(snapshot(doc, view).revision, before.revision);
  for (const patch of [{ version: 0 }, { generacion: 1 }]) assert.throws(() => snapshot(doc, { ...view, ...patch }));
  doc.fase2.examenesPendientes = false; assert.throws(() => snapshot(doc, view));
  doc.fase2.examenesPendientes = true; doc.respuestas.rdaCompleta = false; assert.throws(() => snapshot(doc, view));
  doc.respuestas.rdaCompleta = true; doc.estado = 'completado'; assert.throws(() => snapshot(doc, view));
});

test('las dos fases envían el resumen visible completo y cambian la revisión al corregirlo', () => {
  for (const fase of ['fase1', 'fase2']) {
    const doc = documento();
    if (fase === 'fase2') { doc.fase1.confirmada = true; doc.fase2 = structuredClone(doc.fase1); doc.fase2.confirmada = false; }
    const resumenItems = Array.from({ length: 8 }, (_, i) => `Punto sintético ${i + 1}.`);
    Object.assign(doc[fase], { estado: 'resumen', preguntaId: null, ultimaRespuesta: { respuesta: 'Revisemos tu entrevista.', resumenItems } });
    const view = { ...vista, fase, questionId: null };
    const before = snapshot(doc, view);
    assert.equal(before.modo, 'revision'); assert.deepEqual(before.resumen, resumenItems);
    assert.equal(JSON.stringify(before).includes('NO ENVIAR'), false);
    doc[fase].ultimaRespuesta.resumenItems = [...resumenItems.slice(0, -1), 'Último punto corregido.'];
    const after = snapshot(doc, view);
    assert.notEqual(after.revision, before.revision); assert.equal(after.resumen.at(-1), 'Último punto corregido.');
  }
});

test('tras confirmar solo permite leer el mensaje de cierre persistido en ambas fases', () => {
  for (const fase of ['fase1', 'fase2']) {
    const doc = documento();
    doc.fase1 = { ...doc.fase1, confirmada: true, estado: 'resumen', preguntaId: null,
      ultimaRespuesta: { respuesta: 'Mensaje introductorio anterior', enfoqueAbordaje: 'Enfoque de abordaje visible.', resumenItems: ['NO LEER RESUMEN OTRA VEZ'] } };
    if (fase === 'fase2') {
      doc.estado = 'completado';
      doc.fase2 = { version: 3, preguntaId: null, estado: 'confirmada', preguntas: [],
        ultimaRespuesta: { respuesta: 'Mensaje de despedida visible.', resumenItems: ['NO LEER RESUMEN OTRA VEZ'] } };
    }
    const view = { ...vista, fase, version: doc[fase].version, questionId: null };
    const before = structuredClone(doc);
    const result = snapshot(doc, { ...view, texto: 'NO LEER TEXTO DEL NAVEGADOR' });
    assert.equal(result.modo, 'cierre'); assert.equal(result.estado, 'confirmada');
    assert.equal(result.pregunta.texto, fase === 'fase1' ? 'Enfoque de abordaje visible.' : 'Mensaje de despedida visible.');
    assert.equal(result.resumen, undefined); assert.equal(result.anterior, undefined);
    assert.equal(JSON.stringify(result).includes('NO LEER'), false);
    assert.deepEqual(doc, before, 'lectura sin modificar la entrevista confirmada');
    assert.throws(() => snapshot(doc, { ...view, version: view.version - 1 }), e => e.statusCode === 409);
    assert.throws(() => snapshot(doc, { ...view, generacion: 1 }), e => e.statusCode === 409);
    assert.throws(() => snapshot(doc, { ...view, questionId: 'q1' }), e => e.statusCode === 409);
  }
});
test('alternativas CIUO dinámicas y tipo de editor coinciden con lo visible', () => {
  const doc = documento(); doc.fase1.preguntaId = '_ciuo';
  doc.fase1.ciuoCandidatos = [{ codigo: '1234', nombre: 'Ocupación de prueba' }];
  const result = snapshot(doc, { ...vista, questionId: '_ciuo' });
  assert.equal(result.modo, 'respuesta');
  assert.deepEqual(result.pregunta.opciones, [{ value: '1234', label: 'Ocupación de prueba' }, { value: 'ninguna', label: 'Ninguna de estas' }]);
  doc.fase1.preguntaId = 'q1'; doc.fase1.ultimaRespuesta.questionType = 'search'; doc.fase1.ultimaRespuesta.busqueda = { source: 'cie10' };
  assert.equal(snapshot(doc, vista).pregunta.tipo, 'search'); assert.equal(snapshot(doc, vista).modo, 'editor');
});
function harness(options = {}) {
  let stored = options.session || null;
  const remote = [], queries = [];
  const model = { findOne: query => { queries.push(query); return { lean: async () => options.own === false ? null : documento() }; } };
  const sessions = {
    findOne: async query => { queries.push(query); return stored; },
    findOneAndUpdate: async (query, update) => {
      queries.push(query);
      if (options.duplicate) throw Object.assign(Error('duplicate'), { code: 11000 });
      stored = { ...stored, ...update.$set };
      if (update.$inc) stored.sequence += update.$inc.sequence;
      if (update.$unset) for (const key of Object.keys(update.$unset)) delete stored[key];
      return stored;
    },
    updateOne: async (query, update) => { queries.push(query); if (!stored) return;
      Object.assign(stored, update.$set); if (update.$unset) for (const key of Object.keys(update.$unset)) delete stored[key]; },
  };
  const env = { INTERROGATORIO_BPO_API_URL: 'https://example.test/tenant/api', INTERROGATORIO_BPO_AGENT_ID: 'b'.repeat(24), INTERROGATORIO_BPO_API_KEY: 'backend-only' };
  const controller = load('controllers/paciente/interrogatorioVozController.ts', {
    crypto: { randomUUID: () => sid }, '../../models/Interrogatorio': model, '../../models/SesionInterrogatorioVoz': sessions,
    '../../services/paciente/interrogatorioVozFlow': { snapshotInterrogatorioVoz: snapshot }, '../../utils/errors': errors,
  }, { ...env, ...options.env }, async (url, init) => {
    remote.push({ url, ...init });
    if (options.fail) throw Error('provider secret should not leak');
    return { ok: true, json: async () => ({ session_id: 'c'.repeat(32), livekit: { token: 'room-short', url: 'wss://example.test', room: 'clinical-test', bot_identity: 'copiloto-test' } }) };
  });
  const req = { userId: 'patient-test', params: { interrogatorioId: id, sessionId: sid }, body: { vista } };
  const res = { statusCode: 200, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; } };
  return { controller, req, res, remote, queries, get stored() { return stored; } };
}
test('solo propietario puede iniciar y la clave externa nunca se devuelve al navegador', async () => {
  const denied = harness({ own: false }); await denied.controller.iniciarInterrogatorioVoz(denied.req, denied.res);
  assert.equal(denied.res.statusCode, 404); assert.equal(denied.remote.length, 0);
  const h = harness(); await h.controller.iniciarInterrogatorioVoz(h.req, h.res);
  assert.equal(h.res.statusCode, 200); assert.equal(h.res.body.data.sessionId, sid);
  assert.equal(h.queries[0].pacienteId, 'patient-test');
  assert.equal(h.remote[0].headers.Authorization, 'Bearer backend-only');
  assert.equal(JSON.stringify(h.res.body).includes('backend-only'), false);
});
test('reserva activa y carrera de dos pestañas impiden duplicar sesiones', async () => {
  for (const options of [{ session: { activa: true, leaseUntil: new Date(Date.now() + 60000) } }, { duplicate: true }]) {
    const h = harness(options); await h.controller.iniciarInterrogatorioVoz(h.req, h.res);
    assert.equal(h.res.statusCode, 409); assert.equal(h.remote.length, 0);
  }
});
test('fallo de proveedor libera reserva sin exponer su error', async () => {
  const h = harness({ fail: true }); await h.controller.iniciarInterrogatorioVoz(h.req, h.res);
  assert.equal(h.res.statusCode, 503); assert.equal(h.stored.activa, false);
  assert.equal(JSON.stringify(h.res.body).includes('provider secret'), false);
});
test('sincronización incrementa secuencia y valida estado antes de enviarlo', async () => {
  const h = harness(); await h.controller.iniciarInterrogatorioVoz(h.req, h.res);
  h.req.body.snapshot = { pregunta: { texto: 'FALSA' } };
  await h.controller.sincronizarInterrogatorioVoz(h.req, h.res);
  const body = JSON.parse(h.remote.at(-1).body);
  assert.equal(body.sequence, 1); assert.equal(body.snapshot.pregunta.texto, 'Texto visible');
  h.req.body.vista = { ...vista, version: 1 }; const count = h.remote.length;
  await h.controller.sincronizarInterrogatorioVoz(h.req, h.res);
  assert.equal(h.res.statusCode, 409); assert.equal(h.remote.length, count);
});
test('configuración incompleta o URL insegura no abre sesiones', async () => {
  for (const env of [{ INTERROGATORIO_BPO_AGENT_ID: '' }, { INTERROGATORIO_BPO_API_URL: 'http://example.test' }]) {
    const h = harness({ env }); await h.controller.iniciarInterrogatorioVoz(h.req, h.res);
    assert.equal(h.res.statusCode, 503); assert.equal(h.remote.length, 0);
  }
});
test('iniciar por voz obtiene pregunta sin registrar síntoma ficticio ni llamar IA; reintento es idempotente', async () => {
  const { harness: fase1 } = require('./test-fase1.cjs');
  const h = fase1(); const body = { accion: 'iniciar', requestId: 'voice-bootstrap', version: 0, questionId: null };
  const result = await h.send('Comenzar entrevista', body);
  assert.equal(result.statusCode, 200); assert.ok(h.last.questionId); assert.equal(h.aiCalls, 0);
  assert.equal(h.doc.respuestas.s03_sintoma_principal, undefined);
  assert.equal(h.doc.fase1.historial.some(m => m.rol === 'usuario'), false);
  const count = h.doc.fase1.historial.length;
  await h.send('Comenzar entrevista', body);
  assert.equal(h.doc.fase1.historial.length, count); assert.equal(h.aiCalls, 0);
});
