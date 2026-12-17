const assert = require('node:assert/strict');
const test = require('node:test');
require('ts-node/register/transpile-only');
const { Types } = require('mongoose');
const { listarSeguimiento } = require('../src/controllers/medico/seguimiento/seguimientoController');
const modelo = nombre => require('../src/models/' + nombre).default;
const medico = new Types.ObjectId();

async function cargar(t, cantidad, vista) {
  const ids = Array.from({length:cantidad},()=>new Types.ObjectId());
  const compartidos = ids.slice(-2).map((pacienteId,i)=>({pacienteId,secciones:[i?'interrogatorio':'paraclinicos']}));
  const conCita = ids.slice(0,-2);
  let consultas=0;
  const query = rows=>({select:()=>({lean:async()=>rows})});
  const simular = (nombre,metodo,fn)=>t.mock.method(modelo(nombre),metodo,(...args)=>{
    consultas++;
    return fn(...args);
  });
  const propietario = filtro=>assert.equal(String(filtro.medicoId),String(medico));
  simular('Cita','distinct',(_,f)=>{propietario(f);return conCita});
  simular('CompartirHistorial','find',f=>{
    propietario(f);
    assert.equal(f.activo,true);
    return query(compartidos);
  });
  simular('Paciente','find',f=>{
    assert.deepEqual(f._id.$in,ids);
    return query(ids.map(_id=>({_id,nombre:'Ficticio'})).reverse());
  });
  simular('Cita','find',f=>{
    propietario(f);
    assert.deepEqual(f.pacienteId.$in,ids);
    return query(['15:30','09:30'].map(hora=>({pacienteId:ids[1],hora,fecha:new Date('2099-05-05'),estado:'confirmada'})));
  });
  simular('Cita','aggregate',p=>{
    propietario(p[0].$match);
    return [{_id:ids[0],cita:{tipo:'control'}}];
  });
  simular('HistoriaClinica','aggregate',p=>{
    propietario(p[0].$match);
    return [{_id:ids[1],total:4}];
  });
  simular('Interrogatorio','aggregate',p=>{
    assert.deepEqual(p[0].$match.pacienteId.$in,[...conCita,ids.at(-1)]);
    assert.equal(p[1].$sort.createdAt,-1);
    const campos = p[2].$group.resumen.$first;
    assert.equal('motivo' in campos, vista==='pacientes');
    if (vista==='pacientes') {
      assert.equal(campos.motivo.s03_sintomas_tabla,'$respuestas.s03_sintomas_tabla');
      assert.equal(campos.motivo.sintoma_principal,'$respuestas.sintoma_principal');
    }
    for (const key of ['respuestas','historiaClinica','analisisIA','observacionesIA']) assert.ok(!(key in campos));
    return [{_id:ids[0],resumen:{_id:'preconsulta'}}];
  });
  simular('Paraclinico','aggregate',p=>{
    assert.deepEqual(p[0].$match.pacienteId.$in,[...conCita,ids.at(-2)]);
    assert.deepEqual(p[1].$group.pendientes,{$sum:{$cond:['$revisadoPorMedico',0,1]}});
    return [{_id:ids[1],total:3,pendientes:2}];
  });
  let data;
  await listarSeguimiento({userId:String(medico),query:{vista}},{json:r=>{data=r.data}});
  assert.equal(data.length,cantidad);
  assert.equal(consultas,cantidad===0?2:vista?6:7);
  if(!cantidad)return;
  assert.equal(data[1].proximaCita.hora,'09:30');
  assert.equal(data[0].proximaCita,null);
  assert.equal(data[0].anamnesis._id,'preconsulta');
  assert.equal(data[1].anamnesis,null);
  assert.deepEqual(data.at(-1).historialCompartido.secciones,['interrogatorio']);
  if(vista){
    assert.deepEqual(data[0].paraclinicos,{total:0,pendientes:0});
    assert.deepEqual(data[1].paraclinicos,{total:3,pendientes:2});
  }else{
    assert.equal(data[0].ultimaCita.tipo,'control');
    assert.equal(data[1].totalHistoriasClinicas,4);
  }
}
for(const vista of ['dashboard','pacientes',undefined]){
  for(const n of [0,50,500])test((vista||'seguimiento general')+' con '+n+' pacientes',t=>cargar(t,n,vista));
}
