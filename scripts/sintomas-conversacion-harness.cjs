const { load, errors } = require('./antecedentes-harness.cjs');
const servicio = load('src/services/ai/sintomasConversacion.ts', {
  './antecedentesCIE10': { consultarJSON: () => { throw Error('Network forbidden'); } }, '../../utils/errors': errors,
});
const columnas = require('../src/data/anamnesis_sections/s03.json').questions.find(q => q.id === 's03_sintomas_tabla').columns;
const decision = (extra = {}) => ({ accion: 'aportar', evidenciaAccion: '', cambios: [], eliminar: [], noRecuerdaMas: false,
  aclaracion: '', alertaUrgente: false, alertaPresencial: false, ...extra });
const campos = values => Object.fromEntries(Object.entries(values).map(([i, v]) => [columnas[Number(i)], v]));
module.exports = { ...servicio, columnas, decision, campos };
