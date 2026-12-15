// Transporte simulado. Verifica correlación y privacidad sin AWS ni datos de pacientes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
const privateText = 'CONTENIDO_CLINICO_Y_RAZONAMIENTO_NO_REGISTRAR';
const resultado = { preconsulta: { resumen: privateText, hallazgos: [], preguntasMedico: [], estudiosSugeridos: [], alertas: [] },
  pronostico: { resumen: privateText, ejes: [{ nombre: 'Eje sintético', puntaje: null, clasificacion: 'Información insuficiente',
    factores: [], acciones: [], evolucionEsperada: 'No estimable' }], limitaciones: [] } };
const entrada = { fase: 'fase2', version: 1, generacion: 0, conexionOrigen: 2, respuestas: { s03_sintoma_principal: privateText } };
function load(file, deps, logger, env) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', 'console', 'process', code)(id => {
    if (Object.hasOwn(deps, id)) return deps[id];
    throw new Error('Import inesperado: ' + id);
  }, mod, mod.exports, logger, { env });
  return mod.exports;
}
function harness({ traces = [], streamError, transportError, env = {}, raw = JSON.stringify(resultado), logFailure = false, streamExists = false } = {}) {
  const logs = [], calls = [], cloudCalls = [];
  const logger = Object.fromEntries(['log', 'info', 'warn', 'error'].map(level => [level, (...args) => logs.push({ level, args })]));
  const command = type => class { constructor(input) { this.input = input; this.type = type; } };
  const observability = load('src/services/ai/hormonalObservability.ts', {
    '@aws-sdk/client-cloudwatch-logs': {
      CreateLogStreamCommand: command('create'), PutLogEventsCommand: command('put'),
      CloudWatchLogsClient: class { destroy() {} async send(c) {
        cloudCalls.push(c);
        if (logFailure) throw Object.assign(new Error(privateText), { name: 'AccessDeniedException' });
        if (streamExists && c.type === 'create') throw Object.assign(new Error(privateText), { name: 'ResourceAlreadyExistsException' });
        return {};
      } },
    },
  }, logger, env);
  const flow = load('src/services/ai/hormonalFlow.ts', { crypto }, logger, env);
  const policy = load('src/services/paciente/conexionOrigen.ts', {}, logger, env);
  const service = load('src/services/ai/hormonalAgentService.ts', {
    crypto, './hormonalFlow': flow, '../paciente/conexionOrigen': policy, './hormonalObservability': observability,
    '@aws-sdk/client-bedrock-agent-runtime': {
      InvokeAgentCommand: command('invoke'), BedrockAgentRuntimeClient: class { destroy() {} async send(c) {
        calls.push(c.input);
        if (transportError) throw transportError;
        return { $metadata: { requestId: `request-${calls.length}` }, completion: (async function* () {
          for (const trace of traces) yield { trace };
          if (streamError) throw streamError;
          yield { chunk: { bytes: Buffer.from(raw) } };
        })() };
      } },
    },
  }, logger, env);
  return { service, observability, logs, calls, cloudCalls, eventos: () => cloudCalls.filter(c => c.type === 'put').flatMap(c => c.input.logEvents.map(e => JSON.parse(e.message))) };
}
const traza = orchestrationTrace => ({ agentId: 'agente-real', agentAliasId: 'alias-real', agentVersion: '5', trace: { orchestrationTrace } });

