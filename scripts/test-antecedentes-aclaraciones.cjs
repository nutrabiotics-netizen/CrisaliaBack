// Catálogo, validación y comprobantes reales. Las salidas del modelo son datos de prueba locales.
const test = require('node:test');
const assert = require('node:assert/strict');
const { semantic, load, errors } = require('./antecedentes-harness.cjs');
const { familia, opciones, contexto, clasificacion } = require('./familia-conversacion-harness.cjs');

const aviso = '¿Te han dicho que tienes sobrepeso u obesidad? El sobrepeso es un grado menor que la obesidad y no aparece como tal en los candidatos disponibles.';
const interno = /candidat|catálogo|CIE[- ]?10|c[oó]digo|obesidad|grado menor/i;
const aclaracion = '¿Recuerdas cómo se llama la enfermedad del corazón?';
const relato = ambito => ambito === 'personal'
  ? 'Me han dicho que tengo sobrepeso, únicamente'
  : 'Me han dicho que mi mamá tiene sobrepeso, únicamente';
const peso = {
  evidencias: [{ fuente: 0, texto: 'sobrepeso' }], clara: true,
  busquedas: ['sobrepeso'], referenciasCIE10: ['E66'],
};
const duda = {
  evidencias: [{ fuente: 0, texto: 'algo del corazón' }], clara: false,
  busquedas: [], referenciasCIE10: [], datoPendiente: 'nombre', pregunta: aclaracion,
};
const migraña = {
  evidencia: 'migraña sin aura', clara: true, busquedas: ['migraña sin aura'], referenciasCIE10: ['G43'],
};

function proveedor(menciones, seleccion = {}) {
  return async (_prompt, datos) => {
    if (datos.recuperar) return { recuperaciones: datos.recuperar.map(({ indice }) =>
      ({ indice, busquedas: [], referenciasCIE10: [] })) };
    if (!datos.menciones) return { estado: 'referidas', menciones: structuredClone(menciones) };
    return { elecciones: datos.menciones.map(({ indice, candidatos }) => {
      // Incluso una sugerencia de confianza alta debe estar respaldada por lo dicho.
      const codigo = seleccion[indice];
      return codigo && candidatos.some(c => c.codigo === codigo)
        ? { indice, codigo, confianza: 'alta' }
        : { indice, codigo: null, confianza: 'dudosa', pregunta: aviso };
    }) };
  };
}

function comprobarPendiente(registro) {
  assert.equal(registro.estado, 'referidas');
  assert.equal(registro.enfermedades.length, 1);
  const [entrada] = registro.enfermedades;
  assert.equal(entrada.codigo, null);
  assert.equal(entrada.estadoCodificacion, 'pendiente');
  assert.equal(entrada.requiereRevisionMedica, true);
  assert.match(entrada.textoOriginal, /sobrepeso/i);
  assert.doesNotMatch(entrada.nombre + ' ' + entrada.descripcion, interno);
  assert.ok(semantic.esAntecedenteReferido(registro));
}

