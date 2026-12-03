const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const draft = {hallazgosMedico:'Hallazgo sintético.',sugerenciasIA:'Sugerencia sin realizar.',pendientes:'Pendiente sintético.'};
const q = value => { const result={select:()=>result,sort:()=>result,limit:()=>result,then:(a,b)=>Promise.resolve(value).then(a,b)}; return result; };
function harness({own=true, ended=false, existing=null, remoteError=false}={}) {
  let record=existing;
  const writes=[], calls=[], releases=[];
  const session=own?{sessionId:'s1',citaId:'c1',medicoId:'m1',bpoSessionId:'bpo1',meetingId:'meeting',attendeeId:'bot'}:null;
  const model={
    findOne:query=>{calls.push(['find',query]);return q(own?record:null);},
    find:query=>{calls.push(['list',query]);return q(record?[record]:[]);},
    findOneAndUpdate:(query,update,options)=>{
      writes.push({query,update,options});
      if(update.$setOnInsert) record ||= {_id:'r1',version:0,...update.$setOnInsert};
      else {
        if(query.estado==='borrador' && (record.estado!=='borrador'||record.version!==query.version)) return q(null);
        record={...record,...update.$set,version:record.version+(update.$inc?.version||0)};
      }
      return q(record);
    },
    updateOne:async(query,update)=>{writes.push({query,update});if(record && record.estado!=='guardado')record={...record,...update.$set};}
  };
  const deps={
    mongoose:{isValidObjectId:id=>typeof id==='string'&&id.length>0},
    '../../../models/SesionCopilotoClinico':{findOne:async query=>{calls.push(['session',query]);return session;},updateOne:async(query,update)=>{writes.push({session:true,query,update});}},
    '../../../models/ResumenCopilotoClinico':model,
    './copilotoClinicoController':{
      citaAutorizada:async(id,medico,allowEnded)=>{calls.push(['cita',id,medico,allowEnded]);if(!own)throw {status:404};if(ended&&!allowEnded)throw {status:409};return {_id:id,estado:ended?'completada':'en_consulta'};},
      bpo:async(...args)=>{calls.push(['bpo',...args]);if(remoteError)throw new Error('PRIVADO');return {resumen:draft,alcanceParcial:false};},
      liberar:async resources=>{releases.push(resources);}
    }
  };
  const src=fs.readFileSync(path.resolve(__dirname,'../src/controllers/medico/copiloto-voz/resumenCopilotoController.ts'),'utf8');
  const out=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}});
  const module={exports:{}};
  new Function('require','module','exports',out.outputText)(id=>{if(id in deps)return deps[id];throw new Error('Import no simulado '+id);},module,module.exports);
  const res={statusCode:200,status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
  return {controller:module.exports,res,calls,writes,releases,get record(){return record;}};
}
const req={userId:'m1',params:{sessionId:'s1',resumenId:'r1',citaId:'c1'},body:{contenido:draft,revisado:true,version:0}};
test('retirar genera borrador, libera voz y no lo marca revisado ni rellena HC',async()=>{
  const h=harness();await h.controller.finalizarConResumen(req,h.res);
  assert.equal(h.res.statusCode,200);assert.equal(h.record.estado,'borrador');
  assert.deepEqual(h.record.borrador,draft);assert.equal(h.record.contenido,undefined);assert.equal(h.record.revisadoPor,undefined);
  assert.equal('bpoSessionId' in h.res.body.data,false);
  assert.equal(h.calls.find(x=>x[0]==='bpo')[4],90000);
  assert.equal(h.releases.at(-1).bpoSessionId,'bpo1');
  assert(h.writes.some(x=>x.session&&x.query.medicoId==='m1'&&x.update.$set.activa===false));
});
test('reintentar un borrador existente no regenera ni sobrescribe contenido',async()=>{
  const h=harness({existing:{_id:'r1',sessionId:'s1',citaId:'c1',estado:'borrador',borrador:draft,version:0}});
  await h.controller.finalizarConResumen(req,h.res);
  assert.equal(h.res.statusCode,200);assert.equal(h.calls.filter(x=>x[0]==='bpo').length,0);assert.equal(h.writes.length,0);
});
test('sesión ajena no genera ni devuelve resumen',async()=>{
  const h=harness({own:false});await h.controller.finalizarConResumen(req,h.res);
  assert.equal(h.res.statusCode,404);assert.equal(h.writes.length,0);assert.equal(h.releases.length,0);
  assert(h.calls.filter(x=>['find','session'].includes(x[0])).every(x=>x[1].medicoId==='m1'));
});
test('fallo al generar retira recursos y mantiene registro recuperable sin filtrar errores',async()=>{
  const h=harness({remoteError:true});await h.controller.finalizarConResumen(req,h.res);
  assert.equal(h.res.statusCode,503);assert.equal(h.record.estado,'error');assert.equal(h.record.bpoSessionId,'bpo1');
  assert.equal(JSON.stringify(h.res.body).includes('PRIVADO'),false);assert.equal(h.releases.at(-1).bpoSessionId,'bpo1');
});
test('guardar requiere revisión explícita, versión y contenido válido',async()=>{
  for(const body of [{contenido:draft,revisado:false,version:0},{contenido:draft,revisado:true},{contenido:{...draft,pendientes:42},revisado:true,version:0}]){
    const h=harness({existing:{_id:'r1',citaId:'c1',estado:'borrador',borrador:draft,version:0}});
    await h.controller.guardarResumen({...req,body},h.res);assert.equal(h.res.statusCode,422);assert.equal(h.writes.length,0);
  }
});
test('guardar conserva borrador original y registra solo contenido revisado por su médico',async()=>{
  const h=harness({existing:{_id:'r1',citaId:'c1',estado:'borrador',borrador:draft,version:0}});
  await h.controller.guardarResumen({...req,body:{...req.body,contenido:{...draft,hallazgosMedico:'Corrección del médico.'}}},h.res);
  assert.equal(h.res.statusCode,200);assert.equal(h.record.estado,'guardado');assert.equal(h.record.revisadoPor,'m1');
  assert.equal(h.record.contenido.hallazgosMedico,'Corrección del médico.');assert.deepEqual(h.record.borrador,draft);
  assert.equal(h.record.version,1);assert.equal(h.writes[0].query.medicoId,'m1');
});
test('consulta cerrada y versión obsoleta impiden guardar',async()=>{
  for(const ended of [true,false]){
    const h=harness({ended,existing:{_id:'r1',citaId:'c1',estado:'borrador',borrador:draft,version:2}});
    await h.controller.guardarResumen(req,h.res);assert.equal(h.res.statusCode,409);assert.equal(h.record.estado,'borrador');
  }
});
test('resumen guardado sigue consultable con cita finalizada y filtro del médico',async()=>{
  const h=harness({ended:true,existing:{_id:'r1',citaId:'c1',estado:'guardado',contenido:draft,version:1}});
  await h.controller.listarResumenes(req,h.res);assert.equal(h.res.statusCode,200);assert.equal(h.res.body.data[0].estado,'guardado');
  assert.equal(h.res.body.consultaCerrada,true);
  assert.deepEqual(h.calls.find(x=>x[0]==='list')[1],{citaId:'c1',medicoId:'m1'});
});

test('cierre recupera el borrador de una consulta abierta sin confirmarlo',async()=>{
  const h=harness({existing:{_id:'r1',citaId:'c1',estado:'borrador',borrador:draft,version:0}});
  await h.controller.listarResumenes(req,h.res);
  assert.equal(h.res.body.consultaCerrada,false);
  assert.deepEqual(h.res.body.data[0].borrador,draft);
  assert.equal(h.res.body.data[0].estado,'borrador');assert.equal(h.writes.length,0);
});
