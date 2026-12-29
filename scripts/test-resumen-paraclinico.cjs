require('ts-node/register/transpile-only');
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {contextoMedico,entradaResumen,resumirParaclinico}=require('../src/services/paraclinicos/resumenMedico');
const caso={s01_nombre:'Persona ficticia',s03_sintoma_principal:'Cansancio. Persona ficticia',s14_c_cansancio:2,s04_enfermedades_familia:['hipertension']};
const lectura={valores:[{nombre:'Hemoglobina',valor:'11.2',unidad:'g/dL',referencia:'12 - 16',evidencia:'Texto privado'},
  {nombre:'Plaquetas',valor:'285',unidad:'x10^3/uL',referencia:'150 - 450'}],hallazgos:['Hemoglobina']};
const entrada=entradaResumen(lectura,contextoMedico(caso));
test('Solo mediciones y contexto de catálogo, sin relato ni evidencia libre',()=>{
  const texto=JSON.stringify(entrada);
  assert.doesNotMatch(texto,/Persona ficticia|Texto privado/);
  assert.match(texto,/cansancio/i);assert.match(texto,/hipertensión/i);
  assert.equal(entrada.filas[0].marcada,true);
});
test('Valida formato, cifras y los dos párrafos del resumen',async()=>{
  const generar=parrafos=>resumirParaclinico(entrada,{send:async()=>({stopReason:'end_turn',
    output:{message:{content:[{text:JSON.stringify({parrafos})}]}}})});
  assert.equal(await generar(['Hemoglobina 11,2 g/dL.','Cansancio referido.']),'Hemoglobina 11,2 g/dL.\n\nCansancio referido.');
  await assert.rejects(generar(['Hemoglobina 22.7 g/dL.']));
  await assert.rejects(generar(['A','B','C']));
  await assert.rejects(generar([]));
});
if(process.argv.includes('--bedrock'))test('Generación con datos ficticios en Bedrock',async()=>{
  const texto=await resumirParaclinico(entrada);
  console.log(texto);assert.match(texto,/hemoglobina/i);assert.match(texto,/11[.,]2/);
});

test('El controlador separa pacientes, reutiliza el resumen y lo renueva al cambiar la entrevista',async()=>{
 const servicio=require('../src/services/paraclinicos/resumenMedico');
 const pacienteId='a'.repeat(24),id='b'.repeat(24),entrevista='c'.repeat(24);
 const doc={pacienteId,lecturaFase2:lectura,analisisIA:'Nota médica'};
 const q=valor=>({select:()=>({lean:async()=>valor})});
 const mock=(p,v)=>{const ruta=require.resolve('../src/models/'+p);require.cache[ruta]={id:ruta,loaded:true,exports:v};};
 mock('Cita',{exists:async f=>f.pacienteId===pacienteId&&f.medicoId==='tratante'});
 mock('Paraclinico',{findOne:f=>q(f._id===id&&f.estadoVerificacion.$ne==='pendiente'?doc:null),
   updateOne:async(f,cambio)=>Object.assign(doc,cambio.$set)});
 const respuestas={...caso};
 mock('Interrogatorio',{findOne:f=>q(f.pacienteId===pacienteId&&f._id===entrevista?{respuestas}:null)});
 const original=servicio.resumirParaclinico;
 let n=0;servicio.resumirParaclinico=async()=>String(++n);
 try {
   const {resumenParaclinicoMedico}=require('../src/controllers/medico/paraclinicosController');
   async function leer(userId='tratante',ref=entrevista){
     const res={status(c){this.code=c;return this},json(r){this.body=r}};
     await resumenParaclinicoMedico({params:{id,entrevista:ref},userId},res);
     return res.code||res.body.data.texto;
   }
   assert.equal(await leer('otro'),404);
   assert.equal(await leer('tratante','d'.repeat(24)),404);
   assert.equal(await leer(),'1');assert.equal(await leer(),'1');
   respuestas.s14_c_cansancio=3;
   assert.equal(await leer(),'2');assert.equal(doc.analisisIA,'Nota médica');
 } finally {servicio.resumirParaclinico=original;}
});
