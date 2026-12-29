// Controlador, composición del prompt y parser reales. El SDK recibe datos sintéticos en memoria.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { harness, flow, sections, seleccionar, informe, load } = require('./test-fase2.cjs');
const { errors } = require('./antecedentes-harness.cjs');

function orquestador(...decisiones) {
  const llamadas = [];
  const sdk = {
    InvokeAgentCommand: class { constructor(input) { this.input = input; } },
    BedrockAgentRuntimeClient: class {
      async send({ input }) {
        const decision = decisiones[llamadas.length] || informe;
        llamadas.push(input);
        return { completion: (async function* () {
          yield { chunk: { bytes: new TextEncoder().encode(JSON.stringify(decision)) } };
        })() };
      }
    },
  };
  const agente = load('src/services/ai/anamnesisAgentService.ts', {
    '@aws-sdk/client-bedrock-agent-runtime': sdk, '../../utils/errors': errors,
  });
  const servicio = load('src/services/ai/anamnesisOrchestratorService.ts', {
    path, fs, './anamnesisAgentService': agente,
  });
  return {
    llamadas, servicio,
    agent: (payload, _turno, opts) => servicio.consultarSiguientePaso(payload, opts),
    async prompt(datos = {}) {
      await servicio.consultarSiguientePaso({
        sintomaInicial: 'Ejemplo sintético', seccionesCompletadas: [],
        scores: { seccRojas: [], seccAmarillas: [], itemsCriticos: [], porSeccion: {} },
        ...datos,
      });
      return llamadas.at(-1).inputText;
    },
  };
}

// Decodificador de prueba independiente de la implementación del agrupamiento.
function comprobarCatalogo(prompt, originales) {
  const linea = prompt.match(/^Preguntas disponibles del catálogo aplicable: (.+)$/m);
  assert.ok(linea, 'Falta el catálogo de preguntas en el prompt recibido por el SDK');
  const grupos = JSON.parse(linea[1]);
  const expandidas = grupos.flatMap(([seccion, preguntas]) => preguntas.map(p =>
    typeof p === 'string' ? { seccion, id: p } : { seccion, id: p[0], items: p[1] }));
  const anterior = JSON.stringify(originales);
  assert.deepEqual(expandidas, JSON.parse(anterior), 'Se perdieron o reordenaron secciones, preguntas o filas');
  return { antes: anterior.length, despues: linea[1].length };
}

for (const [sexo, incluida, excluida] of [['femenino', 's07', 's08'], ['masculino', 's08', 's07']]) {
  test('el catálogo para el perfil ' + sexo + ' conserva IDs, condiciones y tablas', async t => {
    const catalogo = flow.catalogoFase2(sections, { s01_sexo: sexo });
    const disponibles = catalogo.map(q => ({ id: q.id, seccion: q.seccionId, items: q.items?.map(i => i.id) }));
    assert.ok(disponibles.some(q => q.seccion === incluida));
    assert.ok(!disponibles.some(q => q.seccion === excluida));
    const prompt = await orquestador().prompt({ preguntasDisponibles: disponibles });
    const { antes, despues } = comprobarCatalogo(prompt, disponibles);
    assert.ok(despues < antes);
    t.diagnostic(`${catalogo.length} preguntas. Catálogo de ${antes} a ${despues} caracteres. Ahorro de ${((1 - despues / antes) * 100).toFixed(1)} %.`);
  });
}

test('el agrupamiento conserva bloques intercalados, valores repetidos, filas vacías y caracteres especiales', async () => {
  const agente = orquestador();
  const lista = [
    { seccion: 's11', id: 'q1' }, { seccion: 's11', id: 't1', items: ['i"1', 'i,2', 'i/3'] },
    { seccion: 's12', id: 't2', items: [] }, { seccion: 's11', id: 'q1' },
  ];
  comprobarCatalogo(await agente.prompt({ preguntasDisponibles: lista }), lista);
  comprobarCatalogo(await agente.prompt({ preguntasDisponibles: [] }), []);
  comprobarCatalogo(await agente.prompt(), []);
});

