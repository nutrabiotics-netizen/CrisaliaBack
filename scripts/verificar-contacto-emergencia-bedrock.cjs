// Prueba explícita en el proveedor, solo con nombres y teléfonos ficticios.
// node scripts/verificar-contacto-emergencia-bedrock.cjs --bedrock
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
if (!process.argv.includes('--bedrock')) throw Error('Esta prueba llama al proveedor. Usa --bedrock para ejecutarla.');
require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
let lastSyntheticResponse;
const sdk = require('@aws-sdk/client-bedrock-runtime');
class SyntheticClient extends sdk.BedrockRuntimeClient {
  async send(...args) {
    const response = await super.send(...args);
    lastSyntheticResponse = response.output?.message?.content?.find(c => c.toolUse)?.toolUse?.input
      ?? response.output?.message?.content?.find(c => c.text)?.text;
    return response;
  }
}
function load(file, deps = {}) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true
  } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', output)(id => {
    if (Object.hasOwn(deps, id)) return deps[id];
    if (id === '@aws-sdk/client-bedrock-runtime') return { ...sdk, BedrockRuntimeClient: SyntheticClient };
    throw Error('Unexpected import: ' + id);
  }, mod, mod.exports);
  return mod.exports;
}
const flow = load('src/services/ai/fase1Flow.ts');
const interpreter = load('src/services/ai/fase1Interpreter.ts', {
  './fase1Flow': flow, './fase1Catalogo': { SECCION_11_DISFUNCIONES: [] },
  '../../utils/errors': { AppError: class extends Error { constructor(message, status) { super(message); this.statusCode = status; } } }
});
const pregunta = { id: 's01_contacto_emergencia', type: 'text', text: 'Contacto de emergencia' };
const prompt = { rol: 'ia', texto: '¿A quién podemos contactar en una emergencia? Indica su nombre y teléfono.' };
const spoken = 'Sí, su número de celular es tres once doscientos cincuenta cero cero cuarenta y ocho';
async function turn(mensaje, historial) {
  return interpreter.interpretarTurnoFase1({ mensaje, historial, pregunta, preguntas: [pregunta], respuestas: {}, editando: false });
}
(async () => {
  const initial = await turn(spoken, [prompt]);
  assert.equal(initial.datoContactoFaltante, 'nombre');
  assert(!initial.respuestas.some(r => r.id === pregunta.id));
  const followUp = flow.aclararPregunta(pregunta, spoken, [prompt], initial.datoContactoFaltante);
  assert(followUp.includes('Cómo se llama'));
  console.log('PASS: teléfono en grupos pide únicamente el nombre');
  const history = [prompt, { rol: 'usuario', texto: spoken }, { rol: 'ia', texto: followUp }];
  const completed = await turn('Se llama Persona Sintética', history);
  const value = completed.respuestas.find(r => r.id === pregunta.id)?.valor;
  assert(flow.normalizarRespuesta(pregunta, value).valido);
  assert.equal(value.replace(/\D/g, ''), '3112500048');
  assert(/Persona Sintética/i.test(value));
  console.log('PASS: conserva teléfono previo, reúne nombre y número y permite avanzar');
  const mixed = await turn('Su número es 311 doscientos cincuenta 00 cuarenta y ocho', [prompt]);
  assert.equal(mixed.datoContactoFaltante, 'nombre');
  console.log('PASS: acepta mezcla de cifras y palabras sin volver a pedir el teléfono');
  const uncertain = await turn('tres once dosciencuenta', [prompt]);
  assert.equal(uncertain.datoContactoFaltante, 'telefono_ambiguo');
  assert(!uncertain.respuestas.some(r => r.id === pregunta.id));
  console.log('PASS: pide aclaración ante un fragmento ambiguo sin guardar un número inventado');
})().catch(error => {
  console.error(error instanceof assert.AssertionError ? error.message : error.name);
  console.error(JSON.stringify({ respuestaSintetica: lastSyntheticResponse }));
  process.exitCode = 1;
});