for (const ambito of ['personal', 'familiar']) {
  const texto = relato(ambito);
  test(ambito + ' conserva sobrepeso sin pedir otro diagnóstico aunque falle la asignación de código', async () => {
    const r = await semantic.interpretarAntecedente({ ambito, texto, aclaraciones: [] }, proveedor([peso]));
    assert.equal(r.preguntas.length, 0);
    assert.equal(r.registro.textoOriginal, texto);
    comprobarPendiente(r.registro);
  });

  test(ambito + ' permite continuar tras aclarar «Sobrepeso» y entrega el comprobante sin repetir la pregunta', async () => {
    const familiar = ambito === 'familiar';
    const questionId = familiar ? 's01_enfermedades_familia' : 's05_dx_metabolicas';
    const doc = { estado: 'en_proceso', fase1: { preguntaId: questionId, confirmada: false },
      fase2: { preguntaId: questionId, estado: 'preguntando' } };
    const sugerencia = proveedor([{ ...peso, evidencias: [...peso.evidencias, { fuente: 1, texto: 'Sobrepeso' }] }]);
    const controller = load('src/controllers/paciente/antecedentesController.ts', {
      '../../models/Interrogatorio': { findOne: () => ({ select: () => ({ lean: async () => doc }) }) },
      '../../utils/errors': errors, '../../services/ai/antecedentesFamiliaConversacion': familia,
      '../../services/ai/anamnesisOrchestratorService': { cargarSecciones: () => ({ s01: require('../src/data/anamnesis_sections/s01.json') }) },
      '../../services/ai/antecedentesCIE10': { ...semantic, interpretarAntecedente: input => {
        assert.equal(input.ambito, ambito);
        return semantic.interpretarAntecedente(input, sugerencia);
      } },
    });
    const body = { interrogatorioId: contexto.interrogatorioId, questionId, texto, aclaraciones: ['Sobrepeso'],
      ...(familiar && { parentescoCodigo: '01', familiarId: 'madre' }) };
    const res = { code: 200, status(status) { this.code = status; return this; }, setHeader() {}, json(data) { this.body = data; } };
    await controller.interpretarAntecedentes({ userId: contexto.pacienteId, body }, res);
    assert.equal(res.code, 200);
    const data = res.body.data;
    assert.equal(data.preguntas.length, 0);
    assert.ok(data.comprobante);
    const { pacienteId, interrogatorioId, generacion } = contexto;
    const firmado = semantic.leerSugerencia(data.comprobante, {
      pacienteId, interrogatorioId, generacion, questionId, referencia: familiar ? '01:madre' : 'paciente',
    });
    assert.equal(firmado.textoOriginal, texto);
    assert.deepEqual(Array.from(firmado.aclaraciones), ['Sobrepeso']);
    comprobarPendiente(firmado);
    assert.match(firmado.enfermedades[0].textoOriginal, /^sobrepeso$/i);
  });

  for (const codigo of ['E669', 'P081']) {
    test(ambito + ' impide sustituir sobrepeso por ' + codigo + ' incluso ante una sugerencia de confianza alta', async () => {
      const r = await semantic.interpretarAntecedente({ ambito, texto, aclaraciones: ['Sobrepeso'] },
        proveedor([peso], { 0: codigo }));
      comprobarPendiente(r.registro);
      assert.equal(r.preguntas.length, 0);
    });
  }

  test(ambito + ' no expone al paciente mensajes del catálogo devueltos por el extractor', async () => {
    const r = await semantic.interpretarAntecedente({ ambito, texto, aclaraciones: ['Sobrepeso'] },
      proveedor([{ ...peso, clara: false, pregunta: aviso }]));
    assert.doesNotMatch(r.preguntas.join(' '), interno);
    assert.equal(r.preguntas.length, 0);
    comprobarPendiente(r.registro);
  });

  test(ambito + ' conserva un código válido y solo aclara la mención ambigua de un relato mixto', async () => {
    const mixto = (ambito === 'personal' ? 'Tengo' : 'Mi mamá tiene') + ' sobrepeso, migraña sin aura y algo del corazón';
    const r = await semantic.interpretarAntecedente({ ambito, texto: mixto, aclaraciones: ['Sobrepeso'] },
      proveedor([peso, migraña, duda], { 0: 'E669', 1: 'G430' }));
    assert.equal(r.registro.textoOriginal, mixto);
    assert.deepEqual(Array.from(r.registro.enfermedades, e => [e.textoOriginal, e.codigo]), [
      ['sobrepeso', null], ['migraña sin aura', 'G430'], ['algo del corazón', null],
    ]);
    assert.equal(r.preguntas.length, 1);
    assert.match(r.preguntas[0], /nombre|llama|corazón/i);
    assert.doesNotMatch(r.preguntas[0], /sobrepeso|migraña/i);
    assert.doesNotMatch(r.preguntas[0], interno);
  });

  test(ambito + ' no solicita aclaraciones por falta de equivalencia de cualquier mención clara', async () => {
    const r = await semantic.interpretarAntecedente({ ambito, texto: 'Migraña sin aura', aclaraciones: [] },
      proveedor([migraña]));
    assert.equal(r.preguntas.length, 0);
    assert.equal(r.registro.enfermedades[0].codigo, null);
    assert.equal(r.registro.enfermedades[0].textoOriginal, migraña.evidencia);
  });
}