test('los resultados de BD llegan a la síntesis sin modificar el interrogatorio', async () => {
  const agente = orquestador(informe);
  const h = harness({ agent: agente.agent, conLaboratorios: async (_, r) => ({
    ...r, laboratoriosBD: { informes: [{ valores: [{nombre:'PruebaSintetica', valor:'1.23'}] }] }
  }) });
  assert.equal((await h.send()).statusCode, 200);
  assert.match(agente.llamadas[0].inputText, /PruebaSintetica/);
  assert.equal(h.doc.respuestas.laboratoriosBD, undefined);
});

test('una decisión compacta recorre solo las filas pendientes y conserva la prioridad de las preguntas', async () => {
  const doc = harness().doc;
  const tabla = sections.s19.questions.find(q => q.id === 's19_imo');
  const [contestada, pendiente, omitida] = tabla.items.map(i => i.id);
  doc.respuestas[contestada] = 0;
  const compacta = { ...seleccionar('s11_nivel_estres', pendiente), banderas_rojas: [], flags_a_vigilar: ['Señal de prueba'] };
  const agente = orquestador(compacta, informe);
  const h = harness({ doc, agent: agente.agent });
  assert.equal((await h.send()).statusCode, 200);
  assert.deepEqual(h.last.decision, compacta);
  assert.equal(h.last.questionId, 's11_nivel_estres');
  const prompt = agente.llamadas[0].inputText;
  const instrucciones = prompt.split('\n').find(linea => linea.includes('"entrevistar"') && linea.includes('"id_pregunta"'));
  for (const campo of Object.keys(compacta)) assert.ok(instrucciones?.includes('"' + campo + '"'), campo);
  comprobarCatalogo(prompt, h.agentInputs[0].preguntasDisponibles);
  assert.ok(prompt.includes(JSON.stringify(h.agentInputs[0].preguntasContestadas)));
  assert.ok(h.agentInputs[0].preguntasContestadas.includes(contestada));
  assert.ok(!h.agentInputs[0].preguntasDisponibles.find(q => q.id === tabla.id).items.includes(contestada));
  await h.send({ mensajeUsuario: '0', valorRespuesta: 0 });
  assert.deepEqual(h.last.tablaItems.map(i => i.id), [pendiente]);
  await h.send({ mensajeUsuario: 'Una fila', valorRespuesta: { [pendiente]: 2 } });
  assert.equal(h.agentCalls, 1);
  await h.send({ accion: 'continuar' });
  assert.equal(h.last.fase2Estado, 'resumen');
  assert.deepEqual(h.doc.preguntasSugeridasMedico, informe.preguntas_medico);
  assert.equal(agente.llamadas[0].sessionId, agente.llamadas[1].sessionId);
  const segunda = h.agentInputs[1];
  comprobarCatalogo(agente.llamadas[1].inputText, segunda.preguntasDisponibles);
  const filas = segunda.preguntasDisponibles.find(q => q.id === tabla.id).items;
  assert.ok(filas.includes(omitida) && !filas.includes(contestada) && !filas.includes(pendiente));
  assert.ok(agente.llamadas[1].inputText.includes(JSON.stringify(segunda.historialReciente)));
});

test('el resumen y las secciones exploradas conservan hasta la última fila aunque el encabezado destaque solo veinte', async () => {
  const catalogo = flow.catalogoFase2(sections, { s01_sexo: 'femenino' });
  const filas = catalogo.flatMap(q => (q.items || []).map(i => i.id));
  const r = Object.fromEntries(filas.map((id, n) => [id, n % 4]));
  const agente = orquestador();
  const scores = agente.servicio.calcularScores(r, agente.servicio.cargarIndex().sections);
  assert.ok(scores.itemsCriticos.length > 20);
  const seccionesCompletadas = Object.keys(scores.porSeccion);
  const resumenRespuestas = JSON.stringify(flow.contextoClinicoFase2(r));
  const prompt = await agente.prompt({ seccionesCompletadas, scores, resumenRespuestas });
  assert.ok(prompt.includes(scores.itemsCriticos.slice(0, 20).join(', ')));
  assert.deepEqual(JSON.parse(resumenRespuestas), r);
  assert.ok(prompt.includes(resumenRespuestas));
  assert.ok(prompt.includes(JSON.stringify(seccionesCompletadas)));
});

