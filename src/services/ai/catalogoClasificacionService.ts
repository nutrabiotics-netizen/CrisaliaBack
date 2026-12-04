import Material from '../../models/Material';
import { crearClasificadorProductos, type MaterialClasificable } from './clasificacionProductos';

let cached: { expires: number; value: ReturnType<typeof crearClasificadorProductos> } | undefined;
let pending: Promise<ReturnType<typeof crearClasificadorProductos>> | undefined;

/** Una lectura compartida del catálogo; no genera otra llamada de IA ni consulta datos clínicos. */
export async function cargarClasificadorProductos() {
  if (cached && cached.expires > Date.now()) return cached.value;
  if (pending) return pending;
  pending = (async () => {
    const materiales = await Material.find({ activo: true })
      .select('codigo nombre marca categoria registroSanitario -_id').maxTimeMS(5000).lean().exec();
    const value = crearClasificadorProductos(materiales as MaterialClasificable[]);
    cached = { value, expires: Date.now() + 300_000 };
    return value;
  })();
  try { return await pending; } finally { pending = undefined; }
}
