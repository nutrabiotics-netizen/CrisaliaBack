const { load, semantic, errors } = require('./antecedentes-harness.cjs');
const familia = load('src/services/ai/antecedentesFamiliaConversacion.ts', {
  crypto: require('node:crypto'), jsonwebtoken: require('jsonwebtoken'), '../../utils/errors': errors, './antecedentesCIE10': semantic,
});
const opciones = familia.opcionesFamilia(require('../src/data/anamnesis_sections/s01.json').questions.find(q => q.id === 's01_enfermedades_familia'));
const contexto = { pacienteId: 'synthetic-patient', interrogatorioId: 'a'.repeat(24), questionId: 's01_enfermedades_familia', version: 21, generacion: 0 };
const clasificacion = (clave, texto, fuente = 0) => ({ accion: 'registrar', registros: [{ clave, fragmentos: [{ fuente, texto }] }], quitar: [] });
const interpretar = async ({ texto, aclaraciones }) => ({ registro: { estado: 'referidas', textoOriginal: texto, aclaraciones,
  enfermedades: [{ codigo: null, nombre: texto, descripcion: texto, textoOriginal: texto, estadoCodificacion: 'pendiente', requiereRevisionMedica: true }] },
  preguntas: aclaraciones.length ? [] : ['¿La diabetes de tu mamá es tipo 1, tipo 2 o no lo sabes?'] });
const voz = load('src/services/paciente/interrogatorioVozFlow.ts', { crypto: require('node:crypto'), '../../utils/errors': errors,
  './preguntasRDAFlow': load('src/services/paciente/preguntasRDAFlow.ts', { '../../data/rda_questions.json': require('../src/data/rda_questions.json') }), '../ai/antecedentesFamiliaConversacion': familia,
  '../ai/medicamentosConversacion': require('./antecedentes-harness.cjs').medicamentosConversacion });
module.exports = { familia, opciones, contexto, clasificacion, interpretar, snapshot: voz.snapshotInterrogatorioVoz };