test('el contexto mantiene condiciones, negaciones, dudas, hallazgos, medicamentos, RDA y resultados completos', async () => {
  const doc = harness().doc;
  Object.assign(doc.respuestas, {
    s01_nombre: 'identidad-excluida', s01_nacimiento: 'fecha-excluida', s01_contacto_emergencia: 'contacto-excluido',
    s03_sintoma_principal: 'Motivo sintético original',
    s01_enfermedades_familia: { familiares: [{ parentesco: 'mamá', textoOriginal: 'Niega A y no sabe si B', aclaraciones: ['Solo antecedente familiar'] }] },
    s05_dx_otras: { textoOriginal: 'No tengo A', estadoCodificacion: 'pendiente' },
    s01_medicamentos_actuales: { estado: 'toma', medicamentos: [
      { nombre: 'Producto sintético A', concentracion: '5 mg', dosis: '1', frecuencia: 'diaria' },
      { nombre: 'Suplemento sintético B', codigo: null, aclaraciones: ['No sé la concentración'] },
    ] },
    s06_detalle_tabla: [{ nombre: 'Detalle de prueba C', frecuencia: 'ocasional' }],
    s11_nivel_estres: 0, s11_cansancio_despertar: 3, s19_i_estrenimiento: 1,
    s06_toma_medicamentos: 'no', s01_alergias: false, zonasDolor: ['Zona sintética'],
    aclaraciones_fase2: [{ texto: 'Aclaración con "comillas" y salto\nde línea' }],
    examenes_paraclinicos: Array.from({ length: 10 }, (_, n) => ({ archivo: 'archivo-' + n, valores: [{ nombre: 'Valor-' + n, valor: n }] })),
  });
  const extensa = { ...seleccionar('s13_horas_sueno'), razon: 'Razón de prueba', hallazgos_clave: ['H1'],
    flags_a_vigilar: ['F1'], banderas_rojas: ['B1'], preguntas_especificas: ['Texto anterior'] };
  const agente = orquestador(extensa);
  const h = harness({ doc, agent: agente.agent });
  assert.equal((await h.send()).statusCode, 200);
  assert.deepEqual(h.last.decision, extensa);
  const { inputText } = agente.llamadas[0];
  assert.ok(inputText.includes(h.agentInputs[0].resumenRespuestas));
  const contexto = JSON.parse(h.agentInputs[0].resumenRespuestas);
  for (const [id, valor] of Object.entries(doc.respuestas)) {
    if (['s01_nombre', 's01_nacimiento', 's01_contacto_emergencia'].includes(id)) assert.ok(!inputText.includes(valor));
    else if (!id.startsWith('rda_') && id !== 'historialChat') assert.deepEqual(contexto[id], valor);
  }
  assert.equal(contexto.discapacidadDeclarada, 'Sin discapacidad');
  assert.equal(contexto.exposicionDeclarada.estado, 'No tengo certeza');
  assert.match(inputText, /Secciones en rojo.*s11/);
  assert.match(inputText, /Secciones en amarillo.*s19/);
  assert.match(inputText, /críticos.*s11_cansancio_despertar/);
  for (const valor of ['Motivo sintético original', 'Producto sintético A', 'Suplemento sintético B', 'Detalle de prueba C']) {
    assert.equal(inputText.split(valor).length - 1, 1, valor + ' debe aparecer exactamente una vez');
  }
});

