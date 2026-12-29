// Controladores y procesador reales. Persistencia y citas en memoria. Solo --bedrock llama a AWS.
require('ts-node/register/transpile-only');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {harness,informe}=require('./test-fase2.cjs');
const servicio=require('../src/services/paraclinicos/resumenMedico');
const real=servicio.resumirParaclinico;
const id='b'.repeat(24), otro='c'.repeat(24), externo='d'.repeat(24);
const lectura={valores:[{nombre:'Hemoglobina',valor:'11.2',unidad:'g/dL',referencia:'12 - 16'}],hallazgos:['Hemoglobina']};
const mock=(nombre,valor)=>{
  const ruta=require.resolve('../src/models/'+nombre);
  require.cache[ruta]={id:ruta,loaded:true,exports:valor};
};
let h,docs,registro;
const q=valor=>({select:()=>({lean:async()=>structuredClone(valor)})});
const coincide=(doc,f)=>doc && (!f.pacienteId || doc.pacienteId===f.pacienteId) && doc.estadoVerificacion!==f.estadoVerificacion.$ne && doc.ocrEstado===f.ocrEstado;
mock('Cita',{exists:async f=>f.medicoId==='tratante'&&f.pacienteId===registro.pacienteId});
mock('Paraclinico',{
  find:f=>q(docs.filter(d=>f._id.$in.includes(d._id)&&coincide(d,f))),
  findOne:f=>q(docs.find(d=>d._id===f._id&&coincide(d,f))),
  updateOne:async(f,u)=>{
    const d=docs.find(d=>d._id===f._id&&coincide(d,f));
    if(d)Object.assign(d,u.$set);
    return {matchedCount:d?1:0};
  }
});
mock('Interrogatorio',{
  findOne:f=>q(f._id===registro._id&&f.pacienteId===registro.pacienteId?registro:null),
  findOneAndUpdate:(f,u)=>{
    const t=registro.resumenesFase2;
    if(!t||registro.estado!==f.estado||registro.fase2.estado!==f['fase2.estado']||
      !f['resumenesFase2.estado'].$in.includes(t.estado)||t.disponibleEn>f['resumenesFase2.disponibleEn'].$lte)return q(null);
    for(const [k,v] of Object.entries(u.$set))t[k.split('.')[1]]=v;
    t.intentos+=u.$inc['resumenesFase2.intentos'];
    return q(registro);
  },
  updateOne:async(f,u)=>{
    if(registro.resumenesFase2.token===f['resumenesFase2.token']) Object.assign(registro,u.$set);
  }
});
const {procesarResumenesFase2:procesar}=require('../src/services/jobs/resumenesFase2Job');
const {resumenParaclinicoMedico}=require('../src/controllers/medico/paraclinicosController');
async function abrir(docId=id){
  const res={status(c){this.code=c;return this},json(r){this.body=r}};
  await resumenParaclinicoMedico({params:{id:docId,entrevista:registro._id},userId:'tratante'},res);
  return res.code||res.body.data.texto;
}
async function confirmar(ids=[id]){
  const doc=harness().doc;
  doc.respuestas={...doc.respuestas,s14_c_cansancio:2,examenes_paraclinicos:ids.map(paraclinicoId=>({paraclinicoId}))};
  h=harness({doc,decisions:[informe]});
  registro=h.doc;
  docs=[id,otro,externo].map(_id=>({_id,pacienteId:registro.pacienteId,estadoVerificacion:_id===externo?'pendiente':'verificado',ocrEstado:'listo',lecturaFase2:lectura}));
  await h.send();registro=h.doc;assert.equal(registro.fase2.estado,'resumen');
  assert.equal(registro.resumenesFase2,undefined);
  await h.send({accion:'confirmar',mensajeUsuario:'Sí'});
  registro=h.doc;
  assert.equal(registro.estado,'completado');assert.equal(h.last.progreso,100);
}
test('Sin exámenes no hay trabajo',async()=>{
  await confirmar([]);assert.equal(registro.resumenesFase2,undefined);
});
test('Confirmar encola una vez y la apertura reutiliza el resumen automático',async()=>{
  let llamadas=0;
  servicio.resumirParaclinico=async entrada=>{llamadas++;return process.argv.includes('--bedrock')?real(entrada):'Resumen de prueba';};
  await confirmar([id,externo]);
  assert.equal(llamadas,0);assert.equal(registro.resumenesFase2.estado,'pendiente');
  await procesar();
  assert.equal(registro.resumenesFase2.estado,'completado');
  const texto=docs[0].resumenMedico.texto;
  if(process.argv.includes('--bedrock'))assert.match(texto,/11[.,]2/);
  assert.equal(await abrir(),texto);assert.equal(llamadas,1);
  assert.equal(docs[1].resumenMedico,undefined);assert.equal(await abrir(externo),404);
  const repetida=harness({doc:registro});
  await repetida.send({accion:'confirmar',mensajeUsuario:'Sí'});registro=repetida.doc;await procesar();
  assert.equal(registro.resumenesFase2.estado,'completado');
  assert.equal(llamadas,1);
  servicio.resumirParaclinico=async()=> 'Nuevo';
  assert.equal(await abrir(otro),'Nuevo');
});
test('Fallo parcial, tres intentos y respaldo médico sin repetir el documento correcto',async()=>{
  await confirmar([id,otro]);
  let n=0;
  servicio.resumirParaclinico=async()=>{if(++n!==2)throw Error('Bedrock no disponible');return 'Segundo';};
  for(let i=1;i<=3;i++){
    await procesar();
    assert.equal(registro.resumenesFase2.estado,i===3?'error':'pendiente');
    if(i<3)registro.resumenesFase2.disponibleEn=new Date(0);
  }
  assert.equal(n,4);assert.equal(await abrir(otro),'Segundo');
  assert.equal(registro.fase2.estado,'confirmada');
  servicio.resumirParaclinico=async()=> 'Recuperado';
  assert.equal(await abrir(),'Recuperado');assert.equal(docs[0].resumenMedico.texto,'Recuperado');
});
test('Una reserva vencida se recupera y el médico comparte la generación en curso',async()=>{
  await confirmar();
  Object.assign(registro.resumenesFase2,{estado:'procesando',disponibleEn:new Date(0),token:'anterior'});
  let n=0,terminar;
  servicio.resumirParaclinico=()=>{n++;return new Promise(resolve=>{terminar=resolve;});};
  const trabajo=procesar();
  await new Promise(r=>setImmediate(r));
  const vista=abrir();
  await new Promise(r=>setImmediate(r));
  assert.equal(n,1);terminar('Compartido');await trabajo;
  assert.equal(await vista,'Compartido');assert.equal(registro.resumenesFase2.estado,'completado');
});
