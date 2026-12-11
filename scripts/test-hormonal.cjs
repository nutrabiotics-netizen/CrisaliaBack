// Código real, transporte y almacenamiento simulados; no lee credenciales ni invoca servicios externos.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { load, harness: fase2Harness, informe } = require('./test-fase2.cjs');
const { harness: fase1Harness, complete, accepted } = require('./test-fase1.cjs');
const flow = load('src/services/ai/hormonalFlow.ts', { crypto });
const resultado = {
  preconsulta: { resumen: 'Resumen hormonal sintético', hallazgos: [{ nombre: 'Hallazgo', interpretacion: 'Hipótesis', evidencia: ['Dato referido'], certeza: 'baja' }],
    preguntasMedico: ['Pregunta sintética'], estudiosSugeridos: [], alertas: [] },
  pronostico: { resumen: 'Pronóstico sintético', ejes: [
    { nombre: 'Eje A', puntaje: 7.5, clasificacion: 'Alta', factores: ['Dato'], acciones: ['Valorar'], evolucionEsperada: 'Depende de la valoración' },
    { nombre: 'Eje B', puntaje: null, clasificacion: 'Información insuficiente', factores: [], acciones: [], evolucionEsperada: 'No estimable' },
  ], limitaciones: ['Sin exámenes confirmatorios'] },
};
const clone = x => structuredClone(x);
const value = (o, key) => key.split('.').reduce((r, k) => r?.[k], o);
function matches(o, q) {
  return Object.entries(q).every(([k,v]) => {
    if(k === '$or') return v.some(sub=>matches(o,sub));
    const a=value(o,k);
    if(v && typeof v==='object' && !(v instanceof Date)) return Object.entries(v).every(([op,b])=>
      op==='$exists' ? (a!==undefined)===b : op==='$ne' ? a!==b : op==='$lt' ? a<b : op==='$lte' ? a<=b : op==='$gte' ? a>=b : false);
    return a===v;
  });
}
function set(o,key,v,remove=false) {const ks=key.split('.'),last=ks.pop();for(const k of ks)o=o[k]??={};if(remove)delete o[last];else o[last]=clone(v);}
function memory(initial) {
  let doc=clone(initial); const writes=[];
  const update=(q,u)=>{if(!matches(doc,q))return null;writes.push(clone(u));for(const[k,v]of Object.entries(u.$set||{}))set(doc,k,v);
    for(const[k,v]of Object.entries(u.$inc||{}))set(doc,k,(value(doc,k)||0)+v);for(const k of Object.keys(u.$unset||{}))set(doc,k,null,true);return clone(doc);};
  const query=fn=>({select(){return this;},lean:async()=>fn()});
  return {get doc(){return doc;},writes, model:{findById:()=>query(()=>clone(doc)),
    findOneAndUpdate:(q,u)=>query(()=>update(q,u)),updateOne:async(q,u)=>update(q,u),updateMany:async(q,u)=>update(q,u)}};
}
function queued(fase='fase2') {
  const doc={_id:'a'.repeat(24),pacienteId:'b'.repeat(24),fase1:{confirmada:true,version:8},fase2:{estado:'confirmada',version:10,decision:informe},
    fase2Generacion:0,estado:'completado',respuestas:{s01_medicamentos_actuales:{textoOriginal:'Producto sintético'},s11_nivel_estres:3,examenes_paraclinicos:[{valor:7,unidad:'u'}]},
    analisisIA:'GENERAL INTACTO',perfilRadar:{textoAnalisis:'RADAR GENERAL'}};
  for(const[k,v]of Object.entries(flow.prepararAnalisisHormonal(doc,fase,doc.respuestas,10)))set(doc,k,v);
  return doc;
}
function worker(db,generate=async()=>clone(resultado)) {return load('src/services/jobs/analisisHormonalJob.ts',{
  crypto,'../../models/Interrogatorio':db.model,'../ai/hormonalAgentService':{generarAnalisisHormonal:generate},
});}

