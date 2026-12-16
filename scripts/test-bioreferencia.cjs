const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { gestionarBio, EnvioBio } = require('../src/routes/medico/bioreferencia');
const Cita = require('../src/models/Cita').default;
const Medico = require('../src/models/Medico').default;
const Paciente = require('../src/models/Paciente').default;

const medicoId = 'a'.repeat(24);
const body = { citaId:'b'.repeat(24), pacienteId:'c'.repeat(24), examenes:[{codigo:'TEST',nombre:'Prueba'}] };
const perfil = { nombre:'Ficticio',apellido:'Prueba',tipoDocumento:'PT',numeroDocumento:'0000',
  sexoBiologico:'masculino',fechaNacimiento:new Date('2001-03-01'), municipioResidencia:'76001 - Cali',direccion:'Calle de prueba' };
const query = data => ({select:()=>({lean:async()=>data})});
Cita.exists = async f => f.medicoId === medicoId && f.pacienteId === body.pacienteId;
Paciente.findById = () => query(perfil);
Medico.findById = () => query({nombre:'Médico',apellido:'Prueba'});
let registro, llamadas = 0, enviado, timeout = false;
EnvioBio.findById = () => ({lean:async()=>registro});
EnvioBio.create = async data => {
  if (registro) throw {code:11000};
  registro = data;
};
EnvioBio.updateOne = async (_, update) => Object.assign(registro, update.$set);
EnvioBio.deleteOne = async () => { registro = undefined; };
process.env.BIOREFERENCIA_TOKEN = 'simulado';
global.fetch = async (url, options) => {
  llamadas++;
  if (timeout) throw new Error('timeout');
  assert.equal(new URL(url).hostname,'bioreferencia.tenebit.co');
  assert.equal(options.headers.Authorization, 'Bearer simulado');
  assert.equal(options.headers['X-Crysalia-Token'], 'simulado');
  assert.equal(options.redirect, 'error');
  enviado = JSON.parse(options.body);
  return {ok:true,status:200,json:async()=>({success:true,quote_id:'cot-1',contact_id:'p-1',accion:'creado'})};
};
async function llamar(accion, data=body, userId=medicoId) {
  const res = {code:200,set(){},status(n){this.code=n;return this},json(json){return {code:this.code,json}}};
  return gestionarBio({params:{accion},body:data,userId},res);
}
(async()=>{
  assert.equal((await llamar('vista-previa',body,'otro')).code,403);
  assert.equal((await llamar('vista-previa',{...body,examenes:[]})).code,400);
  perfil.paisResidencia = '170 - COLOMBIA';
  for (const [municipio, esperado] of [['05001 - MEDELLÍN','Antioquia'],['Sin código',''],['00000 - Prueba','']]) {
    perfil.municipioResidencia = municipio;
    assert.equal((await llamar('vista-previa')).json.datos.paciente.departamento,esperado);
  }
  perfil.municipioResidencia = '76001 - Cali';
  const {json: preview} = await llamar('vista-previa');
  assert.equal(preview.datos.paciente.departamento,'Valle del Cauca');
  assert.equal(preview.datos.paciente.tipoDocumento,'PPT');
  assert.equal(preview.datos.paciente.ciudad,'Cali');
  assert.equal(llamadas,0);
  const ubicacion = {ciudad:'Cali',direccion:perfil.direccion,departamento:'Valle del Cauca'};
  const orden = {...body,version:preview.version,ubicacion};
  assert.equal((await llamar('enviar',{...orden,examenes:[{codigo:'X',nombre:'Otro'}]})).code,409);
  assert.equal((await llamar('enviar',{...orden,ubicacion:{}})).code,400);
  assert.equal(llamadas,0);
  await Promise.all([llamar('enviar',orden),llamar('enviar',orden)]);
  assert.equal(registro.quoteId,'cot-1');
  assert.deepEqual(enviado,JSON.parse(JSON.stringify({...preview.datos,paciente:{...preview.datos.paciente,...ubicacion}})));
  assert.equal((await llamar('enviar',orden)).json.anterior,true);
  assert.equal(llamadas,1);
  registro=undefined;
  timeout=true;
  assert.equal((await llamar('enviar',orden)).code,502);
  assert.equal((await llamar('enviar',orden)).code,409);
  assert.equal(llamadas,2);
  console.log('OK BioReferencia: permisos, vista previa, envío, concurrencia y timeout simulados.');
})().catch(e=>{console.error(e);process.exitCode=1;});