for (const [datoPendiente, texto, tema] of [
  ['nombre', 'algo del corazón', /nombre|llama|diagn[oó]st/i],
  ['tipo', 'diabetes', /tipo|clase/i],
  ['zona', 'una lesión', /zona|parte|dónde|lugar/i],
  ['confirmacion', 'creo que era asma', /confirm|diagn[oó]st|dijeron|segur/i],
]) {
  test('una duda de ' + datoPendiente + ' origina una pregunta neutral, sin indicaciones del modelo', async () => {
    const r = await semantic.interpretarAntecedente({ ambito: 'personal', texto, aclaraciones: [] },
      proveedor([{ ...duda, evidencias: [{ fuente: 0, texto }], datoPendiente,
        pregunta: '¿Podría ser obesidad? Ninguna opción aparece en los candidatos disponibles del catálogo CIE-10.' }]));
    assert.equal(r.preguntas.length, 1);
    assert.match(r.preguntas[0], tema);
    assert.doesNotMatch(r.preguntas[0], interno);
    assert.equal(r.registro.enfermedades[0].codigo, null);
  });
}

test('el relato de otro diagnóstico explícito conserva su código válido', async () => {
  const entrada = { ambito: 'personal', texto: 'Me diagnosticaron obesidad', aclaraciones: [] };
  const r = await semantic.interpretarAntecedente(entrada, proveedor([{
    evidencia: 'obesidad', clara: true, busquedas: ['obesidad'], referenciasCIE10: ['E66'],
  }], { 0: 'E669' }));
  assert.equal(r.registro.enfermedades[0].codigo, 'E669');
  assert.equal(r.preguntas.length, 0);
});

test('«sobrepeso, no obesidad» conserva la negación y nunca codifica la enfermedad negada', async () => {
  const texto = 'Me indicaron sobrepeso, no obesidad';
  const r = await semantic.interpretarAntecedente({ ambito: 'personal', texto, aclaraciones: [] },
    proveedor([{ ...peso, evidencias: [{ fuente: 0, texto }] }], { 0: 'E669' }));
  assert.equal(r.preguntas.length, 0);
  assert.equal(r.registro.textoOriginal, texto);
  assert.equal(r.registro.enfermedades.length, 1);
  const [entrada] = r.registro.enfermedades;
  assert.equal(entrada.codigo, null);
  assert.equal(entrada.textoOriginal, texto);
  assert.equal(entrada.estadoCodificacion, 'pendiente');
});

test('sobrepeso al nacer declarado explícitamente permite la sugerencia perinatal del catálogo', async () => {
  const texto = 'Me dijeron que al nacer tenía sobrepeso para mi edad gestacional';
  const r = await semantic.interpretarAntecedente({ ambito: 'personal', texto, aclaraciones: [] },
    proveedor([{ evidencia: texto, clara: true, busquedas: ['sobrepeso al nacer'], referenciasCIE10: ['P08'] }], { 0: 'P081' }));
  assert.equal(r.preguntas.length, 0);
  assert.equal(r.registro.enfermedades[0].codigo, 'P081');
  assert.equal(r.registro.enfermedades[0].estadoCodificacion, 'sugerida');
});