test('contrato hormonal conserva decimales y datos insuficientes, rechaza salidas incompletas o valores inventados fuera de escala',()=>{
  const r=flow.validarResultadoHormonal(JSON.stringify(resultado));assert.equal(r.pronostico.ejes[0].puntaje,7.5);assert.equal(r.pronostico.ejes[1].puntaje,null);
  for(const bad of [null,{}, {...resultado,preconsulta:{}}, {...resultado,pronostico:{...resultado.pronostico,ejes:[]}}])assert.throws(()=>flow.validarResultadoHormonal(JSON.stringify(bad)));
  for(const puntaje of [-1,11,'7.5',undefined]) {const bad=clone(resultado);bad.pronostico.ejes[0].puntaje=puntaje;assert.throws(()=>flow.validarResultadoHormonal(JSON.stringify(bad)));}
});

test('nombres de productos omiten referencias internas sin alterar dosis, condiciones, evidencia ni puntajes',()=>{
  const input=clone(resultado);
  input.preconsulta.resumen='Valorar Suplemento A (Producto 12 del catálogo) solo si se confirma la deficiencia.';
  input.pronostico.ejes[0].acciones=[
    'Valorar Suplemento A (Producto 12 del catálogo: 25 mg/cápsula), solo tras confirmación; control a los 3 meses.',
    'Producto n.º 14 del catálogo: Suplemento B (2 mg/mL, 30 mL), sujeto a valoración médica.',
    'Conservar vitamina B12, vitamina D3, T3, 0.5 mg y 2-4 semanas.',
  ];
  const esperado=clone(input);
  esperado.preconsulta.resumen='Valorar Suplemento A solo si se confirma la deficiencia.';
  esperado.pronostico.ejes[0].acciones[0]='Valorar Suplemento A (25 mg/cápsula), solo tras confirmación; control a los 3 meses.';
  esperado.pronostico.ejes[0].acciones[1]='Suplemento B (2 mg/mL, 30 mL), sujeto a valoración médica.';
  assert.deepEqual(clone(flow.validarResultadoHormonal(JSON.stringify(input))),esperado);
  assert.deepEqual(clone(flow.validarResultadoHormonal(JSON.stringify(esperado))),esperado);
  const vacio=clone(resultado);vacio.preconsulta.resumen='Producto 12 del catálogo';
  assert.throws(()=>flow.validarResultadoHormonal(JSON.stringify(vacio)));
});

test('llamada usa agente y alias hormonales, preserva estructuras, OCR y aclaraciones; valida ambas salidas',async()=>{
  const calls=[];
  const service=load('src/services/ai/hormonalAgentService.ts',{
    crypto,'./hormonalFlow':flow,'../paciente/conexionOrigen':load('src/services/paciente/conexionOrigen.ts'),
    './hormonalObservability':{crearRegistroHormonal:()=>({iniciar(){},respuesta(){},traza(){},terminar(){},async publicar(){}})},
    '@aws-sdk/client-bedrock-agent-runtime':{InvokeAgentCommand:class{constructor(input){this.input=input;}},BedrockAgentRuntimeClient:class{
      destroy(){} async send(c){calls.push(c.input);return{completion:(async function*(){yield{chunk:{bytes:Buffer.from(JSON.stringify(resultado))}};})()};}
    }},
  });
  const entrada={fase:'fase2',version:10,generacion:0,respuestas:{s01_medicamentos_actuales:{textoOriginal:'MEDICAMENTO_COMPLETO'},
    examenes_paraclinicos:[{nombre:'EXAMEN_OCR',valor:7,unidad:'u'}],aclaraciones_fase2:[{texto:'ACLARACION_COMPLETA'}],rda_discapacidad:{etiqueta:'DATO_RDA'}}};
  const r=await service.generarAnalisisHormonal(entrada,'prueba');assert.equal(r.pronostico.ejes[0].puntaje,7.5);
  assert.equal(calls[0].agentId,'QITS4V0G2P');assert.equal(calls[0].agentAliasId,'4N8YPYYUPP');
  assert.equal(calls[0].enableTrace,true);
  for(const marker of ['MEDICAMENTO_COMPLETO','EXAMEN_OCR','ACLARACION_COMPLETA','DATO_RDA'])assert(calls[0].inputText.includes(marker));
  assert(!calls[0].inputText.includes('[object Object]'));assert(calls[0].inputText.includes('PERMITIR_RECOMENDACIONES_PRODUCTOS: false'));
});

