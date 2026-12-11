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
  assert.deepEqual(schema.required, ['motivoPrincipal', 'eaSintomas', 'signosVitales', 'diagnosticos']);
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
  const servicio = cargar('services/ai/prellenadoHCService.ts', { '@aws-sdk/client-bedrock-runtime': sdk, './prellenadoHCFlow': flow,
    './diagnosticosPrellenado': { recuperarCandidatosDiagnosticos: async () => [] } });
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

function catalogoDiagnosticos(fallar = false) {
  let consultas = 0;
  const rows = [
    { codigo: 'R10.4', descripcion: 'OTROS DOLORES ABDOMINALES Y LOS NO ESPECIFICADOS', activo: true },
    { codigo: 'I10', descripcion: 'HIPERTENSION ESENCIAL (PRIMARIA)', activo: true, esCabecera: true },
    { codigo: 'R51', descripcion: 'CEFALEA', activo: true, esCabecera: true },
    { codigo: 'E11', descripcion: 'Cabecera, no usar', activo: true, esCabecera: true },
    { codigo: 'E11.9', descripcion: 'DIABETES SIN MENCION DE COMPLICACION', activo: true },
    { codigo: 'R53', descripcion: 'Código desactivado de prueba', activo: false },
  ];
  const Cie10 = { exists(filtro) {
    assert.equal(filtro.activo, true);
    return { maxTimeMS(ms) { assert.equal(ms, 5000); return Promise.resolve(rows.find(r => r.activo && new RegExp(filtro.codigo.$regex).test(r.codigo)) ?? null); } };
  } };
  const buscar = { searchCie10: async (q, limit) => {
    consultas++; assert.equal(limit, 12);
    if (fallar) throw Error('CATALOGO_NO_DISPONIBLE');
    if (q === 'sin coincidencias') return [];
    return rows.filter(r => r.activo);
  } };
  return { ...cargar('services/ai/diagnosticosPrellenado.ts', { '../../models/Cie10': Cie10, '../cie10/cie10Service': buscar }), get consultas() { return consultas; } };
}

test('diagnósticos: busca equivalencias y conserva I10/R51 aunque la BD los marque como cabeceras, excluyendo categorías con hijos', async () => {
  const h = catalogoDiagnosticos();
  const grupos = await h.recuperarCandidatosDiagnosticos([{ concepto: 'Dolor abdominal', busquedas: ['dolor abdominal', 'dolor de abdomen'], fuentes: ['s03_motivo'] }], { s03_motivo: 'Datos sintéticos' });
  assert.deepEqual(grupos[0].candidatos.map(d => d.codigo), ['R10.4', 'I10', 'R51', 'E11.9']);
  const result = h.interpretarSeleccionDiagnosticos({ selecciones: [{ indice: 0, codigo: 'r104', tipo: '02', relacion: 'Principal', requiereRevisionMedica: false }] }, grupos);
  assert.equal(result[0].descripcion, 'OTROS DOLORES ABDOMINALES Y LOS NO ESPECIFICADOS');
  assert.ok(result.every(d => d.tipo === '01 Impresión diagnóstica' && d.relacionado === 'Principal' && d.requiereRevisionMedica === true));
  assert.equal(h.consultas, 2);
  assert.throws(() => h.interpretarSeleccionDiagnosticos({ selecciones: [{ indice: 0, codigo: 'R10.99' }] }, grupos), /INCOMPLETO/);
  assert.throws(() => h.interpretarSeleccionDiagnosticos({ selecciones: [] }, grupos), /INCOMPLETO/);
  assert.deepEqual(h.interpretarSeleccionDiagnosticos({ selecciones: [{ indice: 0, codigo: null }] }, grupos), []);
});

