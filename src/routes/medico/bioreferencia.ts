import { Router, Response } from 'express';
import { createHash } from 'crypto';
import mongoose from 'mongoose';
import { authenticate, authorize, AuthRequest } from '../../middleware/auth';
import { UserRole } from '../../types';
import Cita from '../../models/Cita';
import Paciente from '../../models/Paciente';
import Medico from '../../models/Medico';

const router = Router();
const endpoint = 'https://bioreferencia.tenebit.co/index.php?entryPoint=CrysaliaIntegration';
const documentos = new Set('CC TI CE PA PAS RC NIT PPT RU NU MS AS CD CN'.split(' '));
// Los dos primeros dígitos del municipio DIVIPOLA identifican el departamento o distrito.
const departamentos: Record<string, string> = {
  '05': 'Antioquia', '08': 'Atlántico', '11': 'Bogotá, D.C.', '13': 'Bolívar',
  '15': 'Boyacá', '17': 'Caldas', '18': 'Caquetá', '19': 'Cauca', '20': 'Cesar',
  '23': 'Córdoba', '25': 'Cundinamarca', '27': 'Chocó', '41': 'Huila', '44': 'La Guajira',
  '47': 'Magdalena', '50': 'Meta', '52': 'Nariño', '54': 'Norte de Santander',
  '63': 'Quindío', '66': 'Risaralda', '68': 'Santander', '70': 'Sucre', '73': 'Tolima',
  '76': 'Valle del Cauca', '81': 'Arauca', '85': 'Casanare', '86': 'Putumayo',
  '88': 'Archipiélago de San Andrés, Providencia y Santa Catalina', '91': 'Amazonas',
  '94': 'Guainía', '95': 'Guaviare', '97': 'Vaupés', '99': 'Vichada',
};
const texto = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const idValido = (v: unknown) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const error = (res: Response, status: number, message: string) => res.status(status).json({ message });

// La clave primaria de Mongo reserva una única cotización por cita incluso entre procesos.
export const EnvioBio = mongoose.model('EnvioBioReferencia', new mongoose.Schema({
  _id: mongoose.Schema.Types.ObjectId,
  medicoId: mongoose.Schema.Types.ObjectId,
  pacienteId: mongoose.Schema.Types.ObjectId,
  estado: { type: String, required: true },
  huella: String, quoteId: String, contactId: String, accion: String,
}, { timestamps: true }));