test('fase 1 encola ambos resultados atómicamente al confirmar aunque falle RDA; reintento no duplica',async()=>{
  let fallar=false;const h=fase1Harness({interpret:accepted,guardarRDAInicial:async()=>{if(fallar)throw Error('RDA');return{_id:'rda'};}});
  await complete(h);assert.equal(h.doc.analisisHormonal,undefined);fallar=true;
  const first=await h.send('Sí',{accion:'confirmar'});assert.equal(first.statusCode,503);
  assert.equal(h.doc.analisisHormonal.fase1.estado,'pendiente');const revision=h.doc.analisisHormonal.fase1.revision;
  assert.equal(h.doc.fuentesHormonal.fase1.fase,'fase1');fallar=false;
  assert.equal((await h.send('Sí',first.request)).statusCode,200);assert.equal(h.doc.analisisHormonal.fase1.revision,revision);
});

test('fase 2 encola con síntesis antes de RDA y un reintento confirma sin duplicar; reinicio elimina solo fase 2',async()=>{
  let fallar=false;const doc=fase2Harness().doc;doc.analisisHormonal={fase1:{estado:'completado',revision:'inicial',resultado}};doc.fuentesHormonal={fase1:{fase:'fase1'}};
  const h=fase2Harness({doc,decisions:[informe],guardarAntecedentesPersonalesRDA:async()=>{if(fallar)throw Error('RDA');}});
  await h.send();fallar=true;const r=await h.send({accion:'confirmar',mensajeUsuario:'Sí'});assert.equal(r.statusCode,500);
  const revision=h.doc.analisisHormonal.fase2.revision;assert.equal(h.doc.analisisHormonal.fase2.estado,'pendiente');
  assert.deepEqual(h.doc.fuentesHormonal.fase2.sintesisGeneral,informe);fallar=false;
  const retry=await h.send(r.request);assert.equal(retry.statusCode,200);assert.equal(h.doc.analisisHormonal.fase2.revision,revision);
  await h.reset();assert.equal(h.doc.analisisHormonal.fase2,undefined);assert.equal(h.doc.fuentesHormonal.fase2,undefined);assert.equal(h.doc.analisisHormonal.fase1.revision,'inicial');
});

test('dos workers reservan una vez; guardan ambos resultados sin tocar el análisis general',async()=>{
  const db=memory(queued());let calls=0;const a=worker(db,async()=>{calls++;return clone(resultado);}),b=worker(db,async()=>{calls++;return clone(resultado);});
  await Promise.all([a.procesarSiguienteHormonal('fase2'),b.procesarSiguienteHormonal('fase2')]);
  assert.equal(calls,1);assert.equal(db.doc.analisisHormonal.fase2.estado,'completado');assert.equal(db.doc.analisisIA,'GENERAL INTACTO');assert.equal(db.doc.perfilRadar.textoAnalisis,'RADAR GENERAL');
});

test('un resultado tardío no puede sobrescribir una fase reiniciada o una revisión nueva',async()=>{
  for(const cambio of ['reinicio','revision']){
    const db=memory(queued());let resolver;const pending=new Promise(r=>resolver=r);let avisar;const inicio=new Promise(r=>avisar=r);
    const w=worker(db,async()=>{avisar();return pending;});const running=w.procesarSiguienteHormonal('fase2');await inicio;
    if(cambio==='reinicio'){db.doc.fase2Generacion++;delete db.doc.analisisHormonal.fase2;}
    else db.doc.analisisHormonal.fase2.revision='otra';
    resolver(clone(resultado));await running;assert.equal(db.doc.analisisHormonal.fase2?.resultado,undefined);
  }
});