test('diagnósticos: familiares, fuentes inexistentes, vacías o desconocimiento no se convierten en diagnósticos propios', async () => {
  const h = catalogoDiagnosticos();
  const respuestas = { s01_enfermedades_familia: ['Mamá: dato'], s05_dx_metabolicas: { estado: 'no_sabe' }, s05_dx_otras: { estado: 'ninguna' }, s05_dx_cardiovascular: ['Ninguna'], s03_motivo: '' };
  const propuestas = [...Object.keys(respuestas), 'respuesta_inventada'].map(id => ({ concepto: 'Hipertensión', busquedas: ['hipertension'], fuentes: [id] }));
  propuestas.push({ concepto: 'Hipertensión', busquedas: ['hipertension'], fuentes: [] });
  assert.deepEqual(await h.recuperarCandidatosDiagnosticos(propuestas, respuestas), []);
  await assert.rejects(h.recuperarCandidatosDiagnosticos(undefined, {}), /INCOMPLETO/);
  assert.equal(h.consultas, 0);
});

test('diagnósticos: un fallo de catálogo no permite guardar códigos sin contrastar', async () => {
  const h = catalogoDiagnosticos(true);
  await assert.rejects(h.recuperarCandidatosDiagnosticos([{ concepto: 'Dolor abdominal', busquedas: ['dolor abdominal'], fuentes: ['s03_motivo'] }], { s03_motivo: 'Dolor abdominal' }), /CATALOGO_NO_DISPONIBLE/);
});

test('una generación extrae conceptos y luego Haiku selecciona solo entre códigos reales del catálogo', async () => {
  const h = catalogoDiagnosticos(); let invocaciones = 0;
  const sdk = { ConverseCommand: class { constructor(input) { this.input = input; } }, BedrockRuntimeClient: class {
    async send(command) {
      invocaciones++;
      if (invocaciones === 2) {
        assert.equal(command.input.toolConfig.toolChoice.tool.name, 'seleccionar_diagnosticos');
        const datos = JSON.parse(command.input.messages[0].content[0].text);
        assert.ok(datos.propuestas[0].candidatos.some(c => c.codigo === 'R10.4'));
        assert.equal(datos.respuestas.s01_nombre, undefined);
        assert.deepEqual(datos.preguntas, [{ id: 's03_motivo', texto: 'Motivo de consulta' }]);
        return { stopReason: 'tool_use', output: { message: { content: [{ toolUse: { name: 'seleccionar_diagnosticos', input: { selecciones: [{ indice: 0, codigo: 'R10.4', tipo: '01', relacion: 'Principal', evidenciaTipo: null }] } } }] } } };
      }
      assert.ok(command.input.toolConfig.tools[0].toolSpec.inputSchema.json.properties.campos.required.includes('diagnosticos'));
      return { stopReason: 'tool_use', output: { message: { content: [{ toolUse: { name: 'registrar_borrador_hc', input: {
        campos: { motivoPrincipal: 'Dolor abdominal', diagnosticos: [{ concepto: 'Dolor abdominal', busquedas: ['dolor abdominal'], fuentes: ['s03_motivo'], tipo: 'Confirmado' }] }
      } } }] } } };
    }
  } };
  const servicio = cargar('services/ai/prellenadoHCService.ts', { '@aws-sdk/client-bedrock-runtime': sdk, './prellenadoHCFlow': flow, './diagnosticosPrellenado': h });
  const campos = await servicio.generarPrellenadoHC({ respuestas: { s03_motivo: 'Dolor abdominal', s01_nombre: 'Identidad que no debe pasar a la selección' },
    preguntas: [{ id: 's03_motivo', texto: 'Motivo de consulta' }, { id: 's01_nombre', texto: 'Nombre' }] });
  assert.equal(campos.diagnosticos[0].codigo, 'R10.4');
  assert.equal(campos.diagnosticos[0].tipo, '01 Impresión diagnóstica');
  assert.equal(campos.diagnosticos[0].relacionado, 'Principal');
  assert.equal(invocaciones, 2);
  assert.equal(h.consultas, 1);
});

