const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file, deps = {}, env = {}, fetchImpl = () => { throw new Error('Red no permitida'); }) {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/', file), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', 'process', 'fetch', output.outputText)(
    id => { if (id in deps) return deps[id]; throw new Error('Import no simulado: ' + id); }, mod, mod.exports, { env }, fetchImpl);
  return mod.exports;
}
const context = load('services/medico/copiloto-voz/contextoClinico.ts');

function harness({ own = true, ended = false, virtual = false, failChime = false, bpoResponse, bpoError } = {}) {
  const db = [], remote = [], chime = [];
  const cita = own ? { _id: 'cita1', pacienteId: 'paciente1', estado: ended ? 'completada' : 'en_consulta', modalidad: virtual ? 'virtual' : 'presencial', meetingId: 'm1' } : null;
  const Sesion = { findOne: async query => { db.push(['session', query]); return null; },
    findOneAndUpdate: async (...args) => { db.push(['claim', ...args]); return {}; },
    updateOne: async (...args) => { db.push(['update', ...args]); } };
  const deps = {
    crypto: { randomUUID: () => 'session-test' }, mongoose: { isValidObjectId: () => true },
    '@aws-sdk/client-chime-sdk-meetings': {
      CreateAttendeeCommand: class { constructor(input) { this.input = input; this.kind = 'create'; } },
      DeleteAttendeeCommand: class { constructor(input) { this.input = input; this.kind = 'delete'; } }
    },
    '../../../config/awsConfig': { chimeClient: { send: async command => { chime.push(command); if (failChime) throw new Error('synthetic'); return { Attendee: { AttendeeId: 'bot1' } }; } } },
    '../../../models/Cita': { findOne: async query => { db.push(['cita', query]); return cita; } },
    '../../../models/Meeting': { findOne: async () => ({ meetingId: 'm1', meetingData: { MeetingId: 'm1' } }) },
    '../../../models/Interrogatorio': { findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => null }) }) }) },
    '../../../models/SesionCopilotoClinico': Sesion,
    '../../../services/medico/copiloto-voz/contextoClinico': context
  };
  const env = { COPILOTO_BPO_API_URL: 'https://example.test/tenant-A/api', COPILOTO_BPO_AGENT_ID: 'a'.repeat(24), COPILOTO_BPO_API_KEY: 'secreto-servidor' };
  const controller = load('controllers/medico/copiloto-voz/copilotoClinicoController.ts', deps, env,
    async (url, init) => {
      remote.push({ url, ...init });
      if (bpoError) throw bpoError;
      return bpoResponse || { ok: true, json: async () => ({ session_id: 'bpo1', livekit: { url: 'wss://room.example.test', token: 'short-room-token', room: 'clinical-bpo1', bot_identity: 'copiloto-bpo1' } }) };
    });
  const res = { statusCode: 200, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; } };
  return { controller, res, db, remote, chime };
}

test('contexto excluye identificación y usa hallazgos actuales sobre el prellenado', () => {
  const result = context.contextoClinico('virtual', 'motivo', { examenMedico: 'antiguo', pacienteNombre: 'PRIVADO' }, null,
    { examenMedico: 'nuevo', telefono1: 'PRIVADO', numeroIdentificacion: 'PRIVADO', email: 'PRIVADO' });
  assert.equal(result.consulta.examenMedico, 'nuevo');
  assert.equal(JSON.stringify(result).includes('PRIVADO'), false);
  assert.throws(() => context.contextoClinico('virtual', 'x'.repeat(41000), {}, null, {}));
});

test('médico sin relación con la cita no crea sesión ni participante', async () => {
  const h = harness({ own: false });
  await h.controller.iniciarCopilotoClinico({ userId: 'medico1', body: { citaId: 'cita1' } }, h.res);
  assert.equal(h.res.statusCode, 404);
  assert.equal(h.remote.length, 0);
  assert.equal(h.chime.length, 0);
  assert.equal(h.db[0][1].medicoId, 'medico1');
});

test('consulta finalizada no permite activar copiloto', async () => {
  const h = harness({ ended: true });
  await h.controller.iniciarCopilotoClinico({ userId: 'm', body: { citaId: 'c' } }, h.res);
  assert.equal(h.res.statusCode, 409); assert.equal(h.remote.length, 0);
});

