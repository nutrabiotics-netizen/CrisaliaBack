const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const mongoose = require('mongoose');
function cargar(file, deps = {}) {
  const mod = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', 'process', code)(id => {
    if (Object.hasOwn(deps, id)) return deps[id];
    throw Error('Dependencia no simulada: ' + id);
  }, mod, mod.exports, { env: {} });
  return mod.exports;
}
const flow = cargar('services/ai/prellenadoHCFlow.ts');
const citaId = '111111111111111111111111';

test('usa respuestas originales completas y conserva parentescos/medicamentos, sin la síntesis ni identificación directa', () => {
  const meds = Array.from({ length: 6 }, (_, i) => ({ nombre: `Medicamento ficticio ${i + 1}`, concentracion: '500 mg' }));
  const respuestas = flow.respuestasParaPrellenado({ s01_medicamentos_actuales: meds,
    s01_enfermedades_familia: [{ familiar: 'Mamá', codigoRDA: '01', enfermedades: [{ codigo: 'E109', descripcion: 'Diabetes tipo 1' }] }],
    s03_motivo: 'Molestia declarada', s01_peso_actual: 0, s01_nombre: 'NOMBRE EXCLUIDO', s01_email: 'PRIVADO',
    historialChat: 'CONVERSACION EXCLUIDA', s37_sintesis: 'SINTESIS EXCLUIDA', analisisIA: 'ANALISIS EXCLUIDO', historiaClinica: { motivo: 'ANTERIOR' } });
  assert.deepEqual(respuestas.s01_medicamentos_actuales, meds);
  assert.equal(respuestas.s01_enfermedades_familia[0].familiar, 'Mamá');
  assert.equal(respuestas.s01_peso_actual, 0);
  assert.ok(!JSON.stringify(respuestas).includes('EXCLUID'));
  assert.equal(respuestas.historiaClinica, undefined);
  assert.equal(respuestas.s01_email, undefined);
  const preguntas = flow.preguntasParaPrellenado({ s15_item: 2 }, [
    { id: 'tabla', text: 'Frecuencia', type: 'symptom_table', scale_type: 'frequency', items: [{ id: 's15_item', label: 'Síntoma' }, { id: 's15_otro', label: 'Otro' }] },
    { id: 'tabla', text: 'Ronda siguiente', items: [{ id: 's15_otro', label: 'Otro' }] },
  ]);
  assert.deepEqual(preguntas[0].items, [{ id: 's15_item', label: 'Síntoma' }]);
});

test('valida el JSON de Haiku y no permite validar secciones, prescribir o cambiar la cita', () => {
  const campos = flow.interpretarPrellenadoHC(JSON.stringify({ campos: { motivoPrincipal: 'Motivo breve', eaTiempoEvolucion: 'Tres días', appAlergicos: 'No reportado',
    signosVitales: { peso: 70, talla: '170', extra: 'No permitido' }, recomendaciones: 'No permitido', citaId: 'otra',
    prellenadoHCIAAplicado: true, antecedentes: [null, { tipo: 'Familiar', descripcion: 'Mamá: dato declarado' }] } }));
  assert.deepEqual(campos, { motivoPrincipal: 'Motivo breve', motivoConsulta: 'Motivo breve', eaTiempoEvolucion: 'Tres días', signosVitales: { peso: '70', talla: '170' }, antecedentes: [{ tipo: 'Familiar', descripcion: 'Mamá: dato declarado' }] });
  assert.throws(() => flow.interpretarPrellenadoHC('{"campos":[] }'));
  assert.throws(() => flow.interpretarPrellenadoHC('{"campos":{"noExiste":"dato"}}'));
  assert.throws(() => flow.interpretarPrellenadoHC('{"campos":'));
});

