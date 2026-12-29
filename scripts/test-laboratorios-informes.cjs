require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { contextoLaboratorios, conLaboratorios } = require('../src/services/paraclinicos/laboratoriosInformes');
const { contextoClinicoFase2 } = require('../src/services/ai/fase2Flow');
const model = require('../src/models/Paraclinico').default;
const datos = { s29_nivel_vitamina_d:'no_se', s31_perfil_lipidico:['no_conozco'],
  examenes_paraclinicos:[{paraclinicoId:'uno'}, {paraclinicoId:'otro'}] };
const prueba = {nombre:'VITAMINA D',valor:'25,5',unidad:'ng/mL',referencia:'20-50',evidencia:'privado'};
const doc = {_id:'uno',fecha:new Date(),ocrValores:[prueba],lecturaFase2:{posibleCritico:true,
  valores:[prueba,{nombre:'Colesterol',valor:'160'}]},urlArchivo:'privado'};
const c = contextoLaboratorios([doc,doc],datos);
assert.equal(c.laboratoriosBD.informes.length,1);
assert.equal(c.laboratoriosBD.informes[0].valores.length,2);
assert.equal(c.laboratoriosBD.informes[0].posibleCritico,true);
assert.equal(c.laboratoriosBD.informes[0].valores[0].referencia,'20-50');
assert(!JSON.stringify(c).includes('privado'));
assert.deepEqual(c.examenes_paraclinicos,[{paraclinicoId:'otro'}]);
assert.equal(datos.examenes_paraclinicos.length,2);
assert.equal(contextoClinicoFase2(c).resultadosDesconocidos,undefined);
assert.equal(contextoClinicoFase2(datos).resultadosDesconocidos.length,2);
assert.match(contextoLaboratorios([doc],{s35_tratamiento:['levotiroxina'],s06_toma_medicamentos:'no'}).laboratoriosBD.discrepanciaMedicacion,/NO CONFIRMADO/);
assert(!c.laboratoriosBD.discrepanciaMedicacion);
assert.deepEqual(contextoLaboratorios([],{...datos,laboratoriosBD:'falso'}),datos);
assert.equal(contextoLaboratorios([{...doc,lecturaFase2:null,ocrValores:Array(241).fill(prueba)}],{}).laboratoriosBD.parcial,true);
const id='a'.repeat(24);
model.find = filter => {
  assert.equal(filter.pacienteId,id);
  assert.equal(filter.tipoDocumento,'laboratorio');
  assert.equal(filter.ocrEstado,'listo');
  assert(!filter.estadoVerificacion.$in.includes('pendiente'));
  assert(filter.fase2Hash.$not.test('externo-abc'));
  return {select(){return this},sort(){return this},lean(){return [doc]}};
};
(async()=>{
  await assert.rejects(conLaboratorios('',{}));
  assert.deepEqual(await conLaboratorios(id,datos),c);
  console.log('OK laboratorios para informes');
})().catch(e=>{console.error(e);process.exitCode=1});