test('un prellenado ya guardado no se vuelve a generar para añadir diagnósticos', async () => {
  const h = harness({ cache: { estado: 'completado', version: 2, campos: { motivoPrincipal: 'Existente' } } });
  assert.equal((await h.llamar()).data.campos.diagnosticos, undefined);
  assert.equal(h.invocaciones, 0);
});

test('versión 3 sin diagnósticos ofrece reintento explícito, conserva campos y no regenera al leer', async () => {
  const revision = '2026-12-09T12:00:00.000Z';
  const campos = { motivoPrincipal: 'Motivo existente', diagnosticos: [] };
  const h = harness({ cache: { estado: 'completado', version: 3, campos, camposAnteriores: { motivoPrincipal: 'Una revisión aún más antigua' }, iniciadoEn: new Date(revision) }, generar: async () => ({ ...campos, diagnosticos: [{ codigo: 'R51' }] }) });
  const r = (await h.llamar('GET')).data;
  assert.equal(r.estado, 'incompleto');
  assert.equal(r.motivoReintento, 'diagnosticos');
  assert.deepEqual(r.campos, campos);
  assert.equal(h.invocaciones, 0);
  assert.equal((await h.llamar()).data.estado, 'incompleto');
  assert.equal(h.invocaciones, 0);
  const nuevo = (await h.llamar('POST', 'medico', citaId, { reintentar: true, revision })).data;
  assert.equal(nuevo.estado, 'completado');
  assert.deepEqual(nuevo.camposAnteriores, campos);
  assert.equal(h.invocaciones, 1);
  assert.equal((await h.llamar()).data.motivoReintento, undefined);
});

test('una selección explícitamente vacía de la versión corregida no dispara más generaciones', async () => {
  const h = harness({ cache: { estado: 'completado', version: 4, campos: { motivoPrincipal: 'Existente', diagnosticos: [] } } });
  assert.equal((await h.llamar()).data.estado, 'completado');
  assert.equal(h.invocaciones, 0);
});

test('una cita finalizada no ofrece recuperar diagnósticos antiguos', async () => {
  for (const estadoCita of ['completada', 'cancelada']) {
    const h = harness({ estadoCita, cache: { estado: 'completado', version: 3, campos: { diagnosticos: [] } } });
    const r = (await h.llamar('GET')).data;
    assert.equal(r.estado, 'completado');
    assert.equal(r.motivoReintento, undefined);
    assert.equal(h.invocaciones, 0);
  }
});

