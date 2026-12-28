const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const base=path.join(__dirname,'../src/services/ai');
const load=(name,requireFn=()=>{throw Error('unexpected import');})=>{
 const mod={exports:{}};
 const code=ts.transpileModule(fs.readFileSync(path.join(base,name+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('require','module','exports','console','process',code)(requireFn,mod,mod.exports,{log(){},warn(){},error(){}},{env:{}});
 return mod.exports;
};
const parser=load('recomendacionStream');
const product={nombre:'PRUEBA',concentracion:'',unidadMedida:'',dosis:'Documentada',frecuencia:'Documentada',indicacion:'Precaución: conservar "alerta" y {condición}.',componentes:'Información íntegra'};
const result={medicamentos:[],suplementos:[product],habitos:[{categoria:'otro',recomendacion:'Recomendación sintética',razon:'Dato'}],laboratorios:[]};
const trace=x=>({trace:{agentId:'YY3KJX4H78',trace:{orchestrationTrace:x}}});
const tool=(name,text,id=name)=>[trace({invocationInput:{traceId:id,actionGroupInvocationInput:{actionGroupName:name}}}),trace({observation:{traceId:id,actionGroupInvocationOutput:{text}}})];
const informeAcademico='### 🎓 Reporte Academico\n\nBorrador generado por IA para revisión médica.\n\nSíntesis ficticia [F1].\n\n**FUENTES CONSULTADAS**\n- [F1] IFM/ejemplo.pdf — «Pasaje de prueba»';
const ready=[...tool('LLamarAgenteTerapeutico','[EVALUACION_TERAPEUTICA_AGRUPADA_COMPLETA_V1]\n⚠️ **PRUEBA**: Precaución documentada.'),...tool('AgenteAcademico',informeAcademico)];
function harness(factory){
 const calls=[];
 const sdk={InvokeAgentCommand:class{constructor(input){this.input=input;}},BedrockAgentRuntimeClient:class{async send(command,options){calls.push(command.input);return {completion:factory(options.abortSignal)};}}};
 const service=load('crisaliaAgentService',id=>id==='./recomendacionStream'?parser:id==='crypto'?require('node:crypto'):id==='../paciente/conexionOrigen'?load('../paciente/conexionOrigen'):sdk);
 return {service,calls};
}
test('emite solo objetos completos, incluso con escapes y caracteres separados por fragmentos',()=>{
 const emitted=[];const reader=new parser.LectorRecomendaciones((c,i)=>emitted.push([c,i]));
 const json=JSON.stringify(result),beforeEnd=json.indexOf('}],"habitos"');
 for(const ch of json.slice(0,beforeEnd))reader.push(ch);
 assert.equal(emitted.length,0);
 for(const ch of json.slice(beforeEnd))reader.push(ch);
 assert.deepEqual(reader.finish(),result);assert.deepEqual(emitted[0],['suplementos',product]);
});
test('rechaza cola truncada, claves repetidas, comas inválidas y campos de producto ausentes',()=>{
 const invalid=[JSON.stringify(result).slice(0,-2),'{"medicamentos":[],"medicamentos":[]}',JSON.stringify(result).replace('[]','[,]'),JSON.stringify(result).replace('"nombre":"PRUEBA",',''),JSON.stringify(result)+' {}'];
 for(const text of invalid){const reader=new parser.LectorRecomendaciones(()=>{});assert.throws(()=>{reader.push(text);reader.finish();});}
});
test('acepta envolturas de Bedrock sin entregar el preámbulo al cliente',()=>{
 for(const [prefix,suffix] of [['Respuesta preparada:\n```json\n','\n```'],['<answer>','</answer>']]){
  const items=[],reader=new parser.LectorRecomendaciones((c,i)=>items.push([c,i]));
  for(const chunk of prefix+JSON.stringify(result)+suffix)reader.push(chunk);
  assert.deepEqual(reader.finish(),result);assert.equal(items.length,2);
 }
});
test('primera ficha llega antes de terminar hábitos y estudios; mantiene las alertas y UTF-8',async()=>{
 let first=false;const items=[];
 const json=JSON.stringify(result),split=json.indexOf('],"habitos"')+1;
 const {service,calls}=harness(async function*(){
  yield* ready;
  const bytes=Buffer.from(json.slice(0,split));
  for(const byte of bytes)yield {chunk:{bytes:Uint8Array.of(byte)}};
  assert.equal(first,true,'el producto debe entregarse antes de consumir la cola');
  yield {chunk:{bytes:Buffer.from(json.slice(split))}};
 });
 const final=await service.recomendarMedicamentosConsulta({motivoConsulta:'Caso ficticio',onItem:(c,i)=>{first=true;items.push([c,i]);}});
 assert.deepEqual(final,result);assert.equal(calls[0].streamingConfigurations.streamFinalResponse,true);
 assert.deepEqual(items[0],['suplementos',product]);assert.match(calls[0].inputText,/sin jerarquía entre fuentes/);
});
test('no adelanta productos excluidos, desconocidos o previos a la respuesta académica',async()=>{
 for(const events of [ready.slice(0,2),[...ready,...tool('LLamarAgenteTerapeutico','⛔ **PRUEBA**: Excluido.')],tool('AgenteAcademico',informeAcademico)]){
  const items=[];const {service}=harness(async function*(){yield* events;yield {chunk:{bytes:Buffer.from(JSON.stringify(result))}};});
  const final=await service.recomendarMedicamentosConsulta({onItem:(c,i)=>items.push([c,i])});
  assert.equal(items.filter(([c])=>c==='suplementos').length,0);assert.equal(final.suplementos.length,0);
 }
});
test('una desconexión después del primer producto no confirma una respuesta parcial',async()=>{
 const items=[];const {service}=harness(async function*(){yield* ready;yield {chunk:{bytes:Buffer.from(JSON.stringify(result).slice(0,-4))}};throw Error('corte de red');});
 await assert.rejects(service.recomendarMedicamentosConsulta({onItem:(c,i)=>items.push([c,i])}),/corte de red/);
 assert.equal(items[0][0],'suplementos');
});
test('una excepción dentro del stream no confirma siquiera un JSON ya cerrado',async()=>{
 const {service}=harness(async function*(){yield* ready;yield {chunk:{bytes:Buffer.from(JSON.stringify(result))}};yield {dependencyFailedException:{message:'fallo'}};});
 await assert.rejects(service.recomendarMedicamentosConsulta({onItem(){}}),error=>error.name==='dependencyFailedException');
});
test('cancelar HTTP se propaga a la petición Bedrock',async()=>{
 const controller=new AbortController();let observed=false;
 const {service}=harness(async function*(signal){controller.abort();observed=signal.aborted;throw Error('cancelado');});
 await assert.rejects(service.recomendarMedicamentosConsulta({signal:controller.signal,onItem(){}}),/cancelado/);assert.equal(observed,true);
});
