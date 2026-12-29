const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { harness, accepted } = require('./test-fase1.cjs');
const root = path.resolve(__dirname, '..');
function load(file, deps = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  new Function('require', 'module', 'exports', 'console', 'process', code)(id => {
    if (Object.hasOwn(deps, id)) return deps[id];
    throw Error('Import inesperado: ' + id);
  }, module, module.exports, { log() {}, info() {}, warn() {}, error() {} }, { env: {} });
  return module.exports;
}
const policy = load('src/services/paciente/conexionOrigen.ts');

test('guarda la conexión al iniciar por texto o voz y no la cambia al retomar', async () => {
  for (const conexion of [1, 2, 3]) {
    for (const accion of [undefined, 'iniciar']) {
      const h = harness({ interpret: accepted });
      const result = await h.send('Comenzar entrevista', { conexionOrigen: String(conexion), ...(accion ? { accion } : {}) });
      assert.equal(result.statusCode, 200);
      assert.equal(h.doc.conexionOrigen, conexion);
      await h.send('Retomar entrevista', { accion: 'reanudar', conexionOrigen: conexion === 1 ? 3 : 1 });
      assert.equal(h.doc.conexionOrigen, conexion, 'otra URL no debe cambiar el origen guardado');
    }
  }
});

test('rechaza conexiones inválidas antes de crear una entrevista', async () => {
  for (const value of [0, 4, true, {}, '2,3', '02', 'otro']) {
    const h = harness();
    const result = await h.send('Consulta sintética', { conexionOrigen: value });
    assert.equal(result.statusCode, 400);
    assert.equal(h.doc, undefined);
    assert.equal(h.aiCalls, 0);
  }
});

test('el origen ausente queda sin recomendaciones; no se deduce de un médico', async () => {
  const h = harness({ interpret: accepted });
  await h.send('Consulta sintética', { medico: 'medico-sintetico' });
  assert.equal(h.doc.conexionOrigen, undefined);
  for (const value of [undefined, null, 0, 1, '1', true, { conexion: 3 }]) assert.equal(policy.permiteProductosPronostico(value), false);
  for (const value of [2, '2', 3, '3']) assert.equal(policy.permiteProductosPronostico(value), true);
});

function agentHarness() {
  const calls = [];
  const json = { tipo: 'perfil_disfunciones', ejes: ['Eje sintético'], series: [
    { nombre: 'Paciente', puntajes: [4] }, { nombre: 'Producto sintético', puntajes: [2] },
  ] };
  const sdk = {
    InvokeAgentCommand: class { constructor(input) { this.input = input; } },
    BedrockAgentRuntimeClient: class { async send(command) {
      calls.push(command.input);
      return { completion: (async function* () { yield { chunk: { bytes: Buffer.from('Análisis sintético\n===PERFIL_RADAR_JSON===\n' + JSON.stringify(json) + '\n===FIN_PERFIL_RADAR_JSON===') } }; })() };
    } },
  };
  const service = load('src/services/ai/crisaliaAgentService.ts', {
    '@aws-sdk/client-bedrock-agent-runtime': sdk, crypto: require('node:crypto'),
    '../paciente/conexionOrigen': policy,
    './recomendacionStream': load('src/services/ai/recomendacionStream.ts'),
  });
  return { service, calls };
}

test('el pronóstico transmite la política por conexión y retira series no permitidas', async () => {
  const { service, calls } = agentHarness();
  for (const conexionOrigen of [undefined, 1, 2, 3]) {
    const result = await service.generarPerfilRadar({ respuestasS01: { medicamentos: 'Producto ya tomado' },
      respuestasS03: { motivo: 'Dato sintético' }, interrogatorioId: 'prueba', conexionOrigen });
    const allowed = conexionOrigen === 2 || conexionOrigen === 3;
    assert.match(calls.at(-1).inputText, /^\[PRONOSTICO_PRECONSULTA_V1\]/);
    assert(calls.at(-1).inputText.includes('PERMITIR_RECOMENDACIONES_PRODUCTOS: ' + allowed));
    assert.equal(result.perfilRadar.series.length, allowed ? 2 : 1);
    assert.equal(result.perfilRadar.series[0].nombre, 'Paciente');
    assert.match(result.textoAnalisis, /Análisis sintético/);
  }
  assert.equal(new Set(calls.map(c => c.sessionId)).size, calls.length, 'cada radar usa una sesión aislada');
});

test('las demás consultas del médico conservan su prompt sin esta restricción', async () => {
  const { service, calls } = agentHarness();
  await service.invokeCrisaliaAgent('Consulta del médico sobre productos');
  assert.equal(calls[0].inputText, 'Consulta del médico sobre productos');
});

test('el endpoint usa el origen guardado, nunca el permiso que envía el cliente', async () => {
  for (const conexionOrigen of [undefined, 1, 2, 3]) {
    const calls = [], writes = [];
    const doc = { _id: 'entrevista-sintetica', conexionOrigen, respuestas: { s03_sintoma_principal: 'Dato sintético' } };
    const controller = load('src/controllers/paciente/interrogatorio/interrogatorioController.ts', {
      '../../../services/paraclinicos/laboratoriosInformes': { conLaboratorios: async (id, r) => {
        assert.equal(id, 'paciente-sintetico');
        return { ...r, laboratoriosBD: { informes: ['sintético'] } };
      } },
      '../../../models/Paraclinico': {},
      '../../../services/paciente/interrogatorio/interrogatorioService': {},
      '../../../utils/auditoriaHelper': {},
      '../../../models/Interrogatorio': { findOne: async () => doc, findOneAndUpdate: async (...args) => writes.push(args) },
      '../../../services/ai/AIService': {}, '../../../services/ai/fase1Flow': {},
      '../../../services/ai/anamnesisOrchestratorService': {},
      '../../../services/paciente/registroRDAInicialService': {}, '../fase2Controller': {},
      '../../../services/paciente/reinicioFase2Flow': { filtroGeneracionFase2: () => ({}) },
      '../../../services/paciente/conexionOrigen': policy,
      '../../../services/ai/crisaliaAgentService': { generarPerfilRadar: async p => {
        calls.push(p); return { textoAnalisis: 'Sintético', perfilRadar: { series: [{ nombre: 'Paciente', puntajes: [1] }] } };
      } },
    });
    await controller.generarPerfilRadarInterrogatorio({ userId: 'paciente-sintetico', params: { interrogatorioId: doc._id },
      body: { conexionOrigen: conexionOrigen === 1 ? 3 : 1, permitirProductos: true } }, { json() {} });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].conexionOrigen, conexionOrigen);
    assert.equal(calls[0].respuestasCompletas.laboratoriosBD.informes[0], 'sintético');
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0][1].$set.perfilRadar.politicaProductos,
      { version: 1, conexionOrigen: conexionOrigen ?? null, permitidos: conexionOrigen === 2 || conexionOrigen === 3 });
  }
});
