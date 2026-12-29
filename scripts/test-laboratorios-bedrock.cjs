// Prueba de integración opcional. Ejecutar con node -r ts-node/register/transpile-only.
// Solo usa informes inventados. Requiere acceso AWS a Bedrock y, con --textract, a Textract.
process.env.OPENAI_API_KEY='synthetic-unused';
const {analizarLaboratorio,verificarInforme}=require('../src/services/paraclinicos/laboratorioFase2');
const {leerInformeFase2}=require('../src/services/paraclinicos/paraclinicoOcrService');
const assert=require('node:assert/strict');
const PDF=require('pdfkit');
const perfil={nombre:'Paciente',apellido:'Sintetico',sexoBiologico:'femenino',numeroDocumento:'00000001'};
async function generar(texto) {
  const pdf=new PDF(), chunks=[];
  pdf.on('data',c=>chunks.push(c));
  const done=new Promise(resolve=>pdf.on('end',resolve));
  pdf.fontSize(14).text('Paciente: Paciente Sintetico\nDocumento: 00000001\nSexo: F\n'+texto);
  pdf.end();
  await done;
  return Buffer.concat(chunks);
}
async function probar(t,i){
  const buffer=await generar(t);
  const {texto,metodo}=await leerInformeFase2(buffer,i && process.argv.includes('--textract')?'imagen':'pdf');
  const contenido=verificarInforme(texto,perfil);
  assert(!contenido.includes('00000001')&&!contenido.includes('Sintetico'));
  const r=await analizarLaboratorio(contenido);
  assert.equal(r.tipoDocumento,i?'imagen_diagnostica':'laboratorio');
  if(i)assert.ok(r.informe);else assert.deepEqual(r.valores.map(x=>x.valor),['95','14']);
  console.log(metodo,r.tipoDocumento,r.valores.length,Boolean(r.informe));
}
Promise.all(['Laboratorio. Fecha de toma: 10/10/2025\nGlucosa 95 mg/dL 70-100\nHemoglobina 14 g/dL 12-16','Ecografía abdominal. Informe escrito del especialista.\nConclusión: Sin hallazgos focales.'].map(probar)).catch(e=>{console.error(e.message);process.exitCode=1});