test('recupera todas las secciones agrupadas y da prioridad a los campos planos', () => {
  const campos = flow.interpretarPrellenadoHC(JSON.stringify({ campos: {
    motivo: { motivoPrincipal: 'Motivo anidado' }, motivoPrincipal: 'Motivo plano',
    enfermedadActual: { eaSintomas: 'Síntoma referido', eaTiempoEvolucion: 'Dos semanas' },
    sistemas: { rsDigestivo: 'Dato digestivo' }, antecedentes: [{ tipo: 'Familiar', descripcion: 'Dato familiar' }],
  } }));
  assert.equal(campos.motivoPrincipal, 'Motivo plano');
  assert.equal(campos.eaSintomas, 'Síntoma referido');
  assert.equal(campos.eaTiempoEvolucion, 'Dos semanas');
  assert.equal(campos.rsDigestivo, 'Dato digestivo');
  assert.equal(campos.antecedentes[0].descripcion, 'Dato familiar');
  assert.equal(flow.interpretarPrellenadoHC(JSON.stringify({ campos: { antecedentes: { afhEnfermedades: 'Mamá: antecedente' } } })).afhEnfermedades, 'Mamá: antecedente');
});

const respuestasCompletas = { s03_sintomas_tabla: [{ sintoma: 'Síntoma de prueba', tiempo: 'Dos semanas' }], s01_peso_actual: 70, s01_talla: 170 };
const camposCompletos = { motivoPrincipal: 'Motivo breve', eaSintomas: 'Síntoma de prueba', signosVitales: { peso: '70', talla: '170' } };
test('no acepta solo antecedentes cuando hay motivo, síntomas y medidas declarados', () => {
  assert.deepEqual(flow.camposFaltantesPrellenadoHC({ antecedentes: [{ tipo: 'Personal', descripcion: 'Dato' }] }, respuestasCompletas),
    ['motivoPrincipal', 'eaSintomas', 'signosVitales.peso', 'signosVitales.talla']);
  assert.deepEqual(flow.camposFaltantesPrellenadoHC(camposCompletos, respuestasCompletas), []);
  assert.deepEqual(flow.requisitosPrellenadoHC({ s03_sintomas_tabla: [null, {}], s01_peso_actual: '', s01_talla: null }), []);
  const schema = flow.esquemaPrellenadoHC(respuestasCompletas).properties.campos;
  assert.deepEqual(schema.required, ['motivoPrincipal', 'eaSintomas', 'signosVitales']);
  assert.deepEqual(schema.properties.signosVitales.required, ['peso', 'talla']);
  assert.equal(schema.properties.motivo, undefined);
  assert.equal(schema.additionalProperties, false);
});

function harness({ respuestas = { s03_motivo: 'Síntoma de prueba' }, estadoCita = 'en_consulta', cache, generar } = {}) {
  let actual = cache, invocaciones = 0, entrada, seleccion, queryPaciente;
  const copia = () => actual ? structuredClone(actual) : undefined;
  const query = fn => ({ select() { return this; }, sort() { return this; }, lean: async () => fn() });
  const Cita = {
    findOne: filtro => query(() => filtro.medicoId === 'medico' ? { _id: citaId, pacienteId: 'paciente-cita', estado: estadoCita, prellenadoHCIA: copia() } : null),
    findOneAndUpdate: (filtro, update) => query(() => {
      if (filtro.medicoId !== 'medico') return null;
      if (typeof filtro['prellenadoHCIA.estado'] === 'object') {
        assert.deepEqual(filtro['prellenadoHCIA.estado'], { $exists: false });
        if (actual) return null;
      } else if (!actual || filtro['prellenadoHCIA.estado'] !== actual.estado ||
        +new Date(filtro['prellenadoHCIA.iniciadoEn']) !== +new Date(actual.iniciadoEn)) return null;
      actual = structuredClone(update.$set.prellenadoHCIA); return { _id: citaId };
    }),
    updateOne: async (filtro, update) => { assert.equal(filtro.medicoId, 'medico'); for (const [k, v] of Object.entries(update.$set)) actual[k.split('.')[1]] = v; return { modifiedCount: 1 }; },
  };
  const Interrogatorio = { findOne: filtro => {
    queryPaciente = filtro;
    const q = query(() => ({ _id: 'interrogatorio', respuestas, historiaClinica: { motivo: 'NO USAR' }, analisisIA: 'NO USAR', fase1: { preguntas: [] } }));
    q.select = campos => { seleccion = campos; return q; }; return q;
  } };
  const { prellenadoHCConsulta } = cargar('controllers/medico/consulta/prellenadoHCController.ts', {
    mongoose, '../../../models/Cita': Cita, '../../../models/Interrogatorio': Interrogatorio,
    '../../../services/ai/anamnesisOrchestratorService': { cargarSecciones: () => ({ s03: { questions: [{ id: 's03_motivo', text: '¿Por qué consultas?', type: 'text' }] } }) },
    '../../../services/paciente/preguntasRDAFlow': { contextoClinicoRDA: () => ({}) },
    '../../../services/ai/prellenadoHCFlow': flow,
    '../../../services/ai/prellenadoHCService': { MODELO_PRELLENADO_HC: 'haiku-test', generarPrellenadoHC: async datos => {
      invocaciones++; entrada = datos; return generar ? generar(datos) : { motivoPrincipal: 'Síntoma documentado' };
    } },
  });
  return {
    get invocaciones() { return invocaciones; }, get entrada() { return entrada; }, get seleccion() { return seleccion; }, get queryPaciente() { return queryPaciente; },
    llamar: async (method = 'POST', userId = 'medico', id = citaId, body = {}) => {
      const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
      await prellenadoHCConsulta({ method, userId, params: { citaId: id }, body: { pacienteId: 'PACIENTE_INYECTADO', ...body } }, res);
      return { code: res.code, ...res.body };
    },
  };
}