test('fallos se reintentan con límite; reinicio del servidor recupera reservas vencidas',async()=>{
  const db=memory(queued());const w=worker(db,async()=>{throw Error('Proveedor caído');});
  for(let i=1;i<=3;i++){await w.procesarSiguienteHormonal('fase2');assert.equal(db.doc.analisisHormonal.fase2.intentos,i);if(i<3)db.doc.analisisHormonal.fase2.proximoIntento=new Date(0);}
  assert.equal(db.doc.analisisHormonal.fase2.estado,'error');assert.equal(await w.procesarSiguienteHormonal('fase2'),false);
  const db2=memory(queued());Object.assign(db2.doc.analisisHormonal.fase2,{estado:'procesando',intentos:1,venceEn:new Date(0),token:'muerto'});
  await worker(db2).procesarSiguienteHormonal('fase2');assert.equal(db2.doc.analisisHormonal.fase2.estado,'completado');
  Object.assign(db2.doc.analisisHormonal.fase2,{estado:'procesando',intentos:3,venceEn:new Date(0),token:'muerto'});
  await worker(db2).procesarPendientesHormonales();assert.equal(db2.doc.analisisHormonal.fase2.estado,'error');
});

function retryController(db,permitido){
  const q=v=>({select(){return this;},lean:async()=>v});
  return load('src/controllers/medico/anamnesis/anamnesisController.ts',{
    mongoose:{Types:{ObjectId:class{}}},'../../../models/Interrogatorio':db.model,
    '../../../models/Cita':{findOne:()=>q(permitido?{}:null)},'../../../models/CompartirHistorial':{findOne:()=>q(null)},'../../../models/Paciente':{},
    '../../../utils/errors':require('./antecedentes-harness.cjs').errors,'../../../utils/auditoriaHelper':{registrarAccion:async()=>{}},
  });
}
const response=()=>({statusCode:200,status(v){this.statusCode=v;return this;},json(v){this.body=v;}});
test('reintentar exige vínculo médico y fase confirmada; no duplica trabajo pendiente y conserva snapshot',async()=>{
  const db=memory(queued());const req={userId:'medico',params:{interrogatorioId:db.doc._id},body:{fase:'fase2'}};
  const denied=response();await retryController(db,false).reintentarAnalisisHormonal(req,denied);assert.equal(denied.statusCode,403);assert.equal(db.writes.length,0);
  const initial=db.doc.analisisHormonal.fase2.revision;const ok=response();await retryController(db,true).reintentarAnalisisHormonal(req,ok);assert.equal(ok.statusCode,200);assert.equal(db.doc.analisisHormonal.fase2.revision,initial);
  const snapshot=clone(db.doc.fuentesHormonal.fase2);db.doc.analisisHormonal.fase2.estado='error';db.doc.respuestas={s03_sintoma_principal:'Dato posterior'};
  const retry=response();await retryController(db,true).reintentarAnalisisHormonal(req,retry);assert.equal(retry.statusCode,202);assert.notEqual(db.doc.analisisHormonal.fase2.revision,initial);assert.deepEqual(db.doc.fuentesHormonal.fase2,snapshot);
  db.doc.fase2.estado='preguntando';const invalid=response();await retryController(db,true).reintentarAnalisisHormonal(req,invalid);assert.equal(invalid.statusCode,409);
});

test('snapshot interno se excluye por defecto del modelo y guarda fases por separado',()=>{
  const mongoose=require('mongoose');delete mongoose.models.Interrogatorio;
  const model=load('src/models/Interrogatorio.ts',{mongoose}).default;
  assert.equal(model.schema.path('fuentesHormonal').options.select,false);
  const campos=flow.prepararAnalisisHormonal({},'fase1',{s03_sintoma_principal:'Motivo',s01_contacto_emergencia:'Contacto',s11_nivel_estres:3,historialChat:['interno']},2);
  assert.equal(campos['fuentesHormonal.fase1'].respuestas.s03_sintoma_principal,'Motivo');
  assert.equal(campos['fuentesHormonal.fase1'].respuestas.s11_nivel_estres,undefined);assert.equal(campos['fuentesHormonal.fase1'].respuestas.s01_contacto_emergencia,undefined);
});