test('participante IA publica audio y conserva tenant sin exponer clave BPO', async () => {
  const h = harness({ virtual: true });
  await h.controller.iniciarCopilotoClinico({ userId: 'm', body: { citaId: 'cita1', meetingId: 'm1' } }, h.res);
  assert.equal(h.res.statusCode, 200);
  assert.deepEqual(h.chime[0].input.Capabilities, { Audio: 'Send', Video: 'None', Content: 'None' });
  assert.equal(h.res.body.data.livekit.url, 'wss://room.example.test');
  assert.match(h.remote[0].url, /^https:\/\/example.test\/tenant-A\/api\//);
  assert.equal(JSON.stringify(h.res.body).includes('secreto-servidor'), false);
  assert.equal(h.chime[0].input.ExternalUserId, 'copiloto-session-test');
});

test('fallo de Chime libera sesión BPO ya creada', async () => {
  const h = harness({ virtual: true, failChime: true });
  await h.controller.iniciarCopilotoClinico({ userId: 'm', body: { citaId: 'cita1', meetingId: 'm1' } }, h.res);
  assert.equal(h.res.statusCode, 500);
  assert.deepEqual(h.remote.map(r => r.method), ['POST', 'DELETE']);
  assert.match(h.remote[1].url, /\/sesiones\/bpo1$/);
});

test('no se puede insertar IA en un meeting enviado por cliente ajeno a la cita', async () => {
  const h = harness({ virtual: true });
  await h.controller.iniciarCopilotoClinico({ userId: 'm', body: { citaId: 'cita1', meetingId: 'otra' } }, h.res);
  assert.equal(h.res.statusCode, 409); assert.equal(h.remote.length, 0);
});

test('ruta clínica ausente explica la URL incorrecta y libera el intento local', async () => {
  const h = harness({ bpoResponse: { ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) } });
  await h.controller.iniciarCopilotoClinico({ userId: 'm', body: { citaId: 'cita1' } }, h.res);
  assert.equal(h.res.statusCode, 503);
  assert.match(h.res.body.message, /ruta del copiloto/);
  assert.equal(h.chime.length, 0);
  assert.ok(h.db.some(([kind, , update]) => kind === 'update' && update.$set.activa === false));
});

test('fallo de voz conocido muestra la configuración pendiente sin exponer respuesta arbitraria', async () => {
  for (const detail of ['Configura el token del servidor de voz de BPO', 'PRIVADO secreto-servidor']) {
    const h = harness({ bpoResponse: { ok: false, status: 503, json: async () => ({ detail }) } });
    await h.controller.iniciarCopilotoClinico({ userId: 'm', body: { citaId: 'cita1' } }, h.res);
    assert.equal(h.res.statusCode, 503);
    assert.equal(/PRIVADO|secreto-servidor/.test(JSON.stringify(h.res.body)), false);
    assert.equal(h.res.body.message.includes('VOICE_TOKEN'), detail.startsWith('Configura'));
  }
});

test('BPO apagado o respuesta no JSON produce un error controlado sin filtrar detalles', async () => {
  for (const options of [
    { bpoError: new Error('PRIVADO secreto-servidor') },
    { bpoResponse: { ok: false, status: 502, json: async () => { throw new Error('HTML PRIVADO'); } } }
  ]) {
    const h = harness(options);
    await h.controller.iniciarCopilotoClinico({ userId: 'm', body: { citaId: 'cita1' } }, h.res);
    assert.equal(h.res.statusCode, 503);
    assert.equal(/PRIVADO|secreto-servidor/.test(JSON.stringify(h.res.body)), false);
    assert.equal(h.chime.length, 0);
  }
});

test('túnel de voz desconectado muestra la causa y libera el intento para reintentar', async () => {
  const h = harness({ bpoResponse: { ok: false, status: 503,
    json: async () => ({ detail: 'No se pudo conectar con el servidor de voz de BPO' }) } });
  await h.controller.iniciarCopilotoClinico({ userId: 'm', body: { citaId: 'cita1' } }, h.res);
  assert.equal(h.res.statusCode, 503);
  assert.match(h.res.body.message, /túnel de voz/);
  assert.equal(h.chime.length, 0);
  assert.ok(h.db.some(([kind, , update]) => kind === 'update' && update.$set.activa === false));
});
