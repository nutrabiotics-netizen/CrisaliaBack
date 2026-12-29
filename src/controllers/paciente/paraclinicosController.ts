import { Response } from 'express';
import Paraclinico from '../../models/Paraclinico';
import Paciente from '../../models/Paciente';
import Interrogatorio from '../../models/Interrogatorio';
import Cita from '../../models/Cita';
import { AuthRequest } from '../../middleware/auth';
import { uploadBinary, firmarAdjuntosFase2, buildParaclinicoKey, uploadBinaryAndGetPublicUrl } from '../../utils/s3Documents';
import { createHash } from 'crypto';
import { emitirOrientacion } from '../../services/paraclinicos/orientacionFase2';
import { prepararInforme, analizarLaboratorio, RevisionNecesaria } from '../../services/paraclinicos/laboratorioFase2';
import { extraerParaclinicoOcr, leerInformeFase2 } from '../../services/paraclinicos/paraclinicoOcrService';
import { crearNotificacionMedico } from '../../utils/notificacionHelper';

async function resolverMedicoPaciente(pacienteId: string): Promise<string | null> {
  const cita = await Cita.findOne({ pacienteId }).sort({ createdAt: -1 }).select('medicoId').lean();
  return cita?.medicoId ? String(cita.medicoId) : null;
}

const ALLOWED_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);

function mimeToTipo(mime: string): 'pdf' | 'imagen' | null {
  if (mime === 'application/pdf') return 'pdf';
  if (mime.startsWith('image/')) return 'imagen';
  return null;
}

export const obtenerParaclinicos = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const pacienteId = req.userId;
    if (!pacienteId) {
      res.status(401).json({ mensaje: 'No autorizado' });
      return;
    }

    const paraclinicos = await Paraclinico.find({ pacienteId }).sort({ fecha: -1 }).select('+archivoFase2Key').lean();
    await firmarAdjuntosFase2(paraclinicos);
    res.json(paraclinicos);
  } catch (error) {
    console.error('Error al obtener paraclínicos:', error);
    res.status(500).json({ mensaje: 'Error al obtener los paraclínicos' });
  }
};

export const subirParaclinico = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const pacienteId = req.userId;
    if (!pacienteId) {
      res.status(401).json({ mensaje: 'No autorizado' });
      return;
    }

    const { nombre, tipo, tamañoBytes, urlArchivo, notasPaciente } = req.body;

    // Validación básica
    if (!nombre || !tipo || !tamañoBytes || !urlArchivo) {
      res.status(400).json({ mensaje: 'Faltan campos requeridos: nombre, tipo, tamañoBytes, urlArchivo' });
      return;
    }

    const nuevoParaclinico = new Paraclinico({
      pacienteId,
      nombre,
      tipo,
      tamañoBytes,
      urlArchivo,
      notasPaciente,
      fecha: new Date(),
      revisadoPorMedico: false,
      ocrEstado: 'omitido',
      ocrError: 'Registro manual sin archivo; no se ejecutó OCR.'
    });

    await nuevoParaclinico.save();
    res.status(201).json(nuevoParaclinico);

    // Notificar al médico in-app
    const medicoIdResuelto = await resolverMedicoPaciente(String(pacienteId));
    if (medicoIdResuelto) {
      const pac = await Paciente.findById(pacienteId).select('nombre apellido').lean();
      const nombrePac = pac ? `${(pac as any).nombre ?? ''} ${(pac as any).apellido ?? ''}`.trim() : 'El paciente';
      void crearNotificacionMedico({
        medicoId: medicoIdResuelto,
        tipo: 'resultados_cargados',
        categoria: 'laboratorios_resultados',
        titulo: 'Resultados de laboratorio cargados',
        cuerpo: `${nombrePac} subió nuevos resultados de laboratorio pendientes de revisión.`,
        requiereAccion: true,
        accionUrl: `/medico/pacientes?pacienteId=${String(pacienteId)}&modal=laboratorios`,
        accionLabel: 'Ver resultados',
        pacienteId: String(pacienteId),
        pacienteNombre: nombrePac,
      });
    }
  } catch (error) {
    console.error('Error al subir paraclínico:', error);
    res.status(500).json({ mensaje: 'Error al registrar el paraclínico' });
  }
};

