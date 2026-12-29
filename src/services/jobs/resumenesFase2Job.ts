import { randomUUID } from 'crypto';
import Interrogatorio from '../../models/Interrogatorio';
import Paraclinico from '../../models/Paraclinico';
import { FASE_CONFIRMADA } from '../ai/sugerenciasTerapeuticas';
import { camposResumen, obtenerResumenMedico } from '../paraclinicos/generarResumenMedico';

let activo = false;
let temporizador: ReturnType<typeof setInterval> | undefined;
const MAX_INTENTOS = 3;

export async function procesarResumenesFase2() {
  if (activo) return;
  activo = true;
  try {
    const ahora = new Date(), token = randomUUID();
    // Si un proceso se interrumpe, otro puede recuperar la reserva vencida.
    const caso = await Interrogatorio.findOneAndUpdate({
      ...FASE_CONFIRMADA,
      'resumenesFase2.estado': {$in:['pendiente','procesando']},
      'resumenesFase2.disponibleEn': {$lte:ahora}
    }, {
      $set:{'resumenesFase2.estado':'procesando','resumenesFase2.token':token,
        'resumenesFase2.disponibleEn':new Date(Date.now()+720000)},
      $inc:{'resumenesFase2.intentos':1}
    }, {new:true,timestamps:false,sort:{'resumenesFase2.disponibleEn':1}})
      .select('pacienteId respuestas +resumenesFase2').lean();
    if (!caso) return;
    const intentos = caso.resumenesFase2!.intentos;
    const filtro = {_id:caso._id,...FASE_CONFIRMADA,'resumenesFase2.token':token};
    let fallo = intentos > MAX_INTENTOS;
    if (!fallo) {
      const ids = (caso.respuestas.examenes_paraclinicos || []).map((e:{paraclinicoId?:string})=>e?.paraclinicoId)
        .filter((id:unknown)=>typeof id==='string' && /^[a-f0-9]{24}$/i.test(id));
      const docs = await Paraclinico.find({pacienteId:caso.pacienteId,_id:{$in:ids},
        estadoVerificacion:{$ne:'pendiente'},ocrEstado:'listo'}).select(camposResumen).lean();
      for (const doc of docs) {
        if (!(doc.lecturaFase2?.valores || doc.ocrValores)?.length) continue;
        try {
          await obtenerResumenMedico(doc,String(doc._id),String(caso._id),caso.respuestas);
        } catch { fallo = true; } // Un error en un informe no cancela los demás.
      }
    }
    const reintentar = fallo && intentos < MAX_INTENTOS;
    await Interrogatorio.updateOne(filtro,{$set:{resumenesFase2:{
      estado:reintentar?'pendiente':fallo?'error':'completado', intentos,
      ...(reintentar && {disponibleEn:new Date(Date.now()+intentos*30000)})
    }}},{timestamps:false});
    if (fallo) console.warn('[ResumenesFase2] Lecturas pendientes de resumen', {intentos,reintentar});
  } catch {
    console.warn('[ResumenesFase2] No se pudo procesar la cola');
  } finally { activo = false; }
}

export function iniciarResumenesFase2Job() {
  if (temporizador) return;
  void procesarResumenesFase2();
  temporizador = setInterval(()=>void procesarResumenesFase2(),5000);
  temporizador.unref();
}