test('registra llamadas, herramientas y métricas sin contenido clínico ni razonamiento', async () => {
  const h = harness({ traces: [
    traza({ modelInvocationInput: { traceId: 'modelo', foundationModel: 'modelo-sintetico', text: privateText } }),
    traza({ rationale: { traceId: 'razonamiento', text: privateText } }),
    traza({ invocationInput: { traceId: 'herramienta', invocationType: 'ACTION_GROUP', actionGroupInvocationInput: {
      actionGroupName: 'VademecumClinico', parameters: [{ value: privateText }], requestBody: privateText } } }),
    traza({ observation: { traceId: 'herramienta', type: 'ACTION_GROUP', actionGroupInvocationOutput: { text: privateText,
      metadata: { totalTimeMs: 120, clientRequestId: 'lambda-prueba' } } } }),
    traza({ invocationInput: { traceId: 'kb', invocationType: 'KNOWLEDGE_BASE', knowledgeBaseLookupInput: { knowledgeBaseId: 'kb-prueba', text: privateText } } }),
    traza({ observation: { traceId: 'kb', type: 'KNOWLEDGE_BASE', knowledgeBaseLookupOutput: { retrievedReferences: [
      { content: { text: privateText }, metadata: { paciente: privateText } } ], metadata: { totalTimeMs: 80 } } } }),
    traza({ modelInvocationOutput: { traceId: 'modelo', rawResponse: { content: privateText }, reasoningContent: { reasoningText: { text: privateText } },
      metadata: { totalTimeMs: 2500, usage: { inputTokens: 100, outputTokens: 80 } } } }),
    { trace: { failureTrace: { traceId: 'fallo', failureCode: 424, failureReason: privateText } } },
    { trace: { preProcessingTrace: { modelInvocationOutput: { traceId: 'pre', parsedResponse: { rationale: privateText }, metadata: { totalTimeMs: 2 } } } } },
    { trace: { $unknown: ['future', privateText] } },
  ] });
  assert.deepEqual(await h.service.generarAnalisisHormonal(entrada, 'interrogatorio-prueba'), resultado);
  assert.equal(h.calls[0].enableTrace, true);
  assert(h.calls[0].inputText.includes(privateText));
  const eventos = h.eventos();
  assert.equal(eventos[0].evento, 'inicio'); assert.equal(eventos.at(-1).evento, 'completado');
  assert.equal(eventos.at(-1).traceEvents, 8);
  assert.equal(new Set(eventos.map(e => e.invocationId)).size, 1);
  assert(eventos.every(e => e.sessionId === h.calls[0].sessionId && e.productosPermitidos === true));
  assert(eventos.slice(1).every(e => e.requestId === 'request-1'));
  assert(eventos.some(e => e.actionGroupName === 'VademecumClinico'));
  assert(eventos.some(e => e.knowledgeBaseId === 'kb-prueba'));
  assert(eventos.some(e => e.inputTokens === 100 && e.outputTokens === 80));
  assert(eventos.some(e => e.retrievedReferences === 1));
  assert(eventos.some(e => e.failureCode === 424));
  assert.equal(JSON.stringify({ logs: h.logs, cloud: h.cloudCalls }).includes(privateText), false);
  assert.equal(h.cloudCalls[1].input.logGroupName, '/crisalia/bedrock/hormonal');
});

test('puede desactivar trazas sin alterar la evaluación ni publicar logs', async () => {
  const h = harness({ env: { HORMONAL_AGENT_TRACE: 'false' }, traces: [traza({ modelInvocationInput: { text: privateText } })] });
  assert.deepEqual(await h.service.generarAnalisisHormonal(entrada, 'prueba'), resultado);
  assert.equal(h.calls[0].enableTrace, false); assert.equal(h.cloudCalls.length, 0); assert.equal(h.logs.length, 0);
});

test('errores de transporte, stream o formato quedan registrados sin exponer el mensaje', async () => {
  for (const options of [{ transportError: new Error(privateText) }, { streamError: new Error(privateText) }, { raw: 'JSON inválido' }]) {
    const h = harness(options);
    await assert.rejects(h.service.generarAnalisisHormonal(entrada, 'prueba'));
    assert.equal(h.eventos().at(-1).evento, 'error');
    assert.equal(h.eventos().some(e => e.evento === 'completado'), false);
    assert.equal(JSON.stringify({ logs: h.logs, cloud: h.cloudCalls }).includes(privateText), false);
  }
});

test('un fallo de CloudWatch no pierde un resultado clínico válido', async () => {
  const h = harness({ logFailure: true });
  assert.deepEqual(await h.service.generarAnalisisHormonal(entrada, 'prueba'), resultado);
  assert(h.logs.some(e => e.level === 'warn' && e.args[1]?.errorType === 'AccessDeniedException'));
  assert.equal(JSON.stringify(h.logs).includes(privateText), false);
});

test('cada llamada tiene stream independiente y admite un stream ya creado', async () => {
  const h = harness({ streamExists: true, env: { HORMONAL_AGENT_LOG_GROUP: '/prueba/hormonal' } });
  await Promise.all([h.service.generarAnalisisHormonal(entrada, 'prueba'), h.service.generarAnalisisHormonal(entrada, 'prueba')]);
  const writes = h.cloudCalls.filter(c => c.type === 'put');
  assert.equal(writes.length, 2); assert.notEqual(writes[0].input.logStreamName, writes[1].input.logStreamName);
  for (const w of writes) {
    assert.equal(w.input.logGroupName, '/prueba/hormonal');
    assert.equal(new Set(w.input.logEvents.map(e => JSON.parse(e.message).invocationId)).size, 1);
    assert.deepEqual(w.input.logEvents.map(e => e.timestamp), [...w.input.logEvents.map(e => e.timestamp)].sort((a,b)=>a-b));
  }
});

test('limita trazas voluminosas conservando el cierre y el número omitido', async () => {
  const h = harness({ traces: Array.from({ length: 505 }, (_, i) => traza({ modelInvocationInput: { traceId: `t-${i}`, foundationModel: 'modelo' } })) });
  await h.service.generarAnalisisHormonal(entrada, 'prueba');
  assert.equal(h.eventos().filter(e => e.evento === 'traza').length, 500);
  assert.equal(h.eventos().at(-1).traceEvents, 505); assert.equal(h.eventos().at(-1).omittedTraceEvents, 5);
});
