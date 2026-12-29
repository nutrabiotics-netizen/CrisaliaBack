const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),express=require('express');
const final={medicamentos:[],suplementos:[],habitos:[],laboratorios:[]};
const classificationModule={exports:{}};
const classificationCode=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/services/ai/clasificacionProductos.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
new Function('require','module','exports',classificationCode)(()=>require('../src/data/clasificacion_catalogo_complementaria.json'),classificationModule,classificationModule.exports);
const classifier=classificationModule.exports.crearClasificadorProductos([]);
async function serverFor(agent){
 const module={exports:{}};
 const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/routes/medico/recomendacion-ia.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
 new Function('require','module','exports','console',code)(id=>{
  if(id==='express')return express;
  if(id.includes('middleware/auth'))return {authenticate:(q,s,n)=>n(),authorize:()=>((q,s,n)=>n())};
  if(id==='../../types')return {UserRole:{MEDICO:'medico'}};
  if(id.includes('crisaliaAgentService'))return {recomendarMedicamentosConsulta:agent,INSTRUCCIONES_CONCENTRACION_RECOMENDACIONES:''};
  if(id.includes('catalogoClasificacionService'))return {cargarClasificadorProductos:async()=>classifier};
  if(id.includes('laboratoriosSugeridos'))return {enriquecerLaboratorios:async result=>result};
  if(id.includes('bedrockTextService'))return {invokeBedrockText:async()=>JSON.stringify(final)};
  return {default:{}};
 },module,module.exports,{log(){},warn(){},error(){}});
 const app=express();app.use(express.json());app.use(module.exports.default);
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 return {url:`http://127.0.0.1:${server.address().port}/recomendar-medicamentos`,close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
}
test('HTTP envía start y un objeto antes de complete, con buffering desactivado',async()=>{
 let release;const gate=new Promise(r=>release=r);let gotItem;
 const sent=new Promise(r=>gotItem=r);
 const server=await serverFor(async input=>{input.onItem('suplementos',{nombre:'A-LIPOR'});gotItem();await gate;return final;});
 try{
  const response=await fetch(server.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({stream:true,transcripcion:'Ficticia'})});
  assert.equal(response.headers.get('x-accel-buffering'),'no');
  const reader=response.body.getReader();await sent;
  const first=new TextDecoder().decode((await reader.read()).value);
  assert.match(first,/"type":"start"/);assert.match(first,/"type":"item"/);assert.doesNotMatch(first,/"type":"complete"/);
  release();let tail='';while(true){const r=await reader.read();if(r.done)break;tail+=new TextDecoder().decode(r.value);}
  assert.match(tail,/"type":"complete"/);
 }finally{release();await server.close();}
});
test('fallo posterior a un adelanto envía reset antes de la alternativa existente',async()=>{
 const server=await serverFor(async input=>{input.onItem('suplementos',{nombre:'A-LIPOR'});throw Error('Fallo simulado');});
 try{
  const response=await fetch(server.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({stream:true,transcripcion:'Ficticia'})});
  const events=(await response.text()).trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.map(e=>e.type),['start','item','reset','complete']);assert.deepEqual(events.at(-1).result,final);
 }finally{await server.close();}
});
test('cliente anterior continúa recibiendo JSON y no activa streaming',async()=>{
 const server=await serverFor(async input=>{assert.equal(input.onItem,undefined);return final;});
 try{
  const response=await fetch(server.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({transcripcion:'Ficticia'})});
  assert.match(response.headers.get('content-type'),/application\/json/);assert.deepEqual(await response.json(),final);
 }finally{await server.close();}
});
test('el primer elemento y el resultado final usan la misma categoría documental',async()=>{
 const p={nombre:'A-LIPOR',indicacion:'Alerta íntegra',dosis:'Verificar',componentes:'Ficha'};
 const server=await serverFor(async input=>{assert.match(input.instruccionesClasificacion,/No existe una cuota mínima/);input.onItem('suplementos',p);return {...final,suplementos:[p]};});
 try{
  const r=await fetch(server.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({stream:true,clasificacionCatalogo:1,transcripcion:'Ficticia'})});
  const events=(await r.text()).trim().split('\n').map(JSON.parse),item=events.find(e=>e.type==='item'),done=events.at(-1).result;
  assert.equal(item.category,'medicamentos');assert.deepEqual(done.medicamentos,[item.item]);assert.deepEqual(done.suplementos,[]);assert.equal(item.item.indicacion,p.indicacion);
 }finally{await server.close();}
});
test('productos sin categoría se entregan para revisión solo a clientes que la soportan',async()=>{
 for(const version of [undefined,1]){
  const p={nombre:'Sin categoría'},server=await serverFor(async input=>{input.onItem('suplementos',p);return {...final,suplementos:[p]};});
  try{
   const r=await fetch(server.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({stream:true,clasificacionCatalogo:version,transcripcion:'Ficticia'})});
   const events=(await r.text()).trim().split('\n').map(JSON.parse),items=events.filter(e=>e.type==='item'),result=events.at(-1).result;
   assert.equal(items.length,version?1:0);if(version)assert.equal(items[0].category,'pendientesClasificacion');
   assert.equal(result.pendientesClasificacion.length,1);assert.equal(result.suplementos.length,0);assert.equal(result.medicamentos.length,0);
  }finally{await server.close();}
 }
});
