// No se conecta a AWS, OpenAI ni MongoDB. PDF digital y controlador reales.
require('ts-node/register/transpile-only');
process.env.OPENAI_API_KEY = 'local-synthetic';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const PDF=require('pdfkit');
const lab=require('../src/services/paraclinicos/laboratorioFase2');
const ocr=require('../src/services/paraclinicos/paraclinicoOcrService');
const perfil={nombre:'Ana',apellido:'Pérez',numeroDocumento:'00000001',sexoBiologico:'femenino'};
const cab='Paciente: Ana Perez\nDocumento: 00000001\nSexo: F\n';
const fila='Glucosa 95 mg/dL 70-100';
const texto=cab+'Informe de laboratorio de prueba sin datos reales\n'+fila;
const lectura={tipoDocumento:'laboratorio',valores:[{nombre:'Glucosa',valor:'95',unidad:'mg/dL',referencia:'70-100',evidencia:fila}],informe:'',contexto:'Aclarar ayuno',posibleCritico:false};
async function pdf(text){
  const d=new PDF({compress:false});
  const chunks=[];
  d.on('data',c=>chunks.push(c));
  const fin=new Promise(resolve=>d.on('end',resolve));
  d.text(text);d.end();await fin;
  return Buffer.concat(chunks);
}
test('PDF digital real,  exclusión de encabezado',async()=>{
 const r=await ocr.leerInformeFase2(await pdf(texto),'pdf');
 assert.equal(r.metodo,'pdf-texto');
 const contenido=lab.verificarInforme(r.texto,perfil);
 assert(!/Perez|00000001|Paciente:/.test(contenido));
 assert(contenido.includes(fila));
});
test('elimina identificadores sin exigir coincidencia y limita el texto',()=>{
 for(const s of [texto.replace('00000001','00000002'),texto.replace('Sexo: F',''),texto.replace('Perez','Pere'),texto+'\nPaciente: Otra Persona'])
 assert.equal(lab.verificarInforme(s,perfil),lab.verificarInforme(texto,perfil));
 assert.throws(()=>lab.verificarInforme(texto+'a'.repeat(40001),perfil),lab.RevisionNecesaria);
});
test('informe narrativo sin valores y sin inventar conclusiones',()=>{
 const informe='Conclusión: lectura de prueba.';
 const raw=JSON.stringify({...lectura,tipoDocumento:'imagen_diagnostica',valores:[],informe});
 assert.equal(lab.validarLectura(raw,informe).informe,informe);
 assert.throws(()=>lab.validarLectura(raw,'Texto distinto'));
});
test('rechaza JSON incompleto, valor alterado y pérdida de comparador',()=>{
 assert.throws(()=>lab.validarLectura('{',texto));
 for(const [fila,valor] of [['Glucosa 95','5'],['Glucosa <5','5'],['Glucosa 5.1','5']]){
  const raw=JSON.stringify({...lectura,valores:[{nombre:'Glucosa',valor,evidencia:fila}]});
  assert.throws(()=>lab.validarLectura(raw,fila));
 }
});
test('Bedrock maneja bytes en varias partes y no comparte sesiones',async()=>{
 const ids=new Set();
 const mock={send:async cmd=>{
  const bytes=Buffer.from(JSON.stringify(lectura));
  ids.add(cmd.input.sessionId);
  return {completion:[{chunk:{bytes:bytes.slice(0,11)}},{chunk:{bytes:bytes.slice(11)}}]};
 }};
 for(let i=0;i<2;i++)assert.equal((await lab.analizarLaboratorio(fila,mock)).valores[0].valor,'95');
 assert.equal(ids.size,2);
 await assert.rejects(lab.analizarLaboratorio(fila,{send:async()=>{throw Error('timeout')}}));
});
test('controlador de preconsulta, copia exacta, homónimos y reintento tras fallo del agente',async()=>{
 const docs=new Map();let uploads=0, llamadas=0, falla=false, privados=0;
 process.env.JWT_SECRET='firma-pruebas-locales';
 function mock(path,exports){const id=require.resolve('../src/'+path);require.cache[id]={id,loaded:true,exports}}
 mock('models/Interrogatorio',{findOne:({_id})=>({select:()=>({lean:async()=>_id==='a'.repeat(24)?{}:null})})});
 mock('models/Paciente',{findById:()=>({select:()=>({lean:async()=>perfil})})});
 mock('models/Cita',{findOne:()=>({sort:()=>({select:()=>({lean:async()=>null})})})});
 mock('utils/notificacionHelper',{});
 mock('utils/s3Documents',{buildParaclinicoKey:()=>'key',uploadBinary:async(b,k,m,privado)=>{assert.equal(privado,true);privados++},uploadBinaryAndGetPublicUrl:async()=>String(++uploads)});
 mock('models/Paraclinico',{updateOne:async()=>{},findOne:({fase2Hash})=>({select:async()=>docs.get(fase2Hash)}),
   create:async d=>{const doc={...d,_id:String(privados),save:async()=>{}};docs.set(d.fase2Hash,doc);return doc}});
 mock('services/paraclinicos/laboratorioFase2',{...lab,analizarLaboratorio:async s=>{
   llamadas++;assert(!s.includes('Perez'));if(falla)throw Error('timeout');return {...structuredClone(lectura),temas:['glucosa']};
 }});
 const {subirParaclinicoArchivo}=require('../src/controllers/paciente/paraclinicosController');
 async function subir(buffer,opciones={}){
  const res={status(n){this.code=n;return this},json(r){this.body=r}};
  await subirParaclinicoArchivo({userId:'paciente',body:{fase2:'true',interrogatorioId:'a'.repeat(24),...opciones},file:{buffer,originalname:'mismo.pdf',mimetype:'application/pdf',size:buffer.length}},res);
  return res;
 }
 const otro=await pdf(texto.replace('Perez','Otro'));
 assert.equal((await subir(otro,{interrogatorioId:'b'.repeat(24)})).code,409);
 assert.equal(privados,0);
 const inicial=await subir(otro);
 assert.equal(inicial.code,201);
 await subir(otro);assert.equal(privados,1);
 const adjunto=[...docs.values()][0];
 assert.equal(adjunto.archivoFase2Key,'key');assert.equal(adjunto.estadoVerificacion,'aportado');
 assert.equal(adjunto.ocrEstado,'listo');assert.equal(adjunto.ocrTextoPlano,undefined);
 assert.deepEqual(adjunto.interrogatoriosFase2,['a'.repeat(24)]);
 const externo=await subir(await pdf(texto),{deOtraPersona:'true'});
 assert.equal(externo.body.estado,'pendiente');assert.equal(externo.body.orientacion,undefined);
 assert.equal(privados,2);assert.equal(llamadas,1);
 assert.equal(uploads,0);
 const a=await pdf(texto),b=await pdf(texto+'\nOtro control');
 const r=await subir(a);assert.equal(r.code,201);assert.equal(r.body.ocrValores,undefined);
 assert.equal((await subir(a)).body._id,r.body._id);assert.equal(llamadas,2);
 falla=true;assert.equal((await subir(b)).code,503);
 falla=false;assert.notEqual((await subir(b)).body._id,r.body._id);
 assert.equal(uploads,0);assert.equal(llamadas,4);
 const recorte=await subir(await pdf('Informe de laboratorio sin cabecera. Prueba de lectura de valores. Informe digital sintético con información de laboratorio para pruebas.\n'+fila));
 assert.equal(recorte.code,201);assert.equal(recorte.body.orientacion,undefined);
 assert.equal(privados,5);assert.equal(llamadas,5);
 const original=ocr.leerInformeFase2;
 ocr.leerInformeFase2=async()=>({texto:'Glucosa\t95\tmg/dL\t70\t100',metodo:'vision'});
 try {
   const tabla=await subir(Buffer.from('tabla de laboratorio'));
   assert.equal(tabla.code,201);assert(tabla.body._id);
   const guardado=[...docs.values()].at(-1);
   delete guardado.lecturaFase2;
   guardado.estadoVerificacion='pendiente';
   const reintento=await subir(Buffer.from('tabla de laboratorio'));
   assert.equal(reintento.body._id,tabla.body._id);
   assert.equal(guardado.estadoVerificacion,'aportado');
 } finally {ocr.leerInformeFase2=original;}
 assert.equal(privados,6);assert.equal(llamadas,7);
});

