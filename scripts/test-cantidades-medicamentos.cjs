const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./antecedentes-harness.cjs');
const cantidades = load('src/utils/cantidadesMedicamentos.ts');

test('cantidades habladas y decimales se comparan sin convertir unidades', () => {
  for (const [texto, esperado] of [
    ['quinientos miligramos', '500mg'], ['diez miligramos', '10mg'], ['mil doscientos cincuenta microgramos', '1250mcg'],
    ['cero coma cinco miligramos', '0.5mg'], ['cero coma cero cinco miligramos', '0.05mg'], ['dos punto veinticinco miligramos', '2.25mg'],
    ['uno coma dos cinco miligramos', '1.25mg'], ['quinientas unidades internacionales', '500ui'],
    ['200 mg / 5 ml', '200mg/5ml'], ['doscientos miligramos por cinco mililitros', '200mg/5ml'],
    ['dos millones de unidades internacionales', '2000000ui'], ['500mg', '500mg'], ['0,5 mg', '0.5mg'],
    ['medio miligramo', '0.5mg'], ['dos y medio miligramos', '2.5mg'], ['cero coma nueve por ciento', '0.9%'],
  ]) assert.deepEqual([...cantidades.concentracionesExpresadas(texto)], [esperado], texto);
});

test('una cantidad sin unidad no se completa y números mal formados no se concatenan', () => {
  assert.deepEqual([...cantidades.numerosExpresados('Dice quinientos.')], ['500']);
  for (const texto of ['quinientos', 'quinientos cien miligramos', 'diez veinte mg', 'mil mil mg', 'quinientos tabletas'])
    assert.deepEqual([...cantidades.concentracionesExpresadas(texto)], [], texto);
  assert.deepEqual([...cantidades.concentracionesExpresadas('10 ml')], ['10ml']);
  assert.notDeepEqual([...cantidades.concentracionesExpresadas('10 mg')], [...cantidades.concentracionesExpresadas('10 mcg')]);
  assert.deepEqual([...cantidades.numerosExpresados('10 veinte')], []);
});