test('IA propone los tres tipos y un único principal, exigiendo evidencia literal para confirmar', () => {
  const h = catalogoDiagnosticos();
  const respuestas = { s03_motivo: 'Cefalea reciente', s05_dx_cardiovascular: 'Me confirmaron hipertensión esta semana', s05_dx_metabolicas: 'Tengo diabetes diagnosticada desde hace años' };
  const grupos = [
    { indice: 0, concepto: 'Cefalea', fuentes: ['s03_motivo'], candidatos: [{ codigo: 'R51', descripcion: 'CEFALEA' }] },
    { indice: 1, concepto: 'Hipertensión', fuentes: ['s05_dx_cardiovascular'], candidatos: [{ codigo: 'I10', descripcion: 'HIPERTENSION ESENCIAL' }] },
    { indice: 2, concepto: 'Diabetes', fuentes: ['s05_dx_metabolicas'], candidatos: [{ codigo: 'E11.9', descripcion: 'DIABETES' }] },
  ];
  const selecciones = [
    { indice: 0, codigo: 'R51', tipo: '01', relacion: 'Principal', evidenciaTipo: null },
    { indice: 1, codigo: 'I10', tipo: '02', relacion: 'Relacionado', evidenciaTipo: { fuente: 's05_dx_cardiovascular', texto: respuestas.s05_dx_cardiovascular } },
    { indice: 2, codigo: 'E11.9', tipo: '03', relacion: 'Relacionado', evidenciaTipo: { fuente: 's05_dx_metabolicas', texto: respuestas.s05_dx_metabolicas } },
  ];
  const resultado = h.interpretarSeleccionDiagnosticos({ selecciones }, grupos, respuestas);
  assert.deepEqual(resultado.map(d => d.tipo), ['01 Impresión diagnóstica', '02 Confirmado nuevo', '03 Confirmado repetido']);
  assert.deepEqual(resultado.map(d => d.relacionado), ['Principal', 'Relacionado 1', 'Relacionado 2']);
  assert.ok(resultado.every(d => d.requiereRevisionMedica));
  for (const evidenciaTipo of [null, { fuente: 's03_motivo', texto: 'Cefalea reciente' }, { fuente: 's05_dx_cardiovascular', texto: 'Texto inventado' }]) {
    assert.equal(h.interpretarSeleccionDiagnosticos({ selecciones: selecciones.map((s, i) => i === 1 ? { ...s, evidenciaTipo } : s) }, grupos, respuestas)[1].tipo, '01 Impresión diagnóstica');
  }
  assert.throws(() => h.interpretarSeleccionDiagnosticos({ selecciones: selecciones.map(s => ({ ...s, relacion: 'Principal' })) }, grupos, respuestas), /INCOMPLETO/);
  assert.throws(() => h.interpretarSeleccionDiagnosticos({ selecciones: selecciones.map(s => ({ ...s, relacion: 'Relacionado' })) }, grupos, respuestas), /INCOMPLETO/);
  assert.throws(() => h.interpretarSeleccionDiagnosticos({ selecciones: selecciones.map(s => ({ ...s, tipo: '04' })) }, grupos, respuestas), /INCOMPLETO/);
});

test('una clasificación anterior incompleta puede recuperarse explícitamente sin perder los datos previos', async () => {
  const campos = { motivoPrincipal: 'Motivo existente', diagnosticos: [{ codigo: 'R51', tipo: '01 Impresión diagnóstica', relacionado: '' }] };
  const revision = '2026-12-11T05:00:00.000Z';
  const h = harness({ cache: { estado: 'completado', version: 4, campos, iniciadoEn: new Date(revision) }, generar: async () => ({ ...campos, diagnosticos: [{ ...campos.diagnosticos[0], relacionado: 'Principal' }] }) });
  const antes = (await h.llamar('GET')).data;
  assert.equal(antes.motivoReintento, 'clasificacion');
  assert.deepEqual(antes.campos, campos);
  assert.equal(h.invocaciones, 0);
  const despues = (await h.llamar('POST', 'medico', citaId, { reintentar: true, revision })).data;
  assert.equal(despues.campos.diagnosticos[0].relacionado, 'Principal');
  assert.deepEqual(despues.camposAnteriores, campos);
  assert.equal((await h.llamar('GET')).data.estado, 'completado');
  assert.equal(h.invocaciones, 1);
});

test('el modelo de HC conserva tipos, relaciones, origen y revisión al serializar y volver a cargar', () => {
  const Model = cargar('models/HistoriaClinica.ts', { mongoose }).default;
  const diagnosticos = ['01 Impresión diagnóstica', '02 Confirmado nuevo', '03 Confirmado repetido'].map((tipo, i) => ({
    codigo: ['R51', 'I10', 'E11.9'][i], descripcion: 'Dato sintético', tipo, relacionado: i ? `Relacionado ${i}` : 'Principal',
    origen: 'prellenado_ia', requiereRevisionMedica: i === 0, fuentes: ['s03_motivo'],
  }));
  const doc = new Model({ pacienteId: citaId, medicoId: citaId, citaId, fechaRegistro: new Date(), tipoActividad: 'Control', diagnosticos });
  assert.equal(doc.validateSync(), undefined);
  const recargado = Model.hydrate(JSON.parse(JSON.stringify(doc.toObject())));
  assert.deepEqual(recargado.toObject().diagnosticos.map(({ _id, ...d }) => d), diagnosticos);
});
