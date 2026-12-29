import { createHmac, timingSafeEqual } from 'crypto';

// Transporte efímero de temas, sin nombres, resultados ni identificadores en el cuerpo.
function firma(paciente:string, entrevista:string, generacion:number, cuerpo:string) {
  const secret=process.env.JWT_SECRET;
  if (!secret) throw Error('Configuración de firma no disponible');
  return createHmac('sha256',secret).update(JSON.stringify(['orientacion-lab-v1',paciente,entrevista,generacion,cuerpo])).digest();
}
export function emitirOrientacion(paciente:string, entrevista:string, generacion:number, temas:string[]) {
  const cuerpo=Buffer.from(JSON.stringify({temas,vence:Date.now()+3600000})).toString('base64url');
  return cuerpo+'.'+firma(paciente,entrevista,generacion,cuerpo).toString('base64url');
}
export function recuperarOrientacion(paciente:string, entrevista:string, generacion:number, referencia:string):string[] {
  const [cuerpo,mac,...extra]=referencia.split('.');
  if (!mac || extra.length) throw Error('Referencia inválida');
  const esperado=firma(paciente,entrevista,generacion,cuerpo);
  const recibido=Buffer.from(mac,'base64url');
  if (esperado.length!==recibido.length || !timingSafeEqual(esperado,recibido)) throw Error('Firma inválida');
  const datos=JSON.parse(Buffer.from(cuerpo,'base64url').toString());
  if (datos.vence<=Date.now()) throw Error('Referencia vencida');
  return datos.temas;
}