test('dos pestañas generan una sola vez y las recargas reutilizan el resultado guardado', async () => {
  let resolver; const respuesta = new Promise(resolve => { resolver = resolve; });
  const h = harness({ generar: () => respuesta });
  const primera = h.llamar();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.llamar()).data.estado, 'procesando');
  assert.equal(h.invocaciones, 1);
  resolver({ motivoPrincipal: 'Primer borrador IA' });
  assert.equal((await primera).data.campos.motivoPrincipal, 'Primer borrador IA');
  assert.equal((await h.llamar('GET')).data.estado, 'completado');
  assert.equal((await h.llamar()).data.campos.motivoPrincipal, 'Primer borrador IA');
  assert.equal(h.invocaciones, 1);
  assert.deepEqual(h.queryPaciente, { pacienteId: 'paciente-cita' });
  assert.equal(h.entrada.respuestas.s03_motivo, 'Síntoma de prueba');
  assert.ok(!JSON.stringify(h.entrada).includes('NO USAR'));
  assert.ok(!h.seleccion.includes('historiaClinica'));
});

test('autoriza por médico y cita antes de leer/generar incluso con un resultado ya guardado', async () => {
  const h = harness({ cache: { estado: 'completado', campos: { motivoPrincipal: 'Privado' } } });
  assert.equal((await h.llamar('POST', 'otro-medico')).code, 404);
  assert.equal((await h.llamar('GET', '')).code, 401);
  assert.equal((await h.llamar('POST', 'medico', 'invalido')).code, 400);
  assert.equal(h.invocaciones, 0);
  assert.equal(h.queryPaciente, undefined);
});

test('sin respuestas o con cita finalizada no llama al modelo', async () => {
  const vacio = harness({ respuestas: {} });
  assert.equal((await vacio.llamar()).data.estado, 'sin_datos');
  assert.equal((await vacio.llamar()).data.estado, 'sin_datos');
  assert.equal(vacio.invocaciones, 0);
  const cerrada = harness({ estadoCita: 'completada' });
  assert.equal((await cerrada.llamar()).code, 409);
  assert.equal(cerrada.invocaciones, 0);
});

test('fallos o procesos interrumpidos no disparan otra generación automáticamente', async () => {
  const fallo = harness({ generar: async () => { throw Error('Error privado de AWS'); } });
  assert.equal((await fallo.llamar()).data.estado, 'fallido');
  assert.equal((await fallo.llamar()).data.estado, 'fallido');
  assert.equal(fallo.invocaciones, 1);
  const vencido = harness({ cache: { estado: 'procesando', iniciadoEn: new Date(Date.now() - 180000) } });
  assert.equal((await vencido.llamar()).data.estado, 'fallido');
  assert.equal(vencido.invocaciones, 0);
});

