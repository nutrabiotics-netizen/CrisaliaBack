// Interrogatorio, controlador, reserva de trabajo y HTTP reales. Solo memoria y datos ficticios.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const { load, informe, rdaFlow, resetFlow, orchestrator } = require('./test-fase2.cjs');
const { memory } = require('./interrogatorio-memory.cjs');
const conBorrador={SUGERENCIAS_PRELIMINARES_FASE2:'true'};
const servicio = env => load('src/services/ai/sugerenciasTerapeuticas.ts', {
  './anamnesisOrchestratorService': orchestrator, './prellenadoHCFlow': load('src/services/ai/prellenadoHCFlow.ts'),
  '../paciente/preguntasRDAFlow': rdaFlow, '../paciente/reinicioFase2Flow': resetFlow,
},env);
const flow=servicio(conBorrador);
const filtro = {medicoId:'a'.repeat(24),pacienteId:'b'.repeat(24),_id:'c'.repeat(24)};
const Cita = { exists: async q => Object.keys(filtro).every(k=>q[k]===filtro[k]) };
const clasificador = { instrucciones:'Catálogo de prueba',resultado:r=>r };
const original = { medicamentos:[{nombre:'Producto ficticio'}], suplementos:[], habitos:[], laboratorios:[] };
function base() {
  return memory({ _id: 'd'.repeat(24), pacienteId: filtro.pacienteId, estado: 'completado', fase2Generacion: 2,
    fase2: { estado:'confirmada', version:10, decision:informe }, sugerenciasFase2:{ estado:'pendiente', revision:'rev', intentos:0 },
    respuestas: {s01_nombre:'OCULTO',s01_documento:'OCULTO',s01_contacto_emergencia:'OCULTO', historialChat:['OCULTO'],
      s01_medicamentos_actuales:'Medicamento referido',s01_sustancia_alergia:'Alergia de prueba',s03_sintoma_principal:'Síntoma original',
      s11_nivel_estres:3,aclaraciones_fase2:[{texto:'Aclaración confirmada'}],examenes_paraclinicos:[{archivo:'OCULTO',valores:[{nombre:'Examen',valor:9}]}]},
    perfilRadar:{textoAnalisis:'Pronóstico original'} });
}
function job(db, generar, env=conBorrador) {
  return load('src/services/jobs/sugerenciasFase2Job.ts',{
    crypto, '../../models/Interrogatorio':db.model,'../ai/sugerenciasTerapeuticas':flow,
    '../ai/catalogoClasificacionService':{cargarClasificadorProductos:async()=>clasificador},
    '../ai/crisaliaAgentService':{recomendarMedicamentosConsulta:generar},
    '../ai/laboratoriosSugeridos':{enriquecerLaboratorios:async r=>r},
  },env).procesarSugerenciasFase2;
}
test('por defecto no procesa la cola ni devuelve o reutiliza borradores antiguos',async()=>{
  for(const env of [{},{SUGERENCIAS_PRELIMINARES_FASE2:'false'}]){
    const db=base(), actual=servicio(env);
    let llamadas=0;
    await job(db,async()=>{llamadas++;return original;},env)();
    assert.equal(llamadas,0);assert.equal(db.doc.sugerenciasFase2.intentos,0);
    const t=db.doc.sugerenciasFase2;
    Object.assign(t,{estado:'completado',resultado:original,consultas:{cita:{id:'manual',estado:'completado',resultado:original}}});
    assert.equal(actual.vistaTerapeutica(t).estado,'solo_consulta');
    assert.equal(actual.vistaTerapeutica(t).resultado,undefined);
    assert.equal(actual.vistaTerapeutica(t,'cita').consulta.id,'manual');
    assert.equal(actual.entradaTerapeutica(db.doc,'revision').propuestaPrevia,undefined);
  }
});
test('dos servidores reservan una sola tarea, con ambas fases y sin identidad ni referencias al archivo',async()=>{
  const db=base(), entradas=[];
  const generar=async entrada=>{entradas.push(entrada);return original;};
  await Promise.all([job(db,generar)(),job(db,generar)()]);
  assert.equal(entradas.length,1);
  const {modo,contexto}=entradas[0].entrevistaConfirmada;
  assert.equal(modo,'preliminar');assert.doesNotMatch(contexto,/OCULTO|Pronóstico original/);
  for(const dato of ['Medicamento referido','Alergia de prueba','Síntoma original','Aclaración confirmada','Examen','s11_nivel_estres'])assert.ok(contexto.includes(dato));
  assert.equal(db.doc.sugerenciasFase2.estado,'completado');assert.deepEqual(db.doc.sugerenciasFase2.resultado,original);
  assert.equal(db.doc.perfilRadar.textoAnalisis,'Pronóstico original');
});
test('un reinicio durante la evaluación y una fase en alerta impiden publicar resultados',async()=>{
  const db=base();
  await job(db,async()=>{db.doc.fase2Generacion++;delete db.doc.sugerenciasFase2;return original;})();
  assert.equal(db.doc.sugerenciasFase2,undefined);
  const db2=base();db2.doc.fase2.estado='alerta';let llamados=0;
  await job(db2,async()=>{llamados++;return original;})();assert.equal(llamados,0);
});
test('un error conserva el pronóstico, limita los reintentos y recupera una reserva vencida',async()=>{
  const db=base(), fallar=job(db,async()=>{throw Error('desconexión');});
  await fallar();await fallar();
  const trabajo=db.doc.sugerenciasFase2;
  assert.equal(trabajo.intentos,1);assert.equal(trabajo.estado,'pendiente');
  trabajo.proximoIntento=new Date(0);await fallar();trabajo.proximoIntento=new Date(0);await fallar();
  assert.equal(trabajo.estado,'error');assert.equal(trabajo.intentos,3);assert.equal(trabajo.resultado,undefined);
  assert.equal(db.doc.perfilRadar.textoAnalisis,'Pronóstico original');
  const otro=base(); Object.assign(otro.doc.sugerenciasFase2,{estado:'procesando',venceEn:new Date(0),token:'vencido',intentos:1});
  await job(otro,async()=>original)();assert.equal(otro.doc.sugerenciasFase2.estado,'completado');
});
test('el médico necesita una relación válida y solo recibe la revisión de su cita',async()=>{
  const db=base(); const t=db.doc.sugerenciasFase2;
  Object.assign(t,{token:'PRIVADO',estado:'completado',resultado:original,consultas:{
    [filtro._id]:{id:'actual',estado:'completado',resultado:original},otra:{id:'PRIVADO'}}});
  const controller=load('src/controllers/medico/anamnesis/anamnesisController.ts',{
    mongoose:{isObjectIdOrHexString: s=>/^[a-f0-9]{24}$/.test(s)},'../../../models/Interrogatorio':db.model,
    '../../../models/Cita':Cita,'../../../models/CompartirHistorial':{},'../../../models/Paciente':{},
    '../../../utils/errors':require('./antecedentes-harness.cjs').errors,'../../../utils/auditoriaHelper':{},
    '../../../services/ai/sugerenciasTerapeuticas':flow,
  });
  const leer=async (userId,citaId=filtro._id)=>{
    const res={statusCode:200,set(){},status(n){this.statusCode=n;return this;},json(v){this.body=v;}};
    await controller.obtenerSugerenciasTerapeuticas({userId,params:{interrogatorioId:db.doc._id},query:{citaId}},res);
    return res;
  };
  assert.equal((await leer('otro')).statusCode,403);
  assert.equal((await leer(filtro.medicoId,'$bad')).statusCode,400);
  const ok=await leer(filtro.medicoId);assert.equal(ok.body.data.consulta.id,'actual');
  assert.doesNotMatch(JSON.stringify(ok.body),/PRIVADO/);
  delete db.doc.fase2;
  Object.assign(db.doc,{tipo:'primera_vez',progreso:100});
  assert.equal((await leer(filtro.medicoId)).body.data.estado,'sin_datos');
  t.fechaInterrogatorioHistorico='2026-01-19';
  const historico=await leer(filtro.medicoId);
  assert.equal(historico.body.data.estado,'solo_consulta');
  assert.equal(historico.body.data.resultado,undefined);
  assert.equal(historico.body.data.consulta.id,'actual');
  assert.equal(flow.vistaTerapeutica(t).fechaInterrogatorioHistorico,'2026-01-19');
  assert.deepEqual(flow.vistaTerapeutica(t).resultado,original);
  assert.equal((await leer('otro')).statusCode,403);
  assert.equal(flow.entradaTerapeutica(db.doc,'revision').historica,true);
  assert.equal(flow.filtroTrabajo(db.doc)['sugerenciasFase2.revision'],t.revision);
  db.doc.progreso=95;assert.equal((await leer(filtro.medicoId)).body.data.estado,'sin_datos');
  db.doc.progreso=100;
  db.doc.fase2Reinicio={pendiente:true};
  assert.equal((await leer(filtro.medicoId)).body.data.estado,'sin_datos');
});
test('HTTP reevalúa con transcripción, aísla la cita y descarta resultados atrasados o fallidos sin validar',async()=>{
  const db=base();await job(db,async()=>original)();
  const final={medicamentos:[],suplementos:[],habitos:[{recomendacion:'Cambio de prueba'}],laboratorios:[]};
  let liberar,avisar,invocaciones=0,alternativas=0,entrada;
  const espera=new Promise(r=>liberar=r),inicio=new Promise(r=>avisar=r);
  const router=load('src/routes/medico/recomendacion-ia.ts',{
    express,'../../types':{UserRole:{MEDICO:'medico'}},'../../middleware/auth':{authenticate:(q,s,n)=>{q.userId=filtro.medicoId;n();},authorize:()=>((q,s,n)=>n())},
    '../../models/Cita':Cita,'../../models/Interrogatorio':db.model,'../../models/Paciente':{findById:()=>({lean:async()=>null})},
    '../../services/ai/sugerenciasTerapeuticas':flow,'../../services/ai/catalogoClasificacionService':{cargarClasificadorProductos:async()=>clasificador},
    '../../services/ai/laboratoriosSugeridos':{enriquecerLaboratorios:async r=>r},
    '../../services/ai/bedrockTextService':{invokeBedrockText:async()=>{alternativas++;return '{}';}},
    '../../services/ai/crisaliaAgentService':{recomendarMedicamentosConsulta:async input=>{
      invocaciones++;entrada=input;
      if(input.transcripcion==='antigua'){avisar();await espera;return original;}
      if(input.transcripcion==='fallida')throw Error('fallo');
      if(input.transcripcion==='recuperada'){input.onReset();return final;}
      if(input.transcripcion==='formato')throw Object.assign(Error('TEXTO SENSIBLE'),{codigoError:'FORMATO_INVALIDO'});
      return final;
    }},
  }).default;
  const app=express();app.use(express.json());app.use(router);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  let eventos;
  const enviar=async(transcripcion,citaId=filtro._id,revisionFase2='rev')=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/recomendar-medicamentos',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({stream:true,transcripcion,citaId,revisionFase2,seccionesValidadas:{antecedentes:'Confirmado',plan_tratamiento:'En borrador'},
        pacienteId:filtro.pacienteId,interrogatorioId:db.doc._id,entregaId:crypto.randomUUID()})});
    eventos=(await res.text()).trim().split('\n').map(JSON.parse);
    return eventos.at(-1);
  };
  try{
    assert.equal((await enviar('ajena','e'.repeat(24))).type,'error');assert.equal(invocaciones,0);
    assert.equal((await enviar('reiniciada',filtro._id,'anterior')).type,'error');assert.equal(invocaciones,0);
    const pendiente=enviar('antigua');await inicio;
    assert.deepEqual((await enviar('nueva')).result,final);
    assert.equal(entrada.transcripcion,'nueva');assert.equal(entrada.entrevistaConfirmada.propuestaPrevia,undefined);
    assert.match(entrada.seccionesValidadas,/Confirmado/);assert.doesNotMatch(entrada.seccionesValidadas,/En borrador/);
    liberar();assert.equal((await pendiente).type,'error');
    const t=db.doc.sugerenciasFase2;
    assert.deepEqual(t.consultas[filtro._id].resultado,final);assert.deepEqual(t.resultado,original);
    assert.deepEqual(flow.vistaTerapeutica(t).resultado,original);
    const enCita=flow.vistaTerapeutica(t,filtro._id);
    assert.equal(enCita.resultado,undefined);
    assert.deepEqual(enCita.consulta.resultado,final);
    assert.equal((await enviar('fallida')).type,'error');assert.equal(alternativas,0);
    assert.equal(t.consultas[filtro._id].estado,'error');assert.deepEqual(t.resultado,original);
    assert.equal(t.consultas[filtro._id].codigoError,'ERROR_REVISION');
    assert.equal((await enviar('formato')).codigoError,'FORMATO_INVALIDO');
    assert.equal(t.consultas[filtro._id].codigoError,'FORMATO_INVALIDO');
    assert.ok(t.consultas[filtro._id].fallidoEn);
    assert.doesNotMatch(JSON.stringify([eventos,t]),/TEXTO SENSIBLE/);
    assert.deepEqual((await enviar('recuperada')).result,final);
    assert.deepEqual(eventos.map(e=>e.type),['start','reset','complete']);
    assert.equal(t.consultas[filtro._id].codigoError,undefined);
    assert.equal(t.consultas[filtro._id].estado,'completado');
    assert.equal(alternativas,0);assert.deepEqual(t.resultado,original);
  } finally { liberar();server.closeAllConnections();server.close(); }
});