test('reconstruye por coordenadas, conserva asterisco, decimal y columnas desordenadas',async()=>{
 const {ordenarLineas,leerFilas}=require('../src/services/paraclinicos/filasLaboratorio');
 const c=(text,Left,Top=.20)=>({text,Left,Top,Height:.012});
 const t=ordenarLineas([c('12.0',.80,.195),c('16.0',.92,.195),c('Hemoglobina',.04),c('11.0',.58),c('g/dL',.68),c('*',.52),
   c('Otro',.04,.225),c('<5',.58,.225),c('mg/L',.68,.225)]);
 assert.equal(leerFilas(t).filas.length,2);
 const contenido=lab.verificarInforme('Firma Responsable\nPersona de prueba\n'+t,perfil);
 assert(!contenido.includes('Persona'));
 assert.equal(lab.verificarInforme('Paciente: Alguien Diferente\n'+t,perfil),contenido);
 const r=await lab.analizarLaboratorio(contenido,{send:async()=>({completion:[{chunk:{bytes:Buffer.from(JSON.stringify({
 temas:['energia','texto arbitrario'],pendientes:['ayuno'],posibleCritico:false,valores:[]}))}}]})});
 assert.deepEqual(r.temas,['energia']);
 assert.deepEqual(r.hallazgos,['Hemoglobina']);
 assert.equal(r.valores[0].referencia,'12.0 16.0');
 assert.equal(r.valores[0].valor,'11.0');assert.equal(r.valores[0].bandera,'*');
 assert.equal(r.valores[1].valor,'<5');
});
test('la salida inválida de contexto no cambia filas y los controles JSON literales se reparan',async()=>{
 const r=await lab.analizarLaboratorio('Prueba\t12\tU/L',{send:async()=>({completion:[{chunk:{bytes:Buffer.from('{')}}]})});
 assert.equal(r.estadoContexto,'pendiente');assert.equal(r.valores[0].valor,'12');
 const raw=JSON.stringify(lectura).replace('Glucosa 95','Glucosa\n95');
 assert.equal(lab.validarLectura(raw,texto).valores[0].valor,'95');
});

test('solo el médico con cita recibe el enlace temporal al adjunto pendiente',async()=>{
 const pacienteId='a'.repeat(24);
 const cita=require('../src/models/Cita');
 cita.exists=async q=>q.pacienteId===pacienteId && q.medicoId==='tratante';
 const modelo=require('../src/models/Paraclinico');
 modelo.find=q=>({sort:()=>({select:()=>({lean:async()=>q.estadoVerificacion?[]:
   [{estadoVerificacion:'pendiente',archivoFase2Key:'key'}]})})});
 const s3=require('../src/utils/s3Documents');
 s3.firmarAdjuntosFase2=async docs=>docs.forEach(d=>{delete d.archivoFase2Key; d.urlArchivo='temporal';});
 const {obtenerParaclinicosPaciente}=require('../src/controllers/medico/paraclinicosController');
 for(const userId of ['otro','tratante']){
   const res={json(x){this.body=x},status(n){this.code=n;return this}};
   await obtenerParaclinicosPaciente({params:{pacienteId},userId},res);
   assert.deepEqual(res.body.data,userId==='otro'?[]:[{estadoVerificacion:'pendiente',urlArchivo:'temporal'}]);
 }
});