test('el motivo o la medicación exclusivos, diferentes o en texto libre siguen llegando íntegros', async () => {
  const agente = orquestador();
  const resumenRespuestas = JSON.stringify({
    s03_sintoma_principal: 'Motivo previo', s01_medicamentos_actuales: { estado: 'no_sabe' }, s06_detalle: ['Previo'],
  });
  for (const [resumen, medicacionActual] of [
    [resumenRespuestas, JSON.stringify({ declaradaEnFase1: { estado: 'no_sabe' }, detalle: ['Nuevo'] })],
    [resumenRespuestas, JSON.stringify({ declaradaEnFase1: { estado: 'no_toma' }, detalle: ['Previo'] })],
    [resumenRespuestas, JSON.stringify({ declaradaEnFase1: { estado: 'no_sabe' }, detalle: ['Previo'], extra: 'Dato singular' })],
    ['Resumen libre: no se conoce', 'Medicamento informado sin código'],
    [undefined, 'Solo medicación'],
  ]) {
    const sintomaInicial = 'Motivo único';
    const prompt = await agente.prompt({ sintomaInicial, resumenRespuestas: resumen, medicacionActual });
    assert.ok(prompt.includes(sintomaInicial));
    assert.ok(prompt.includes(medicacionActual));
    if (resumen) assert.ok(prompt.includes(resumen));
  }
});

test('se conservan todos los relatos, la alerta prioritaria, las instrucciones de seguridad y la decisión de alerta', async () => {
  const alerta = { accion: 'alerta_medica', motivo: 'Señal de prueba', progreso: 27, seccion_item: 's11_cansancio_despertar',
    valor_reportado: 3, instruccion: 'Instrucción simulada', mensaje_urgencias: 'Texto simulado', banderas_rojas: ['Bandera de prueba'] };
  const agente = orquestador(alerta);
  const historialReciente = Array.from({ length: 12 }, (_, n) => ({ rol: 'usuario', texto: 'Relato ' + n + ' con dudas y negaciones.\nSegunda línea' }));
  const relatoAlerta = 'Alarma "especial" en una aclaración';
  const h = harness({ agent: (p, turno, opts) => agente.agent({ ...p, relatoAlerta, historialReciente }, turno, opts) });
  assert.equal((await h.send()).statusCode, 200);
  const prompt = agente.llamadas[0].inputText;
  assert.ok(prompt.includes(JSON.stringify(historialReciente)));
  assert.ok(prompt.includes(JSON.stringify(relatoAlerta)));
  for (const campo of ['alerta_medica', 'mensaje_urgencias', 'banderas_rojas', 'flags_a_vigilar']) assert.ok(prompt.includes(campo));
  assert.equal(h.last.fase2Estado, 'alerta');
  assert.deepEqual(h.last.decision, alerta);
  assert.equal(h.doc.alertaMedica.mensajeUrgencias, alerta.mensaje_urgencias);
});

test('la salida breve no recorta la síntesis S37 ni evita corregir un informe sin preguntas para el médico', async () => {
  const agente = orquestador({ ...informe, preguntas_medico: [] }, informe, informe);
  const h = harness({ agent: agente.agent });
  assert.equal((await h.send()).statusCode, 200);
  assert.equal(h.agentCalls, 2);
  assert.ok(h.agentInputs[1].errorDecision);
  assert.ok(agente.llamadas[1].inputText.includes(h.agentInputs[1].errorDecision));
  assert.deepEqual(h.last.decision, informe);
  assert.deepEqual(h.doc.preguntasSugeridasMedico, informe.preguntas_medico);
  const sintesis = await agente.servicio.generarSintesis({ s11_nivel_estres: 0 }, h.agentInputs[0].scores, 'Ejemplo', 'No registrada');
  assert.deepEqual(structuredClone(sintesis), informe);
  for (const { inputText } of agente.llamadas) {
    for (const campo of ['generar_s37', 'preguntas_medico', 'disfunciones_probables', 'disfunciones_a_descartar_con_paraclinicos',
      'banderas_rojas', 'orden_abordaje', 'nota_medico']) assert.ok(inputText.includes(campo), campo);
  }
});

