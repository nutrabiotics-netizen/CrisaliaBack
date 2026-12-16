const test = require('node:test');
const assert = require('node:assert/strict');
const { load, flow, sections, seleccionar, rdaFlow } = require('./test-fase2.cjs');
const hc = load('src/services/ai/prellenadoHCFlow.ts');
const { camposClinicos } = load('src/services/medico/copiloto-voz/contextoClinico.ts');
const { estiloVidaDeclarado } = load('src/services/ai/estiloVidaHC.ts', {
  ...Object.fromEntries(Object.entries(sections).map(([id, section]) => ['../../data/anamnesis_sections/' + id + '.json', section])),
  '../paciente/preguntasRDAFlow': rdaFlow,
});

const campos = {
  anpAlimentacion: '3 comidas diarias',
  anpActividadFisica: 'Niega ejercicio',
  anpExposiciones: 'Exposición a ruido y solventes',
  anpExposicionPsicosocial: 'Estrés laboral',
  anpInmunizaciones: 'Vacuna ficticia, una dosis',
};

test('el catálogo adaptativo permite recoger los cinco rubros y conserva las columnas de vacunación', () => {
  const datos = {
    s09_num_comidas: '3',
    s10_ejercicio_frecuencia: 'no_hago',
    s11_nivel_estres: 0,
    s32_exposiciones_toxicas: ['limpieza_quimica'],
    s27_vacunas_recientes: [{ Vacuna: 'Vacuna ficticia', '¿Cuántas dosis?': '1', '¿Cuándo?': 'Abril' }],
  };
  const catalogo = flow.catalogoFase2(sections, {});
  const preguntas = flow.elegirPreguntasAgent(seleccionar(...Object.keys(datos)), catalogo, {});
  const respuestas = {};
  for (const pregunta of preguntas) {
    const normalizada = flow.validarRespuestaFase2(pregunta, datos[pregunta.id]);
    assert.ok(normalizada.valido, pregunta.id);
    flow.guardarRespuestaFase2(pregunta, normalizada.valor, respuestas);
  }
  assert.deepEqual(structuredClone(hc.respuestasParaPrellenado(respuestas)), datos);
  const etiquetas = hc.preguntasParaPrellenado(respuestas, preguntas);
  assert.ok(etiquetas.find(p => p.id === 's27_vacunas_recientes').columnas.includes('¿Cuántas dosis?'));
  const valores = Object.values(estiloVidaDeclarado(respuestas));
  assert.ok(valores.includes(0));
  assert.ok(valores.includes('No hago ejercicio'));
  assert.match(JSON.stringify(valores), /Vacuna ficticia/);
});

test('el contexto mantiene los tipos RDA y distingue incertidumbre sin añadir vacunas ni identificadores', () => {
  const respuesta = valor => ({ valor, respondidoEn: '2026-01-01T12:00:00Z' });
  const datos = estiloVidaDeclarado({
    s01_nombre: 'Identificación excluida', s27_vacunas_recientes: [],
    rda_factores_riesgo: respuesta(['01', '02', '04', '05']),
    rda_factor_detalle_01: respuesta('Solventes'), rda_factor_detalle_02: respuesta('Ruido'),
    rda_factor_detalle_04: respuesta('Estrés laboral'), rda_factor_detalle_05: respuesta('Material biológico'),
  });
  assert.deepEqual(Object.keys(datos), ['exposicionDeclarada']);
  assert.deepEqual(structuredClone(datos.exposicionDeclarada.factores), [
    { tipo: 'Químico', descripcion: 'Solventes' }, { tipo: 'Físicos', descripcion: 'Ruido' },
    { tipo: 'Psicosociales', descripcion: 'Estrés laboral' }, { tipo: 'Biológicos', descripcion: 'Material biológico' },
  ]);
  const incierto = estiloVidaDeclarado({ rda_factores_riesgo: respuesta(['sin_certeza']) });
  assert.deepEqual(structuredClone(incierto.exposicionDeclarada), { estado: 'No tengo certeza' });
  assert.deepEqual(structuredClone(estiloVidaDeclarado({})), {});
});

