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
    if (id === './analisisConductaHC') return cargar('services/ai/analisisConductaHC.ts');
    if (id === '../../../services/ai/contextoFuncionalHC') return cargar('services/ai/contextoFuncionalHC.ts');
    throw Error('Dependencia no simulada: ' + id);
  }, mod, mod.exports, { env: {} });
  return mod.exports;
}
const flow = cargar('services/ai/prellenadoHCFlow.ts');

test('unifica los síntomas principales y acompañantes de prellenados planos o agrupados', () => {
  const esquema = flow.esquemaPrellenadoHC({}).properties.campos.properties;
  assert.equal(esquema.eaSintomas.type, 'string');
  assert.equal(Object.hasOwn(esquema, 'eaSintomasAsociados'), false);
  const previos = { eaSintomas: 'Dolor 3,5/10\nArdor', eaSintomasAsociados: '• Ardor.\n- No refiere fiebre' };
  for (const campos of [previos, { enfermedadActual: previos }, { eaSintomas: ['Dolor 3,5/10', 'Ardor', 'No refiere fiebre'] }]) {
    const salida = flow.interpretarPrellenadoHC(JSON.stringify({ campos }));
    assert.equal(salida.eaSintomas, 'Dolor 3,5/10\nArdor\nNo refiere fiebre');
    assert.equal(Object.hasOwn(salida, 'eaSintomasAsociados'), false);
  }
});

test('Llenar HC recibe los síntomas sin recorte y solicita una sola lista en el JSON de enfermedad actual', async () => {
  let solicitud;
  const servicio = cargar('services/ai/bedrock.service.ts', {
    '@aws-sdk/client-bedrock-agent-runtime': {}, '../../config/awsConfig': {}, '../../config/copilotoVozConfig': {},
    './bedrockTextService': { invokeBedrockText: async (prompt, config) => {
      solicitud = { prompt, system: config.system };
      return '{"propuestas":[]}';
    } },
  });
  const enfermedad_actual = 'Detalle previo de prueba. '.repeat(8) + 'Último síntoma de prueba.';
  await servicio.invokeBedrockAgent({ transcriptionSegment: 'Cambio referido', isPartial: false,
    patientHistoryContext: '', currentSections: { enfermedad_actual } });
  assert.ok(solicitud.prompt.includes(enfermedad_actual));
  const ejemplo = solicitud.system.split('\n').find(l => l.startsWith('{"seccion":"enfermedad_actual"'));
  const contenido = JSON.parse(JSON.parse(ejemplo).contenido);
  assert.deepEqual(contenido.sintomas.split('\n'), ['Dolor bilateral en pies', 'Inflamación', 'Calor local']);
  assert.equal(Object.hasOwn(contenido, 'sintomasAsociados'), false);
});

test('al actualizar los síntomas no reaparece el campo antiguo y se respetan las actualizaciones parciales', async () => {
  const cambios = [];
  const modelo = { findOneAndUpdate: (_, cambio) => {
    cambios.push(cambio);
    return { populate() { return this; } };
  } };
  const servicio = cargar('services/medico/historiaClinica/historiaClinicaService.ts', {
    '../../../models/HistoriaClinica': modelo, '../../../middleware/checkSuscripcion': {},
  }).default;
  for (const datos of [{ eaSintomas: 'Dolor\nArdor' }, { eaSintomas: '' }, { eaInicio: 'Gradual' }, { eaSintomas: 'Dolor', eaSintomasAsociados: 'Ardor' }]) {
    await servicio.actualizarHistoriaClinica('historia', 'medico', datos);
  }
  assert.deepEqual(cambios[0].$unset, { eaSintomasAsociados: 1 });
  assert.deepEqual(cambios[1].$unset, { eaSintomasAsociados: 1 });
  assert.equal(cambios[2].$unset, undefined);
  assert.equal(cambios[3].$unset, undefined);
});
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
    signosVitales: { peso: 70, talla: '170', extra: 'No permitido' }, recomendaciones: { orden: 'No permitido' }, medicamentos: ['No permitido'], citaId: 'otra',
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
  assert.deepEqual(schema.required, ['motivoPrincipal', 'eaSintomas', 'signosVitales', 'diagnosticos', 'analisisyplan', 'recomendaciones']);
  assert.deepEqual(schema.properties.signosVitales.required, ['peso', 'talla']);
  assert.equal(schema.properties.motivo, undefined);
  assert.equal(schema.additionalProperties, false);
});