test('detecta el resultado antiguo incompleto, lo recupera solo al pedirlo y no repite al recargar', async () => {
  const camposAnteriores = { antecedentes: [{ tipo: 'Familiar', descripcion: 'Dato de prueba' }] };
  const revision = '2026-11-29T01:00:00.000Z';
  let resolver;
  const h = harness({ respuestas: respuestasCompletas, cache: { estado: 'completado', campos: camposAnteriores,
    iniciadoEn: new Date(revision), interrogatorioId: 'original' }, generar: () => new Promise(r => { resolver = r; }) });
  assert.equal((await h.llamar()).data.estado, 'incompleto');
  assert.deepEqual(h.queryPaciente, { _id: 'original', pacienteId: 'paciente-cita' });
  assert.equal((await h.llamar('GET')).data.estado, 'incompleto');
  assert.equal(h.invocaciones, 0);
  const body = { reintentar: true, revision };
  const primero = h.llamar('POST', 'medico', citaId, body);
  await new Promise(r => setImmediate(r));
  assert.equal((await h.llamar('POST', 'medico', citaId, body)).data.estado, 'procesando');
  resolver(camposCompletos);
  const resultado = (await primero).data;
  assert.equal(resultado.estado, 'completado');
  assert.notEqual(resultado.revision, revision);
  assert.deepEqual(resultado.camposAnteriores, camposAnteriores);
  assert.deepEqual((await h.llamar()).data, resultado);
  assert.equal(h.invocaciones, 1);
});

test('un resultado parcial nuevo no se marca completado; una revisión obsoleta no lo vuelve a generar', async () => {
  const h = harness({ respuestas: respuestasCompletas, generar: async () => ({ antecedentes: [{ tipo: 'Personal', descripcion: 'Dato' }] }) });
  const primero = (await h.llamar()).data;
  assert.equal(primero.estado, 'incompleto');
  assert.equal(primero.campos, undefined);
  assert.equal((await h.llamar()).data.estado, 'incompleto');
  assert.equal(h.invocaciones, 1);
  await h.llamar('POST', 'medico', citaId, { reintentar: true, revision: primero.revision });
  assert.equal(h.invocaciones, 2);
  await h.llamar('POST', 'medico', citaId, { reintentar: true, revision: primero.revision });
  assert.equal(h.invocaciones, 2);
  const cerrada = harness({ estadoCita: 'completada', cache: { estado: 'fallido', iniciadoEn: new Date(primero.revision) } });
  assert.equal((await cerrada.llamar('POST', 'medico', citaId, { reintentar: true, revision: primero.revision })).code, 409);
  assert.equal(cerrada.invocaciones, 0);
});

test('invoca Haiku una sola vez con límite de tiempo y rechaza respuestas truncadas', async () => {
  let config, command, options, count = 0, stop = 'tool_use', input = { campos: { motivoPrincipal: 'Síntoma referido' } };
  const sdk = { ConverseCommand: class { constructor(input) { this.input = input; } }, BedrockRuntimeClient: class {
    constructor(c) { config = c; }
    async send(c, o) { count++; command = c.input; options = o; return { stopReason: stop, output: { message: { content: [{ toolUse: { name: 'registrar_borrador_hc', input } }] } } }; }
  } };
  const servicio = cargar('services/ai/prellenadoHCService.ts', { '@aws-sdk/client-bedrock-runtime': sdk, './prellenadoHCFlow': flow });
  assert.equal((await servicio.generarPrellenadoHC({ respuestas: { s03_motivo: 'Síntoma' } })).motivoPrincipal, 'Síntoma referido');
  assert.equal(command.modelId, 'us.anthropic.claude-haiku-4-5-20251001-v1:0');
  assert.equal(config.maxAttempts, 1);
  assert.equal(command.toolConfig.toolChoice.tool.name, 'registrar_borrador_hc');
  assert.ok(options.abortSignal);
  assert.equal(count, 1);
  stop = 'max_tokens';
  await assert.rejects(servicio.generarPrellenadoHC({ respuestas: {} }), /PRELLENADO_INCOMPLETO/);
  await assert.rejects(servicio.generarPrellenadoHC({ respuesta: 'a'.repeat(250001) }), /DEMASIADO_EXTENSO/);
  assert.equal(count, 2);
  stop = 'tool_use'; input = { campos: { antecedentes: [{ tipo: 'Personal', descripcion: 'Dato' }] } };
  await assert.rejects(servicio.generarPrellenadoHC({ respuestas: respuestasCompletas }), /PRELLENADO_INCOMPLETO/);
  input = { campos: camposCompletos };
  assert.equal((await servicio.generarPrellenadoHC({ respuestas: respuestasCompletas })).eaSintomas, 'Síntoma de prueba');
});