/** Subida real: archivo en multipart (campo `archivo`), opcional `notasPaciente`. Requiere multer antes. */
export const subirParaclinicoArchivo = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const pacienteId = req.userId;
    if (!pacienteId) {
      res.status(401).json({ mensaje: 'No autorizado' });
      return;
    }

    const file = req.file;
    if (!file || !file.buffer) {
      res.status(400).json({ mensaje: 'Debes enviar un archivo en el campo "archivo"' });
      return;
    }

    const mime = file.mimetype || '';
    if (!ALLOWED_MIMES.has(mime)) {
      res.status(400).json({ mensaje: 'Solo se permiten PDF, JPG, PNG o WebP' });
      return;
    }

    const tipo = mimeToTipo(mime);
    if (!tipo) {
      res.status(400).json({ mensaje: 'Tipo de archivo no soportado' });
      return;
    }

    const paciente = await Paciente.findById(pacienteId).select('numeroDocumento nombre apellido sexoBiologico').lean();
    const numeroDoc = paciente?.numeroDocumento || pacienteId;

    const notasPaciente =
      typeof req.body?.notasPaciente === 'string' && req.body.notasPaciente.trim()
        ? req.body.notasPaciente.trim()
        : undefined;

    const nombreMostrado =
      typeof req.body?.nombreDocumento === 'string' && req.body.nombreDocumento.trim()
        ? req.body.nombreDocumento.trim()
        : file.originalname || 'documento';

    if (req.body?.fase2 === 'true') {
      if (!paciente) { res.status(404).json({mensaje:'Perfil no disponible.'}); return; }
      try {
        const entrevista = req.body.interrogatorioId;
        const generacion = Number(req.body.generacion ?? 0);
        if (typeof entrevista !== 'string' || !/^[a-f0-9]{24}$/i.test(entrevista) || !Number.isSafeInteger(generacion)) {
          res.status(400).json({mensaje:'Reabre la entrevista para adjuntar archivos.'}); return;
        }
        const actual = await Interrogatorio.findOne({_id:entrevista,pacienteId,estado:{$ne:'completado'}})
          .select('fase2Generacion fase2Reinicio').lean();
        if (!actual || actual.fase2Reinicio?.pendiente || (actual.fase2Generacion ?? 0) !== generacion) {
          res.status(409).json({mensaje:'Reabre la entrevista para adjuntar archivos.'}); return;
        }
        const externo = req.body.deOtraPersona === 'true';
        const hash = createHash('sha256').update(file.buffer).digest('hex');
        // Un adjunto expresamente externo nunca reutiliza una lectura clínica.
        const fase2Hash = externo ? 'externo-' + hash : hash;
        const filtro = { pacienteId, fase2Hash };
        let doc = await Paraclinico.findOne(filtro).select('+lecturaFase2');
        let ocr: Awaited<ReturnType<typeof leerInformeFase2>> | undefined;
        let informe: ReturnType<typeof prepararInforme> | undefined;
        if (!externo) {
          try {
            ocr = await leerInformeFase2(file.buffer, tipo);
            informe = prepararInforme(ocr.texto, paciente);
          } catch (error) {
            // Si el OCR falla o los datos discrepan, conservar únicamente el adjunto.
            if (!(error instanceof RevisionNecesaria)) console.warn('[Fase2] Archivo sin lectura automática');
          }
        }
        if (!doc) {
          const key = buildParaclinicoKey(String(pacienteId), fase2Hash, mime);
          const base = { ...filtro, tipo, tamañoBytes:file.size, notasPaciente, interrogatoriosFase2:[entrevista], ocrEstado:'omitido' };
          if (informe?.verificado && ocr) {
            const urlArchivo = await uploadBinaryAndGetPublicUrl(file.buffer, key, mime);
            doc = await Paraclinico.create({ ...base, nombre:nombreMostrado, urlArchivo,
              estadoVerificacion:'verificado', ocrTextoPlano:ocr.texto, ocrMetodo:ocr.metodo });
          } else {
            await uploadBinary(file.buffer,key,mime,true);
            doc = await Paraclinico.create({ ...base, nombre: (externo ? 'Referencia externa · ' : 'Por verificar · ') + nombreMostrado,
              estadoVerificacion:'pendiente', archivoFase2Key:key });
          }
        } else {
          await Paraclinico.updateOne({_id:doc._id,pacienteId},{$addToSet:{interrogatoriosFase2:entrevista}});
        }
        if (!informe?.verificado || doc.estadoVerificacion === 'pendiente') {
          let orientacion: string | undefined;
          if (informe && !informe.verificado) {
            try {
              const lectura = await analizarLaboratorio(informe.contenido);
              if (lectura.temas?.length) orientacion = emitirOrientacion(String(pacienteId),entrevista,generacion,lectura.temas);
            } catch { console.warn('[Fase2] Adjunto guardado sin temas provisionales'); }
          }
          res.status(201).json({adjuntoId:doc._id,orientacion,estado:'pendiente'});
          return;
        }
        const contenido = informe.contenido;
        const avisar = async (urgente:boolean) => {
          const cita = await Cita.findOne({ pacienteId, estado: { $in:['confirmada','en_espera','en_consulta','completada'] } })
            .sort({createdAt:-1}).select('medicoId').lean();
          if (cita?.medicoId) await crearNotificacionMedico({
            medicoId:String(cita.medicoId), pacienteId:String(pacienteId),
            tipo:urgente?'alerta_medica':'resultados_cargados', categoria:'laboratorios_resultados',
            titulo:urgente?'Posible valor crítico pendiente de verificación':'Resultados de laboratorio cargados',
            cuerpo:urgente?'Revisa de inmediato el informe en la plataforma.':'Hay un nuevo informe pendiente de revisión.',
            requiereAccion:true, accionUrl:'/medico/pacientes?pacienteId='+pacienteId+'&modal=laboratorios'
          });
        };
        if (!doc.lecturaFase2) {
          const bandera = /\b(?:valor|resultado|alerta)\s+cr[ií]tic[oa]\b/i.test(contenido);
          if (bandera) void avisar(true).catch(()=>console.warn('Aviso de laboratorio pendiente'));
          const lectura = await analizarLaboratorio(contenido);
          lectura.posibleCritico ||= bandera;
          doc.lecturaFase2 = lectura;
          doc.ocrValores = lectura.valores;
          doc.tipoDocumento = lectura.tipoDocumento;
          doc.ocrEstado = 'listo';
          await doc.save();
          if (!bandera) void avisar(lectura.posibleCritico).catch(()=>console.warn('Aviso de laboratorio pendiente'));
        }
        res.status(201).json({_id:doc._id, posibleCritico:doc.lecturaFase2.posibleCritico});
      } catch (error) {
        const revision = error instanceof RevisionNecesaria;
        res.status(revision?422:503).json({mensaje:revision?error.message:
          'No se pudo completar la lectura del informe. Vuelve a intentarlo. No se ha incorporado al interrogatorio.'});
      }
      return;
    }

    const key = buildParaclinicoKey(numeroDoc, file.originalname || 'documento', mime);
    let urlArchivo: string;
    try {
      urlArchivo = await uploadBinaryAndGetPublicUrl(file.buffer, key, mime);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[subirParaclinicoArchivo] S3:', msg);
      res.status(503).json({
        mensaje:
          'No se pudo guardar el archivo en almacenamiento. Verifica AWS_S3_DOCUMENTS_BUCKET y credenciales.'
      });
      return;
    }

    const ocr = await extraerParaclinicoOcr(file.buffer, mime, tipo);

    const doc = new Paraclinico({
      pacienteId,
      nombre: nombreMostrado,
      tipo,
      tamañoBytes: file.size,
      urlArchivo,
      notasPaciente,
      fecha: new Date(),
      revisadoPorMedico: false,
      ocrTextoPlano: ocr.ocrTextoPlano,
      ocrValores: ocr.ocrValores,
      ocrEstado: ocr.ocrEstado,
      ocrMetodo: ocr.ocrMetodo,
      ocrError: ocr.ocrError,
      tipoDocumento: ocr.tipoDocumento
    });

    await doc.save();
    res.status(201).json(doc);

    // Notificar al médico in-app
    const medicoIdResuelto = await resolverMedicoPaciente(String(pacienteId));
    if (medicoIdResuelto) {
      const pac = await Paciente.findById(pacienteId).select('nombre apellido').lean();
      const nombrePac = pac ? `${(pac as any).nombre ?? ''} ${(pac as any).apellido ?? ''}`.trim() : 'El paciente';
      void crearNotificacionMedico({
        medicoId: medicoIdResuelto,
        tipo: 'resultados_cargados',
        categoria: 'laboratorios_resultados',
        titulo: 'Resultados de laboratorio cargados',
        cuerpo: `${nombrePac} subió nuevos resultados de laboratorio pendientes de revisión.`,
        requiereAccion: true,
        accionUrl: `/medico/pacientes?pacienteId=${String(pacienteId)}&modal=laboratorios`,
        accionLabel: 'Ver resultados',
        pacienteId: String(pacienteId),
        pacienteNombre: nombrePac,
      });
    }
  } catch (error) {
    console.error('Error al subir paraclínico (archivo):', error);
    res.status(500).json({ mensaje: 'Error al registrar el paraclínico' });
  }
};