test('una corrección explícita a obesidad se respeta sin borrar la primera respuesta', async () => {
  const texto = 'sobrepeso';
  const aclaraciones = ['es obesidad'];
  const r = await semantic.interpretarAntecedente({ ambito: 'personal', texto, aclaraciones }, proveedor([{
    // La fuente más reciente prevalece aunque el proveedor entregue las citas en otro orden.
    ...peso, busquedas: ['obesidad'], evidencias: [{ fuente: 1, texto: aclaraciones[0] }, { fuente: 0, texto }],
  }], { 0: 'E669' }));
  assert.equal(r.preguntas.length, 0);
  assert.equal(r.registro.textoOriginal, texto);
  assert.deepEqual(Array.from(r.registro.aclaraciones), aclaraciones);
  assert.equal(r.registro.enfermedades.length, 1);
  assert.equal(r.registro.enfermedades[0].codigo, 'E669');
});

test('la duda explícita entre dos diagnósticos da lugar a una pregunta sin sugerir alternativas', async () => {
  const texto = 'No recuerdo si era sobrepeso u obesidad';
  const r = await semantic.interpretarAntecedente({ ambito: 'personal', texto, aclaraciones: [] }, proveedor([{
    ...peso, evidencias: [{ fuente: 0, texto }], clara: false, datoPendiente: 'confirmacion', pregunta: aviso,
  }]));
  assert.equal(r.preguntas.length, 1);
  assert.match(r.preguntas[0], /confirm|diagn[oó]st|dijeron|segur/i);
  assert.doesNotMatch(r.preguntas[0], interno);
  assert.equal(r.registro.enfermedades[0].codigo, null);
  assert.equal(r.registro.textoOriginal, texto);
});

test('«sobre-peso» conserva la ortografía referida sin sustituirla por un código ajeno', async () => {
  const texto = 'sobre-peso';
  const r = await semantic.interpretarAntecedente({ ambito: 'personal', texto, aclaraciones: [] },
    proveedor([{ ...peso, evidencias: [{ fuente: 0, texto }] }], { 0: 'E669' }));
  assert.equal(r.preguntas.length, 0);
  assert.equal(r.registro.enfermedades[0].codigo, null);
  assert.equal(r.registro.enfermedades[0].textoOriginal, texto);
});

test('el recorte de una palabra no puede sustituir lo referido por otro diagnóstico', async () => {
  const texto = 'Me han hablado de sobrepeso';
  const resultado = await semantic.interpretarAntecedente({ texto, ambito: 'personal', aclaraciones: [] },
    proveedor([{ ...peso, evidencias: [{ fuente: 0, texto: 'peso' }] }], { 0: 'E669' }));
  comprobarPendiente(resultado.registro);
  assert.equal(resultado.preguntas.length, 0);
});

test('negar el contexto perinatal no habilita la codificación de recién nacido', async () => {
  const texto = 'Tengo sobrepeso, no al nacer';
  const resultado = await semantic.interpretarAntecedente({ texto, ambito: 'personal', aclaraciones: [] },
    proveedor([{ ...peso, evidencias: [{ fuente: 0, texto }] }], { 0: 'P080' }));
  comprobarPendiente(resultado.registro);
  assert.equal(resultado.preguntas.length, 0);
});

test('si la aclaración solo repite la misma mención ambigua permite continuar sin codificar', async () => {
  const resultado = await semantic.interpretarAntecedente({
    texto: 'Tengo algo del corazón', ambito: 'personal', aclaraciones: ['Algo del corazón.'],
  }, proveedor([duda]));
  assert.equal(resultado.preguntas.length, 0);
  assert.equal(resultado.registro.enfermedades[0].estadoCodificacion, 'pendiente');
  assert.equal(resultado.registro.enfermedades[0].codigo, null);
});

test('la conversación familiar de voz puede continuar sin sugerir otro diagnóstico ni exponer detalles internos', async () => {
  const texto = 'Mi mamá tiene sobrepeso';
  const r = await familia.conversarFamilia({ contexto, opciones, texto }, async () => clasificacion('madre', texto),
    input => semantic.interpretarAntecedente(input, proveedor([peso])));
  assert.equal(r.familiares[0].familiarId, 'madre');
  assert.equal(r.listo, true);
  assert.doesNotMatch(r.pregunta, interno);
  assert.ok(r.familiares[0].resultado.comprobante);
  comprobarPendiente(r.familiares[0].resultado.registro);
});