function harness({ respuestas = { s03_motivo: 'Síntoma de prueba' }, estadoCita = 'en_consulta', cache, generar, contexto = {} } = {}) {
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
    const q = query(() => ({ _id: 'interrogatorio', respuestas, historiaClinica: { motivo: 'NO USAR' }, analisisIA: 'NO USAR', fase1: { preguntas: [] }, ...contexto }));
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

test('la cita transmite la síntesis y el pronóstico de esa entrevista una vez y conserva los dos borradores', async () => {
  const h = harness({ contexto: {
    fase2: { estado: 'confirmada', decision: {
      accion: 'generar_s37', disfunciones_probables: [{ nombre: 'Hipótesis funcional', etapa: 2, certeza: 'media',
        evidencia: ['Dato de prueba'], productos: ['NO USAR'] }], nota_medico: 'Correlacionar con la entrevista',
      orden_abordaje: ['Prioridad inicial'], banderas_rojas: ['Alerta referida'],
      disfunciones_a_descartar_con_paraclinicos: [{ nombre: 'Por aclarar', razon: 'Dato inconcluso', marcadores: ['Marcador'] }],
    } },
    perfilRadar: { textoAnalisis: 'Evolución posible a valorar.\nSuplementos: NO USAR', json: {
      ejes: ['Área A', { nombre: 'Área B' }], series: [{ nombre: 'NO USAR', puntajes: [5, 8] }, { nombre: 'Paciente', puntajes: [0, 6] }],
    } },
  }, generar: async () => flow.interpretarPrellenadoHC(JSON.stringify({ campos: {
    motivoPrincipal: 'Motivo', analisisyplan: 'Hipótesis a valorar.', recomendaciones: 'Considerar seguimiento.', validado: true,
  } })) });
  const { data } = await h.llamar();
  assert.equal(data.estado, 'completado');
  assert.equal(data.campos.analisisyplan, 'Hipótesis a valorar.');
  assert.equal(data.campos.recomendaciones, 'Considerar seguimiento.');
  assert.equal(data.campos.validado, undefined);
  assert.equal(data.campos.sintesisFuncional, undefined);
  assert.deepEqual((await h.llamar()).data.campos, data.campos);
  assert.equal(h.invocaciones, 1);
  assert.match(h.seleccion, /fase2.decision/);
  assert.match(h.seleccion, /perfilRadar.textoAnalisis/);
  assert.doesNotMatch(JSON.stringify(h.entrada), /NO USAR/);
  assert.equal(h.entrada.sintesisFuncional.hipotesis[0].certeza, 'media');
  assert.equal(h.entrada.sintesisFuncional.porAclarar[0].nombre, 'Por aclarar');
  assert.deepEqual(h.entrada.pronosticoTratamiento.ejes.map(e => e.puntaje), [0, 6]);
  assert.match(h.entrada.pronosticoTratamiento.textoAnalisis, /Evolución posible/);
});

test('conserva fuentes históricas, admite datos parciales y descarta contexto en reinicio', () => {
  const { contextoFuncionalHC } = cargar('services/ai/contextoFuncionalHC.ts');
  const anterior = { analisisFisiologicoIA: [{ nombre: 'Hipótesis previa' }], perfilRadar: { textoAnalisis: 'Pronóstico narrativo' } };
  assert.equal(contextoFuncionalHC(anterior).sintesisFuncional.hipotesis[0].nombre, 'Hipótesis previa');
  assert.equal(contextoFuncionalHC(anterior).pronosticoTratamiento.textoAnalisis, 'Pronóstico narrativo');
  assert.equal(contextoFuncionalHC({ recomendacionAutomatica: { estrategiasFuncionales: ['Estrategia previa'] } }).sintesisFuncional.hipotesis[0].nombre, 'Estrategia previa');
  assert.deepEqual(contextoFuncionalHC({ ...anterior, fase2Reinicio: { pendiente: true } }), {});
  assert.deepEqual(contextoFuncionalHC(null), {});
  const sinDatos = flow.interpretarPrellenadoHC(JSON.stringify({ campos: { diagnosticos: [], analisisyplan: '', recomendaciones: 'No reportado' } }));
  assert.deepEqual(sinDatos, { diagnosticos: [] });
});

test('separa el plan pegado al razonamiento y no mezcla indicaciones ni duplica acciones en Llenar HC', async () => {
  const servicio = cargar('services/ai/bedrock.service.ts', {
    '@aws-sdk/client-bedrock-agent-runtime': {}, '../../config/awsConfig': {}, '../../config/copilotoVozConfig': {},
    './bedrockTextService': { invokeBedrockText: async (prompt, config) => {
      assert.match(prompt, /Final del análisis anterior/);
      assert.match(prompt, /Final del plan anterior/);
      assert.match(prompt, /Prioridad de prueba/);
      assert.match(config.system, /exclusivamente la interpretación/);
      return JSON.stringify({ propuestas: [null, { seccion: 'analisis_plan', contenido: mixto },
        { seccion: 'conducta', contenido: 'Control con resultados.' }, { seccion: 'recomendaciones', contenido: 'Control con resultados.' }] });
    } },
  });
  const razonamiento = 'Cuadro de causa por aclarar. Se plantea descartar un desequilibrio.';
  const plan = '1) Iniciar manejo acordado. 2) Solicitar estudios de control.';
  const mixto = razonamiento + ' Plan: ' + plan;
  const inicial = flow.interpretarPrellenadoHC(JSON.stringify({ campos: { analisisyplan: mixto, recomendaciones: 'Control con resultados.' } }));
  assert.equal(inicial.analisisyplan, razonamiento);
  assert.equal(inicial.recomendaciones, '1) Iniciar manejo acordado.\n2) Solicitar estudios de control.\nControl con resultados.');
  const datos = { patientHistoryContext: 'X'.repeat(4200), transcriptionSegment: 'Texto sintético', isPartial: false,
    contextoFuncional: { sintesisFuncional: { prioridades: ['Prioridad de prueba'] } },
    currentSections: { analisis: 'Texto largo '.repeat(20) + 'Final del análisis anterior', plan_tratamiento: 'Plan previo '.repeat(21) + 'Final del plan anterior' } };
  const { propuestas } = servicio.parseBedrockResponse(await servicio.invokeBedrockAgent(datos));
  assert.deepEqual(propuestas, [{ seccion: 'analisis_plan', contenido: razonamiento },
    { seccion: 'recomendaciones', contenido: inicial.recomendaciones }]);
});

test('no crea un análisis vacío que borre el anterior ni parte una mención histórica a un plan', () => {
  const { separarAnalisisConducta } = cargar('services/ai/analisisConductaHC.ts');
  assert.deepEqual(separarAnalisisConducta([{ seccion: 'analisis_plan_tratamiento', contenido: 'Conducta / Plan: Revisar evolución.' }]),
    [{ seccion: 'recomendaciones', contenido: 'Revisar evolución.' }]);
  assert.deepEqual(separarAnalisisConducta([{ seccion: 'analisis', contenido: 'Refiere un plan de alimentación previo. Solicitar control.' }]),
    [{ seccion: 'analisis_plan', contenido: 'Refiere un plan de alimentación previo.' }, { seccion: 'recomendaciones', contenido: 'Solicitar control.' }]);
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
  const { diagnosticos: result } = h.interpretarSeleccionDiagnosticos({ selecciones: [{ indice: 0, codigo: 'r104', tipo: '02', relacion: 'Principal', requiereRevisionMedica: false }] }, grupos);
  assert.equal(result[0].descripcion, 'OTROS DOLORES ABDOMINALES Y LOS NO ESPECIFICADOS');
  assert.ok(result.every(d => d.tipo === '01 Impresión diagnóstica' && d.relacionado === 'Principal' && d.requiereRevisionMedica === true));
  assert.equal(h.consultas, 2);
  assert.deepEqual(h.interpretarSeleccionDiagnosticos({ selecciones: [{ indice: 0, codigo: 'R10.99' }] }, grupos).pendientes, grupos);
  assert.deepEqual(h.interpretarSeleccionDiagnosticos({ selecciones: [] }, grupos).pendientes, grupos);
  assert.deepEqual(h.interpretarSeleccionDiagnosticos({ selecciones: [{ indice: 0, codigo: null }] }, grupos),
    { diagnosticos: [], pendientes: [], sinCodigo: ['Dolor abdominal'] });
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
  const grupos = await h.recuperarCandidatosDiagnosticos([{ concepto: 'Dolor abdominal', busquedas: ['dolor abdominal'], fuentes: ['s03_motivo'] }], { s03_motivo: 'Dolor abdominal' });
  assert.deepEqual(grupos[0].candidatos, []);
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

function simularPrellenado(selecciones, catalogo = catalogoDiagnosticos()) {
  const llamadas = [];
  const respuestas = { s03_motivo: 'Molestias', s05_dx_uno: 'Primer dato', s05_dx_dos: 'Segundo dato' };
  const propuestas = [
    { concepto: 'Dolor abdominal', busquedas: ['dolor abdominal'], fuentes: ['s05_dx_uno'] },
    { concepto: 'Cefalea', busquedas: ['cefalea'], fuentes: ['s05_dx_dos'] },
  ];
  const sdk = {
    ConverseCommand: class { constructor(input) { this.input = input; } },
    BedrockRuntimeClient: class {
      async send({ input }, { abortSignal }) {
        const name = input.toolConfig.toolChoice.tool.name;
        const n = llamadas.length;
        llamadas.push({ name, datos: JSON.parse(input.messages[0].content[0].text), abortSignal, schema: input.toolConfig.tools[0].toolSpec.inputSchema.json });
        const respuesta = name === 'registrar_borrador_hc'
          ? { campos: { motivoPrincipal: 'Molestias', eaSintomas: 'Texto de prueba', diagnosticos: propuestas } }
          : selecciones[n - 1];
        if (respuesta instanceof Error) throw respuesta;
        if (!respuesta) return { stopReason: 'max_tokens' };
        return { stopReason: 'tool_use', output: { message: { content: [{ toolUse: { name, input: respuesta } }] } } };
      }
    },
  };
  const servicio = cargar('services/ai/prellenadoHCService.ts', { '@aws-sdk/client-bedrock-runtime': sdk, './prellenadoHCFlow': flow, './diagnosticosPrellenado': catalogo });
  return { llamadas, respuestas, generar: () => servicio.generarPrellenadoHC({ respuestas }) };
}

const principal = { indice: 0, codigo: 'R10.4', tipo: '01', relacion: 'Principal' };
const asociado = { indice: 1, codigo: 'R51', tipo: '01', relacion: 'Relacionado' };
const invalido = { ...asociado, codigo: 'FUERA' };

test('solo reintenta el índice inválido, preserva el principal y limita los datos de la segunda selección', async () => {
  const h = simularPrellenado([{ selecciones: [invalido, principal] }, { selecciones: [asociado] }]);
  const campos = await h.generar();
  assert.deepEqual(h.llamadas.map(c => c.name), ['registrar_borrador_hc', 'seleccionar_diagnosticos', 'seleccionar_diagnosticos']);
  const segunda = h.llamadas[2];
  assert.equal(segunda.abortSignal, h.llamadas[0].abortSignal);
  assert.deepEqual(segunda.datos.propuestas.map(p => p.indice), [1]);
  assert.deepEqual(segunda.datos.respuestas, { s05_dx_dos: 'Segundo dato', s03_motivo: 'Molestias' });
  assert.deepEqual(segunda.schema.properties.selecciones.items.properties.indice.enum, [1]);
  assert.deepEqual(segunda.schema.properties.selecciones.items.properties.relacion.enum, ['Relacionado', null]);
  assert.deepEqual(campos.diagnosticos.map(d => [d.codigo, d.relacionado]), [['R10.4', 'Principal'], ['R51', 'Relacionado 1']]);
  assert.equal(campos.revisionCie10, undefined);
});

test('si el código sigue siendo inválido el borrador se guarda una vez y el aviso se conserva fuera de los campos de HC', async () => {
  const h = simularPrellenado([{ selecciones: [principal, invalido] }, { selecciones: [invalido, { ...principal, codigo: 'I10' }] }]);
  const c = harness(h);
  const r = await c.llamar();
  assert.equal(r.data.estado, 'completado');
  assert.equal(r.data.campos.motivoPrincipal, 'Molestias');
  assert.equal(r.data.campos.eaSintomas, 'Texto de prueba');
  assert.deepEqual(r.data.campos.diagnosticos.map(d => d.codigo), ['R10.4']);
  assert.equal(r.data.campos.revisionCie10, undefined);
  assert.equal(JSON.stringify(r).includes('FUERA'), false);
  assert.deepEqual(r.data.revisionCie10, { sinCodigo: ['Cefalea'], revisarRelacion: false });
  assert.deepEqual((await c.llamar('GET')).data, r.data);
  assert.deepEqual((await c.llamar('POST', 'medico', citaId, { reintentar: true, revision: r.data.revision })).data, r.data);
  assert.equal(c.invocaciones, 1);
  assert.equal(h.llamadas.length, 3);
});

test('un null explícito no se fuerza a código y un principal rechazado no convierte un relacionado en principal', async () => {
  const h = simularPrellenado([{ selecciones: [{ indice: 0, codigo: null }, asociado] }]);
  const r = await h.generar();
  assert.equal(h.llamadas.length, 2);
  assert.deepEqual(r.diagnosticos.map(d => d.relacionado), ['Relacionado 1']);
  assert.deepEqual(r.revisionCie10, { sinCodigo: ['Dolor abdominal'], revisarRelacion: true });
  const parcial = simularPrellenado([{ selecciones: [asociado] }, { selecciones: [{ ...principal, codigo: 'NO_EXISTE' }] }]);
  assert.deepEqual((await parcial.generar()).revisionCie10, r.revisionCie10);
  assert.deepEqual(parcial.llamadas[2].datos.propuestas.map(p => p.indice), [0]);
});

test('si falla el proveedor durante la selección se preservan los datos ya validados', async () => {
  for (const error of [null, new Error('Proveedor no disponible'), { selecciones: 'invalido' }]) {
    const h = simularPrellenado([{ selecciones: [principal, asociado, asociado] }, error]);
    const r = await h.generar();
    assert.equal(h.llamadas.length, 3);
    assert.deepEqual(r.diagnosticos.map(d => d.codigo), ['R10.4']);
    assert.deepEqual(r.revisionCie10.sinCodigo, ['Cefalea']);
  }
  const recuperado = simularPrellenado([null, { selecciones: [principal, asociado] }]);
  assert.equal((await recuperado.generar()).diagnosticos.length, 2);
  const caido = simularPrellenado([], catalogoDiagnosticos(true));
  const r = await caido.generar();
  assert.equal(caido.llamadas.length, 1);
  assert.equal(r.motivoPrincipal, 'Molestias');
  assert.deepEqual(r.diagnosticos, []);
  assert.deepEqual(r.revisionCie10.sinCodigo, ['Dolor abdominal', 'Cefalea']);
});

test('un código de otro grupo no se admite y el reintento no puede desplazar el principal o repetir un código', () => {
  const h = catalogoDiagnosticos();
  const grupos = [principal, asociado].map(({ indice, codigo }) => ({ indice, concepto: 'Ejemplo', fuentes: [], candidatos: [{ codigo, descripcion: 'Prueba' }] }));
  const r = h.interpretarSeleccionDiagnosticos({ selecciones: [principal, { ...asociado, codigo: principal.codigo }] }, grupos);
  assert.deepEqual(r.pendientes, [grupos[1]]);
  const conflicto = h.interpretarSeleccionDiagnosticos({ selecciones: [{ ...asociado, relacion: 'Principal' }] }, r.pendientes, {}, r.diagnosticos);
  assert.deepEqual(conflicto.diagnosticos.map(d => d.relacionado), ['Principal', '']);
  const repetido = h.interpretarSeleccionDiagnosticos({ selecciones: [principal] }, [grupos[0]], {}, r.diagnosticos);
  assert.deepEqual(repetido.diagnosticos, r.diagnosticos);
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
  const { diagnosticos: resultado } = h.interpretarSeleccionDiagnosticos({ selecciones }, grupos, respuestas);
  assert.deepEqual(resultado.map(d => d.tipo), ['01 Impresión diagnóstica', '02 Confirmado nuevo', '03 Confirmado repetido']);
  assert.deepEqual(resultado.map(d => d.relacionado), ['Principal', 'Relacionado 1', 'Relacionado 2']);
  assert.ok(resultado.every(d => d.requiereRevisionMedica));
  for (const evidenciaTipo of [null, { fuente: 's03_motivo', texto: 'Cefalea reciente' }, { fuente: 's05_dx_cardiovascular', texto: 'Texto inventado' }]) {
    assert.equal(h.interpretarSeleccionDiagnosticos({ selecciones: selecciones.map((s, i) => i === 1 ? { ...s, evidenciaTipo } : s) }, grupos, respuestas).diagnosticos[1].tipo, '01 Impresión diagnóstica');
  }
  const multiples = h.interpretarSeleccionDiagnosticos({ selecciones: selecciones.map(s => ({ ...s, relacion: 'Principal' })) }, grupos, respuestas);
  assert.deepEqual(multiples.diagnosticos.map(d => d.relacionado), ['', '', '']);
  const sinPrincipal = h.interpretarSeleccionDiagnosticos({ selecciones: selecciones.map(s => ({ ...s, relacion: 'Relacionado' })) }, grupos, respuestas);
  assert.deepEqual(sinPrincipal.diagnosticos.map(d => d.relacionado), ['Relacionado 1', 'Relacionado 2', 'Relacionado 3']);
  assert.deepEqual(h.interpretarSeleccionDiagnosticos({ selecciones: selecciones.map(s => ({ ...s, tipo: '04' })) }, grupos, respuestas).pendientes, grupos);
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

test('la cita conserva la revisión CIE-10 separada del borrador y no añade avisos a citas anteriores', () => {
  const Cita = cargar('models/Cita.ts', { mongoose }).default;
  const datos = { estado: 'completado', iniciadoEn: new Date(), campos: { motivoPrincipal: 'Prueba' } };
  const revisionCie10 = { sinCodigo: ['Concepto de prueba'], revisarRelacion: true };
  const doc = new Cita({ prellenadoHCIA: { ...datos, revisionCie10 } });
  const guardado = Cita.hydrate(JSON.parse(JSON.stringify(doc.toObject()))).toObject().prellenadoHCIA;
  assert.deepEqual(guardado.revisionCie10, revisionCie10);
  assert.deepEqual(guardado.campos, datos.campos);
  assert.equal(new Cita({ prellenadoHCIA: datos }).toObject().prellenadoHCIA.revisionCie10, undefined);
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
