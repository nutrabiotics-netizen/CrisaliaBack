import { createHash } from 'crypto';
import Paraclinico, { type IParaclinico } from '../../models/Paraclinico';
import { contextoMedico, entradaResumen, resumirParaclinico } from './resumenMedico';

export const camposResumen = 'pacienteId ocrValores +lecturaFase2 +resumenMedico';
type Documento = Pick<IParaclinico, 'pacienteId' | 'ocrValores' | 'lecturaFase2' | 'resumenMedico'>;
const enCurso = new Map<string, Promise<string>>();

export async function obtenerResumenMedico(doc: Documento, id: string, entrevista: string, respuestas: Record<string, any>) {
  const lectura = doc.lecturaFase2 || {valores:doc.ocrValores || []};
  const entrada = entradaResumen(lectura, contextoMedico(respuestas));
  const huella = createHash('sha256').update(JSON.stringify([1,entrevista,entrada])).digest('hex');
  if (doc.resumenMedico?.huella === huella && doc.resumenMedico.texto) return doc.resumenMedico.texto;

  // Una apertura de la vista médica puede coincidir con el trabajo de fondo.
  const clave = [doc.pacienteId,id,huella].join(':');
  const activa = enCurso.get(clave);
  if (activa) return activa;
  const tarea = resumirParaclinico(entrada).then(async texto => {
    const escritura = await Paraclinico.updateOne({
      _id:id, pacienteId:doc.pacienteId, estadoVerificacion:{$ne:'pendiente'}, ocrEstado:'listo'
    }, {$set:{resumenMedico:{huella,texto}}});
    if (escritura.matchedCount === 0) throw Error('Paraclínico no disponible');
    return texto;
  });
  enCurso.set(clave,tarea);
  try { return await tarea; } finally { enCurso.delete(clave); }
}