const tarjeta = {
  version: 1, titulo: 'Motivo de prueba', resumen: 'Descripción de prueba.',
  etiquetas: [{ tipo: 'duracion', valor: '2 días' }],
  gruposPreguntas: [
    { titulo: 'Inicio', descripcion: 'Circunstancias', preguntas: ['¿Cómo apareció?'] },
    { titulo: 'Rutina', descripcion: 'Actividad diaria', preguntas: ['¿Cómo afecta tu rutina?', '¿Cómo apareció?'] },
  ],
};

test('S37 guarda la tarjeta y deriva las preguntas en una sola invocación', async () => {
  const agente = orquestador({ ...informe, preguntas_medico: undefined, sintesisCaso: tarjeta });
  const h = harness({ agent: agente.agent });
  await h.send();
  assert.equal(agente.llamadas.length, 1);
  assert.match(agente.llamadas[0].inputText, /sintesisCaso.*gruposPreguntas/);
  const esperada = structuredClone(tarjeta);
  esperada.gruposPreguntas[1].preguntas.pop();
  assert.deepEqual(h.doc.sintesisCaso, esperada);
  assert.deepEqual(h.doc.preguntasSugeridasMedico, ['¿Cómo apareció?', '¿Cómo afecta tu rutina?']);
  await h.send({accion:'confirmar', mensajeUsuario:'Sí'});
  assert.deepEqual(h.doc.sintesisCaso, esperada);
  assert.equal(agente.llamadas.length, 1);
});

test('Una aclaración invalida la tarjeta y la regeneración antigua no la recupera', async () => {
  const h = harness({ decisions: [{...informe, sintesisCaso: tarjeta}, informe] });
  await h.send();
  assert.ok(h.doc.sintesisCaso);
  await h.send({accion:'aclarar',mensajeUsuario:'Comenzó ayer'});
  assert.equal(h.doc.sintesisCaso, undefined);
  await h.send({accion:'continuar'});
  assert.equal(h.doc.sintesisCaso, undefined);
  assert.deepEqual(h.doc.preguntasSugeridasMedico, informe.preguntas_medico);
});

test('S37 descarta tarjetas inválidas y mantiene las preguntas válidas', () => {
  for (const cambio of [{version:2}, {titulo:''}, {resumen:'x'.repeat(601)}, {etiquetas:[null]},
    {etiquetas:Array(6).fill(tarjeta.etiquetas[0])}, {gruposPreguntas:[]}, {gruposPreguntas:[null]}]) {
    const resultado = flow.validarDecisionFase2({...informe, sintesisCaso:{...tarjeta,...cambio}});
    assert.equal(resultado.sintesisCaso, undefined);
    assert.deepEqual(structuredClone(resultado.preguntas_medico), informe.preguntas_medico);
  }
  assert.throws(() => flow.validarDecisionFase2({...informe, preguntas_medico:undefined,
    sintesisCaso:{...tarjeta, gruposPreguntas:[{...tarjeta.gruposPreguntas[0], preguntas:Array(9).fill('¿Qué pasó?')}]}}), /preguntas_medico/);
});

test('Una descripción de 161 caracteres conserva el grupo completo sin truncar la tarjeta', () => {
  const sintesisCaso = structuredClone(tarjeta);
  sintesisCaso.gruposPreguntas[0].descripcion = 'a'.repeat(161);
  const resultado = flow.validarDecisionFase2({...informe, preguntas_medico: undefined, sintesisCaso});
  assert.equal(resultado.sintesisCaso.gruposPreguntas[0].descripcion, sintesisCaso.gruposPreguntas[0].descripcion);
  sintesisCaso.gruposPreguntas[0].descripcion = 'a'.repeat(241);
  assert.equal(flow.validarDecisionFase2({...informe, sintesisCaso}).sintesisCaso, undefined);
});
