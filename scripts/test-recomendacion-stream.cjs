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
test('la generación de fase 2 y su revisión exigen dos herramientas y una síntesis completa',async()=>{
 for(const modo of ['preliminar','revision']){
  const entrevistaConfirmada={modo,contexto:'Interrogatorio ficticio',propuestaPrevia:modo==='revision'?'Borrador ficticio':undefined};
  const {service,calls}=harness(async function*(){yield* ready;yield {chunk:{bytes:Buffer.from(JSON.stringify(result))}};});
  assert.deepEqual(await service.recomendarMedicamentosConsulta({entrevistaConfirmada}),result);
  assert.match(calls[0].inputText,/Interrogatorio ficticio/);
  assert.match(calls[0].inputText,/Consulta AgenteAcademico una vez.*referencias \[F#\].*sin jerarquía entre fuentes/);
  assert.doesNotMatch(calls[0].inputText,/origen [AB]\b|B principal|A complementario|B prevalente/i);
  assert.match(calls[0].inputText,modo==='revision'?/Borrador ficticio/:/consulta aún no ha ocurrido/);
  for(const events of [ready.slice(0,2),ready.slice(2)]){
   const incompleto=harness(async function*(){yield* events;yield {chunk:{bytes:Buffer.from(JSON.stringify(result))}};});
   await assert.rejects(incompleto.service.recomendarMedicamentosConsulta({entrevistaConfirmada}),/EVALUACION_TERAPEUTICA_INCOMPLETA/);
  }
 }
});
test('el borrador histórico conserva la fecha y no atribuye una confirmación por fases',async()=>{
 const {service,calls}=harness(async function*(){yield* ready;yield {chunk:{bytes:Buffer.from(JSON.stringify(result))}};});
 const entrevistaConfirmada={modo:'preliminar',historica:true,contexto:'{"fechaInterrogatorio":"2026-02-04"}'};
 assert.deepEqual(await service.recomendarMedicamentosConsulta({entrevistaConfirmada}),result);
 assert.match(calls[0].inputText,/HISTÓRICO COMPLETADO/);
 assert.match(calls[0].inputText,/2026-02-04/);
 assert.doesNotMatch(calls[0].inputText,/confirmó las dos fases|INTERROGATORIO CONFIRMADO/);
});
test('no adelanta productos excluidos, desconocidos o previos a la respuesta académica',async()=>{
 for(const events of [ready.slice(0,2),[...ready,...tool('LLamarAgenteTerapeutico','⛔ **PRUEBA**: Excluido.')],tool('AgenteAcademico',informeAcademico)]){
  const items=[];const {service}=harness(async function*(){yield* events;yield {chunk:{bytes:Buffer.from(JSON.stringify(result))}};});
  const final=await service.recomendarMedicamentosConsulta({onItem:(c,i)=>items.push([c,i])});
  assert.equal(items.filter(([c])=>c==='suplementos').length,0);assert.equal(final.suplementos.length,0);
 }
});
test('V2 separa pendientes de la fórmula y el descarte siempre prevalece',async()=>{
 const aviso=tool('LLamarAgenteTerapeutico','📋 **PRUEBA**: PENDIENTE. Verificar antecedentes.\nCategoría: suplemento. Ficha: AG TERAPEUTICO/test.docx\n📋 **OTRO**: PENDIENTE. Verificar alergias.\nCategoría: medicamento. Ficha: AG TERAPEUTICO/otro.docx');
 const riesgo=tool('LLamarAgenteTerapeutico','⛔ **PRUEBA**: RIESGO. Descartado.');
 for(const orden of [aviso,[...riesgo,...aviso],[...aviso,...riesgo]]){
  const items=[];const {service}=harness(async function*(){yield* ready;yield* orden;yield {chunk:{bytes:Buffer.from(JSON.stringify(result))}};});
  const final=await service.recomendarMedicamentosConsulta({onItem:(c,i)=>items.push([c,i])});
  assert.equal(final.suplementos.length,0);assert(!items.some(([c])=>c==='suplementos'));
  assert.deepEqual(final.pendientesValoracion,[...(orden===aviso?[{nombre:'PRUEBA',tipo:'suplemento',motivo:'Verificar antecedentes.'}]:[]),{nombre:'OTRO',tipo:'medicamento',motivo:'Verificar alergias.'}]);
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
test('un campo opcional distinto al formato de adelantos no corta Bedrock ni repite la consulta',async()=>{
 const med={...product,nombre:'OTRO',concentracion:2.5,unidadMedida:'mg',componentes:['A','B'],frecuencia:null};
 delete med.dosis;
 const datos={...result,suplementos:[product,med,{...med,nombre:'EXCLUIDO'},{...med,nombre:'NO EVALUADO'}]};
 const json=JSON.stringify(datos),corte=json.indexOf('],"habitos"');
 const items=[];let termino=false;
 const {service,calls}=harness(async function*(){
  yield* ready;
  yield* tool('LLamarAgenteTerapeutico','✅ **OTRO**: Evaluado.\n⛔ **EXCLUIDO**: Descartado.');
  yield {chunk:{bytes:Buffer.from(json.slice(0,corte))}};
  assert.deepEqual(items,['PRUEBA','reset']);
  yield {chunk:{bytes:Buffer.from(json.slice(corte))}};
  termino=true;
 });
 const final=await service.recomendarMedicamentosConsulta({entrevistaConfirmada:{modo:'revision',contexto:'Datos de prueba'},
  onItem:(_,item)=>items.push(item.nombre),onReset:()=>items.push('reset')});
 assert.equal(termino,true);assert.equal(calls.length,1);
 assert.deepEqual(final,{...result,suplementos:[product,{...med,concentracion:'2.5',componentes:'A\nB',frecuencia:'',dosis:''}]});
 assert.match(calls[0].inputText,/cadenas de texto/);
});
test('una revisión extensa con un adelanto incompatible mantiene intactos los 59 elementos y sus advertencias',async()=>{
 const fichas=Array.from({length:23},(_,i)=>({...product,nombre:'FICTICIO '+i,indicacion:'Alerta de prueba. '.repeat(30)+i}));
 const datos={medicamentos:fichas.slice(0,5),suplementos:fichas.slice(5),
  habitos:Array.from({length:12},(_,i)=>({...result.habitos[0],recomendacion:'Ejemplo '+i})),
  laboratorios:Array.from({length:24},(_,i)=>({nombre:'Estudio '+i,tipo:'otro',indicacion:'Prueba',prioridad:'rutina'}))};
 const bytes=Buffer.from(JSON.stringify(datos).replace('"concentracion":""','"concentracion":null'));
 const verificadas=['[EVALUACION_TERAPEUTICA_AGRUPADA_COMPLETA_V1]',...fichas.map(p=>'⚠️ **'+p.nombre+'**: Prueba')].join('\n');
 const {service,calls}=harness(async function*(){
  yield* tool('LLamarAgenteTerapeutico',verificadas);
  yield* tool('AgenteAcademico',informeAcademico);
  for(let i=0;i<bytes.length;i+=79)yield {chunk:{bytes:bytes.subarray(i,i+79)}};
 });
 const final=await service.recomendarMedicamentosConsulta({entrevistaConfirmada:{modo:'revision',contexto:'Prueba'},onItem:()=>assert.fail('Se suspendieron los adelantos')});
 assert.deepEqual(final,datos);assert.equal(calls.length,1);
});
test('al recuperar el formato exige el cierre, la indicación, cuatro categorías y la verificación de ambos agentes',async()=>{
 const data={...result,suplementos:[{...product,concentracion:null,unidadMedida:null}]};
 const json=JSON.stringify(data);
 for(const [texto,trazas,codigo] of [
  [json.slice(0,-1),ready,'RESPUESTA_INCOMPLETA'],
  [json.replace(',"laboratorios":[]',''),ready,'RESPUESTA_INCOMPLETA'],
  [json.replace('"indicacion":','"otro":'),ready,'FORMATO_INVALIDO'],
  [json.replace('"nombre":"PRUEBA"','"nombre":null'),ready,'FORMATO_INVALIDO'],
  [json.replace('"habitos":','"medicamentos":[],"habitos":'),ready,'FORMATO_INVALIDO'],
  [json+' {}',ready,'FORMATO_INVALIDO'],
  [json.replace('"nombre"','"nombre" mal'),ready,'FORMATO_INVALIDO'],
  [json,ready.slice(2),'EVALUACION_INCOMPLETA'],
 ]){
  let fin=false;
  const {service,calls}=harness(async function*(){yield* trazas;yield {chunk:{bytes:Buffer.from(texto)}};fin=true;});
  await assert.rejects(service.recomendarMedicamentosConsulta({entrevistaConfirmada:{modo:'revision',contexto:'Prueba'}}),
    error=>error.codigoError===codigo && !error.message.includes('PRUEBA'));
  assert.equal(fin,true);assert.equal(calls.length,1);
 }
});
test('una interrupción real o un fallo del consumidor nunca se confunde con un error de formato',async()=>{
 const {service}=harness(async function*(){
  yield* ready;
  yield {chunk:{bytes:Buffer.from(JSON.stringify(result).replace('"dosis":"Documentada"','"dosis":null'))}};
  throw Error('desconexión');
 });
 await assert.rejects(service.recomendarMedicamentosConsulta({onItem(){}}),/desconexión/);
 const otro=harness(async function*(){yield* ready;yield {chunk:{bytes:Buffer.from(JSON.stringify(result))}};});
 await assert.rejects(otro.service.recomendarMedicamentosConsulta({onItem(){throw Error('fallo externo');}}),/fallo externo/);
});
test('cancelar HTTP se propaga a la petición Bedrock',async()=>{
 const controller=new AbortController();let observed=false;
 const {service}=harness(async function*(signal){controller.abort();observed=signal.aborted;throw Error('cancelado');});
 await assert.rejects(service.recomendarMedicamentosConsulta({signal:controller.signal,onItem(){}}),/cancelado/);assert.equal(observed,true);
});
