// Exercises the actual service with a simulated Bedrock transport; no patient data or network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
function harness(answer, events = []) {
  const calls = [], mod = { exports: {} };
  const compiled = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/services/ai/crisaliaAgentService.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true,
  });
  assert.equal(compiled.diagnostics.length, 0);
  const sdk = {
    InvokeAgentCommand: class { constructor(input) { this.input = input; } },
    BedrockAgentRuntimeClient: class { async send(command) {
      calls.push(command.input);
      return { completion: (async function* () { yield* events; yield { chunk: { bytes: Buffer.from(answer) } }; })() };
    } },
  };
  new Function('require', 'module', 'exports', 'console', 'process', compiled.outputText)(id => {
    if (id === 'crypto') return require('node:crypto');
    if (id === '../paciente/conexionOrigen') return {};
    if (id === './recomendacionStream') {
      const m = { exports: {} };
      const output = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/services/ai/recomendacionStream.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
      new Function('module', 'exports', output.outputText)(m, m.exports);
      return m.exports;
    }
    assert.equal(id, '@aws-sdk/client-bedrock-agent-runtime'); return sdk;
  }, mod, mod.exports, { log() {}, warn() {}, error() {} }, { env: {} });
  return { service: mod.exports, calls };
}

test('solicita una evaluación agrupada con contexto completo y conserva las condiciones devueltas', async () => {
  const expected = { medicamentos: [], suplementos: [{ nombre: 'CATALOGO PRUEBA', concentracion: '', unidadMedida: '',
    dosis: '', frecuencia: '', componentes: 'Dato sintético', indicacion: 'Pendiente verificar laboratorio; alerta sintética.' }], habitos: [], laboratorios: [] };
  const { service, calls } = harness(JSON.stringify(expected));
  const input = { pacienteNombre: 'Paciente sintético', edad: 70, sexo: 'M', motivoConsulta: 'Motivo sintético',
    enfermedadActual: 'Evolución sintética', antecedentes: 'Antecedente sintético', medicamentosActuales: 'Tratamiento sintético',
    alergias: 'Alergia sintética', sistemasComprometidos: 'Sistema sintético', transcripcion: 'Transcripción sintética. '.repeat(300) };
  assert.deepEqual(await service.recomendarMedicamentosConsulta(input), expected);
  assert.equal(calls.length, 1);
  const prompt = calls[0].inputText;
  assert.ok(prompt.startsWith('[SUGERENCIAS_CONSULTA_AGRUPADAS_V1]'));
  for (const value of Object.values(input)) assert.ok(prompt.includes(String(value)));
  assert.ok(prompt.includes(service.INSTRUCCIONES_CONCENTRACION_RECOMENDACIONES));
  assert.match(prompt, /UNA solicitud completa a LLamarAgenteTerapeutico/);
  assert.match(prompt, /nombre comercial exacto/);
  assert.match(prompt, /incertidumbre de seguridad indispensable/);
  assert.match(prompt, /Consulta AgenteAcademico una vez/);
  assert.match(prompt, /por relevancia clínica, sin jerarquía entre fuentes/);
  assert.match(prompt, /referencias \[F#\] de FUENTES CONSULTADAS/);
  assert.doesNotMatch(prompt, /B principal|A complementario|B prevalente|procedencia [AB]\/[AB]/i);
  assert.match(prompt, /Excluye los productos marcados como no recomendados o contraindicados/);
  assert.match(prompt, /No limites la cobertura clínica por cantidad de elementos/);
  assert.equal(calls[0].enableTrace, true);
  assert.deepEqual(calls[0].sessionState, { sessionAttributes: { crisalia_therapeutic_mode: 'seleccion_y_fichas_v1' } });
});

test('las solicitudes de resumen mantienen su comportamiento y no activan el modo agrupado', async () => {
  const { service, calls } = harness('Resumen sintético.');
  assert.equal(await service.generarResumenCita({ motivoConsulta: 'Motivo sintético' }), 'Resumen sintético.');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].inputText.includes('[SUGERENCIAS_CONSULTA_AGRUPADAS_V1]'), false);
  assert.equal(calls[0].sessionState, undefined);
});

test('excluye productos rechazados por el terapéutico incluso si el modelo los ofrece con condiciones', async () => {
  const trace = orchestrationTrace => ({ trace: { agentId: 'YY3KJX4H78', trace: { orchestrationTrace } } });
  const start = (id, action) => trace({ invocationInput: { traceId: id, actionGroupInvocationInput: { actionGroupName: action } } });
  const end = (id, text) => trace({ observation: { traceId: id, actionGroupInvocationOutput: { text } } });
  const expected = { medicamentos: [{ nombre: 'Medicamento sintético' }], suplementos: [{ nombre: 'ACEPTADO', indicacion: 'Con precaución sintética.' }], habitos: [], laboratorios: [] };
  const answer = { ...expected, medicamentos: [...expected.medicamentos, { nombre: ' recházado ' }],
    suplementos: [...expected.suplementos, { nombre: 'PENDIENTE', indicacion: 'Solo si se verifica un dato.' }] };
  const { service } = harness(JSON.stringify(answer), [
    start('t1', 'LLamarAgenteTerapeutico'), start('t2', 'AgenteAcademico'),
    end('t2', '⛔ **ACEPTADO**: texto académico que no determina el estado del catálogo.'),
    end('t1', '⛔ **RECHAZADO**: No recomendado.\n📋 **PENDIENTE**: Faltan datos.\n⚠️ **ACEPTADO**: Precaución sintética.'),
    start('t1', 'LLamarAgenteTerapeutico'), end('t1', '✅ **RECHAZADO**: Una mención posterior no levanta la exclusión.'),
  ]);
  assert.deepEqual(await service.recomendarMedicamentosConsulta({ motivoConsulta: 'Caso sintético' }), expected);
});