export async function gestionarBio(req: AuthRequest, res: Response) {
  res.set('Cache-Control', 'no-store');
  const { citaId, pacienteId, examenes, version, ubicacion } = req.body ?? {};
  const enviar = req.params.accion === 'enviar';
  if ((!enviar && req.params.accion !== 'vista-previa') || !req.userId ||
      !idValido(citaId) || !idValido(pacienteId)) return error(res, 400, 'Falta identificar la cita y el paciente.');
  const filtro = { _id: citaId, medicoId: req.userId, pacienteId };
  if (!await Cita.exists({ ...filtro, estado: { $nin: ['cancelada', 'completada'] } }))
    return error(res, 403, 'La cita no está disponible para este envío.');
  const anterior = await EnvioBio.findById(citaId).lean();
  if (anterior) {
    if (anterior.estado === 'enviado') return res.json({ quoteId: anterior.quoteId, anterior: true });
    return error(res, 409, 'Ya hay un envío en curso o sin confirmar. Verifica la cotización con BioReferencia antes de repetirlo.');
  }
  if (!Array.isArray(examenes) || !examenes.length || examenes.length > 200 ||
      examenes.some(e => !texto(e?.codigo) || !texto(e?.nombre) || e.codigo.length > 80 || e.nombre.length > 500))
    return error(res, 400, 'Revisa los laboratorios. Cada examen debe tener código CUPS y nombre.');
  const [p, m] = await Promise.all([
    Paciente.findById(pacienteId).select('tipoDocumento numeroDocumento primerNombre segundoNombre primerApellido segundoApellido nombre apellido fechaNacimiento sexoBiologico direccion municipioResidencia lugarResidencia paisResidencia telefono email').lean(),
    Medico.findById(req.userId).select('nombre apellido').lean(),
  ]);
  if (!p || !m) return error(res, 404, 'No se encontró el perfil del paciente o del médico.');
  const tipo = texto(p.tipoDocumento).toUpperCase();
  const tipoDocumento = tipo === 'PT' ? 'PPT' : tipo === 'NV' ? 'CN' : tipo;
  const sexo = p.sexoBiologico === 'masculino' ? 'M' : p.sexoBiologico === 'femenino' ? 'F' : '';
  const municipio = texto(p.municipioResidencia) || texto(p.lugarResidencia);
  const pais = texto(p.paisResidencia);
  const colombiano = !pais || /^(?:170|CO|COL|COLOMBIA)(?:\s*-|$)/i.test(pais);
  const divipola = colombiano && /^(\d{2})\d{3}(?:\s*[-–]\s*|$)/.exec(municipio);
  const paciente = {
    tipoDocumento, numeroDocumento: texto(p.numeroDocumento),
    primerNombre: texto(p.primerNombre || p.nombre), segundoNombre: texto(p.segundoNombre) || undefined,
    primerApellido: texto(p.primerApellido || p.apellido), segundoApellido: texto(p.segundoApellido) || undefined,
    fechaNacimiento: p.fechaNacimiento?.toISOString().slice(0, 10) || '', sexo,
    telefono: texto(p.telefono) || undefined, correo: texto(p.email) || undefined,
    direccion: texto(p.direccion), ciudad: divipola ? municipio.slice(divipola[0].length) : municipio,
    departamento: divipola ? departamentos[divipola[1]] ?? '' : '',
  };
  const datos = {
    paciente, cotizacion: { medicoTratante: [m.nombre, m.apellido].filter(Boolean).join(' ') },
    examenes: examenes.map(e => ({ codigo: texto(e.codigo), nombre: texto(e.nombre) })),
  };
  const faltan = Object.entries({
    'tipo de documento compatible': documentos.has(tipoDocumento), 'número de documento': paciente.numeroDocumento,
    nombre: paciente.primerNombre, apellido: paciente.primerApellido, 'fecha de nacimiento': paciente.fechaNacimiento,
    'sexo compatible con BioReferencia': sexo,
  }).filter(([, ok]) => !ok).map(([campo]) => campo);
  const token = process.env.BIOREFERENCIA_TOKEN?.trim();
  const huella = createHash('sha256').update(JSON.stringify([filtro, datos])).digest('hex');
  if (!enviar) return res.json({ datos, version: huella, faltan, configurado: !!token });
  if (version !== huella) return error(res, 409, 'Los datos cambiaron. Cierra y vuelve a abrir la vista previa.');
  if (faltan.length) return error(res, 400, 'Revisa en el perfil del paciente los campos requeridos.');
  for (const campo of ['direccion', 'ciudad', 'departamento'] as const) {
    const valor = texto(ubicacion?.[campo]);
    if (!valor || valor.length > 200 || (campo !== 'direccion' && /^\d+$/.test(valor)))
      return error(res, 400, 'Completa la dirección, el nombre de la ciudad y el departamento.');
    paciente[campo] = valor;
  }
  if (!token) return error(res, 503, 'Falta configurar BioReferencia en el servidor.');
  try {
    await EnvioBio.create({ ...filtro, estado: 'enviando', huella });
  } catch (e: any) {
    if (e?.code === 11000) return error(res, 409, 'Ya existe un envío para esta cita. Vuelve a consultar su estado.');
    throw e;
  }
  try {
    const respuesta = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: {
        Authorization: 'Bearer ' + token,
        'X-Crysalia-Token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(datos),
    });
    if ([400, 401, 403, 422].includes(respuesta.status)) {
      await EnvioBio.deleteOne({ ...filtro, estado: 'enviando' });
      return error(res, 502, [401, 403].includes(respuesta.status)
        ? 'BioReferencia rechazó las credenciales. Revisa la configuración del servidor.'
        : 'BioReferencia rechazó la solicitud. Revisa los datos y los códigos de los exámenes.');
    }
    const resultado = await respuesta.json() as any;
    const quoteId = texto(resultado?.quote_id);
    if (!respuesta.ok || resultado?.success !== true || !quoteId) throw new Error('Sin confirmación');
    await EnvioBio.updateOne(filtro, { $set: { estado: 'enviado', quoteId,
      contactId: texto(resultado.contact_id), accion: texto(resultado.accion) } });
    return res.json({ quoteId });
  } catch {
    // Tras un timeout el proveedor podría haber creado la cotización. No repetir el POST.
    await EnvioBio.updateOne({ ...filtro, estado: 'enviando' }, { $set: { estado: 'sin_confirmar' } });
    return error(res, 502, 'No se pudo confirmar el envío. Verifica con BioReferencia si se creó la cotización.');
  }
}

router.post('/:accion', authenticate, authorize(UserRole.MEDICO), gestionarBio);
export default router;