test('Llenar HC distingue tabaquismo previo, vacunación y factores de exposición y limita el complemento sin truncar tablas', () => {
  const datos = estiloVidaDeclarado({
    s31_tabaco: 'exfumador', s31_tabaco_cigarrillos: '4', s31_tabaco_desde_cuando: '2014', s31_tabaco_suspension: '2020',
    s11_estres_familia: 0, s11_estres_trabajo: 3, s27_toxicos: 'ocasionalmente', s32_lugares_cercanos: ['aeropuerto'],
    s33_toxicos_mitocondriales: ['pesticidas', 'vacunas'],
    s09_regimen_alimentario: Array.from({ length: 10 }, () => ({ Respuesta: 'x'.repeat(1000) })),
  });
  const texto = JSON.stringify(datos);
  assert.ok(texto.length <= 6000);
  assert.ok(!texto.includes('xxxxx'));
  for (const valor of ['Exfumador', '4', '2014', '2020']) assert.ok(Object.values(datos).includes(valor));
  assert.match(texto, /aeropuerto/i);
  assert.match(texto, /ocasional/i);
  assert.match(texto, /"Familia":0/);
  assert.match(texto, /"Trabajo":3/);
  assert.match(datos.Inmunizaciones, /Vacunación/);
  assert.ok(Object.values(datos).some(v => Array.isArray(v) && v.length === 1 && v[0] === 'Pesticidas'));
});

test('prellenado y modelo de HC conservan los cinco campos y los textos históricos sin reclasificarlos', () => {
  const esquema = hc.esquemaPrellenadoHC({}).properties.campos;
  for (const campo of Object.keys(campos)) {
    assert.equal(esquema.properties[campo].type, 'string');
    assert.ok(!esquema.required.includes(campo));
    assert.ok(hc.PROMPT_PRELLENADO_HC.includes(campo));
  }
  assert.equal(esquema.properties.anpHabitos, undefined);
  assert.equal(esquema.properties.anpVivienda, undefined);
  const borrador = hc.interpretarPrellenadoHC(JSON.stringify({ campos }));
  assert.deepEqual(structuredClone(borrador), campos);
  const Modelo = load('src/models/HistoriaClinica.ts', { mongoose: require('mongoose') }).default;
  const anteriores = { anpHabitos: 'Sueño irregular', anpVivienda: 'Vive solo' };
  const historia = Modelo.hydrate(new Modelo(anteriores).toObject());
  const soloEstiloVida = doc => Object.fromEntries(Object.entries(camposClinicos(doc)).filter(([k]) => k.startsWith('anp')));
  assert.deepEqual(soloEstiloVida(historia.toObject()), anteriores);
  historia.set(borrador);
  const guardado = Modelo.hydrate(historia.toObject()).toObject();
  assert.deepEqual(soloEstiloVida(guardado), { ...campos, ...anteriores });
});

test('Llenar HC comunica los cinco rubros y conserva los antecedentes después del carácter 100', async () => {
  let solicitud;
  const servicio = load('src/services/ai/bedrock.service.ts', {
    '@aws-sdk/client-bedrock-agent-runtime': {}, '../../config/awsConfig': {}, '../../config/copilotoVozConfig': {},
    './bedrockTextService': { invokeBedrockText: async (prompt, config) => {
      solicitud = { prompt, system: config.system };
      return '{"propuestas":[]}';
    } },
  });
  await servicio.invokeBedrockAgent({
    transcriptionSegment: 'Se aclara que se ejercita dos veces por semana.', isPartial: false,
    patientHistoryContext: 'x'.repeat(4100),
    currentSections: { antecedentes: 'Texto histórico '.repeat(30) + 'Vacuna prellenada' },
    estiloVidaDeclarado: estiloVidaDeclarado({ s27_vacunas_recientes: [{ Vacuna: 'Vacuna declarada' }] }),
  });
  assert.match(solicitud.prompt, /Vacuna prellenada/);
  assert.match(solicitud.prompt, /Vacuna declarada/);
  const ejemplo = solicitud.system.split('\n').find(l => l.startsWith('{"seccion":"antecedentes"'));
  const contenido = JSON.parse(JSON.parse(ejemplo).contenido);
  for (const clave of ['alimentacion', 'actividadFisica', 'exposiciones', 'exposicionPsicosocial', 'inmunizaciones']) {
    assert.ok(contenido[clave]);
  }
  assert.equal(contenido.habitos, undefined);
  assert.equal(contenido.vivienda, undefined);
});