export const eliminarParaclinico = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const pacienteId = req.userId;
    const { id } = req.params;

    if (!pacienteId) {
      res.status(401).json({ mensaje: 'No autorizado' });
      return;
    }

    const paraclinico = await Paraclinico.findOne({ _id: id, pacienteId });
    if (!paraclinico) {
      res.status(404).json({ mensaje: 'Paraclínico no encontrado o no autorizado para eliminarlo' });
      return;
    }

    await paraclinico.deleteOne();
    res.json({ mensaje: 'Paraclínico eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar paraclínico:', error);
    res.status(500).json({ mensaje: 'Error al eliminar el paraclínico' });
  }
};

/**
 * GET /api/paciente/paraclinicos/analisis-evolutivo
 * Obtiene todos los paraclínicos del paciente en orden cronológico,
 * los analiza con IA (rangos funcionales) y persiste semaforo/tendencia/analisisIA.
 */
export const obtenerAnalisisEvolutivo = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const pacienteId = req.userId;
    if (!pacienteId) {
      res.status(401).json({ mensaje: 'No autorizado' });
      return;
    }

    // Cargar todos los paraclínicos cronológicamente
    const docs = await Paraclinico.find({ pacienteId, estadoVerificacion: { $ne: 'pendiente' } }).sort({ fecha: 1 }).lean();

    if (docs.length === 0) {
      res.json({
        success: true,
        lineaTemporal: [],
        tendencias: [],
        semaforoPorExamen: {},
        correlacionAnamnesis: [],
        conversionesAplicadas: []
      });
      return;
    }

    // Invocar análisis IA (importación dinámica para no aumentar cold start)
    const { AIService } = await import('../../services/ai/AIService');
    const analisis = await AIService.analizarParaclinicos({ pacienteId });

    // Calcular tendencia por examen comparando semáforos en la línea temporal
    const tendenciasPorExamen: Record<string, string> = {};
    if (analisis.lineaTemporal?.length) {
      // Agrupa mediciones del mismo examen
      const grupos: Record<string, { fecha: string; semaforo: string }[]> = {};
      for (const item of analisis.lineaTemporal) {
        if (!grupos[item.examen]) grupos[item.examen] = [];
        grupos[item.examen].push({ fecha: item.fecha, semaforo: item.semaforo });
      }
      const nivelNum = (s: string) => s === 'verde' ? 2 : s === 'amarillo' ? 1 : 0;
      for (const [examen, mediciones] of Object.entries(grupos)) {
        if (mediciones.length < 2) {
          tendenciasPorExamen[examen] = 'estable';
          continue;
        }
        const sorted = [...mediciones].sort((a, b) => a.fecha.localeCompare(b.fecha));
        const primero = nivelNum(sorted[0].semaforo);
        const ultimo = nivelNum(sorted[sorted.length - 1].semaforo);
        tendenciasPorExamen[examen] = ultimo > primero ? 'mejorando' : ultimo < primero ? 'empeorando' : 'estable';
      }
    }

    // Persistir semaforo, tendencia y analisisIA en cada documento
    if (analisis.lineaTemporal?.length) {
      const updates = analisis.lineaTemporal.map((item) =>
        Paraclinico.updateMany(
          { pacienteId, nombre: { $regex: item.examen, $options: 'i' } },
          {
            $set: {
              semaforo: item.semaforo as 'verde' | 'amarillo' | 'rojo',
              tendencia: (tendenciasPorExamen[item.examen] || 'estable') as 'mejorando' | 'estable' | 'empeorando',
              analisisIA: item.hallazgo
            }
          }
        )
      );
      await Promise.allSettled(updates);
    }

    res.json({
      success: true,
      lineaTemporal: analisis.lineaTemporal || [],
      tendencias: Object.entries(tendenciasPorExamen).map(([examen, tendencia]) => ({ examen, tendencia })),
      semaforoPorExamen: Object.fromEntries(
        (analisis.lineaTemporal || []).map((i) => [i.examen, i.semaforo])
      ),
      correlacionAnamnesis: analisis.correlacionAnamnesis || [],
      conversionesAplicadas: analisis.conversionesAplicadas || [],
      totalDocumentos: docs.length
    });
  } catch (error) {
    console.error('[ParaclinicosController] analisis-evolutivo:', error);
    res.status(500).json({ mensaje: 'Error al generar el análisis evolutivo.' });
  }
};

