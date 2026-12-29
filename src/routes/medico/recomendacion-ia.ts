import { Router, Response } from 'express';
import { authenticate, authorize, AuthRequest } from '../../middleware/auth';
import { UserRole } from '../../types';
import { recomendarMedicamentosConsulta, INSTRUCCIONES_CONCENTRACION_RECOMENDACIONES } from '../../services/ai/crisaliaAgentService';
import { invokeBedrockText } from '../../services/ai/bedrockTextService';
import Interrogatorio from '../../models/Interrogatorio';
import Paciente from '../../models/Paciente';
import { enriquecerLaboratorios } from '../../services/ai/laboratoriosSugeridos';
import { cargarClasificadorProductos } from '../../services/ai/catalogoClasificacionService';
import Cita from '../../models/Cita';
import { borradorHistoricoVigente, entradaTerapeutica, filtroTrabajo, type RevisionTerapeutica } from '../../services/ai/sugerenciasTerapeuticas';
import type { ResultadoClasificado } from '../../services/ai/clasificacionProductos';

const MEDS_FALLBACK_SYSTEM = `Eres un asistente clínico de apoyo al médico. Basándote en el cuadro clínico, recomienda: medicamentos, suplementos/nutracéuticos, hábitos/alimentación y laboratorios/estudios.
${INSTRUCCIONES_CONCENTRACION_RECOMENDACIONES}
Devuelve SOLO JSON válido: {"medicamentos":[{"nombre":"...","concentracion":"...","unidadMedida":"...","dosis":"...","frecuencia":"...","indicacion":"...","componentes":"..."}],"suplementos":[{"nombre":"...","concentracion":"...","unidadMedida":"...","dosis":"...","frecuencia":"...","indicacion":"...","beneficio":"...","componentes":"..."}],"habitos":[{"categoria":"alimentacion|hidratacion|ejercicio|sueño|respiracion|otro","recomendacion":"...","razon":"..."}],"laboratorios":[{"nombre":"...","codigoCups":"código CUPS Colombia si lo conoces","tipo":"laboratorio|imagenologia|otro","indicacion":"...","prioridad":"urgente|rutina"}]}. Si no hay nada en alguna categoría devuelve array vacío.`;

const router = Router();

router.post(
  '/recomendar-medicamentos',
  authenticate,
  authorize(UserRole.MEDICO),
  async (req: AuthRequest, res: Response) => {
    const streaming = req.body?.stream === true;
    const admitePendientes = req.body?.clasificacionCatalogo === 1;
    const abort = new AbortController();
    const started = Date.now();
    let firstItemMs: number | undefined;
    let itemCount = 0;
    const send = (event: object) => {
      if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(event) + '\n');
    };
    const complete = (result: object) => {
      if (!streaming) return res.json(result);
      send({ type: 'complete', result });
      console.log('[RecomendacionIA] stream completo', { ms: Date.now() - started, firstItemMs, itemCount });
      res.end();
      return res;
    };
    let guardarRevision: ((resultado?: ResultadoClasificado, codigoError?: RevisionTerapeutica['codigoError']) => Promise<boolean>) | undefined;
    const disconnected = () => { if (!res.writableEnded && !guardarRevision) abort.abort(); };
    res.on('close', disconnected);
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    if (streaming) {
      res.status(200).set({
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      send({ type: 'start' });
      heartbeat = setInterval(() => send({ type: 'heartbeat' }), 15000);
    }
    try {
      const { pacienteId, transcripcion, interrogatorioId, citaId, entregaId, revisionFase2 } = req.body as {
        citaId?: string;
        pacienteId?: string;
        transcripcion?: string;
        interrogatorioId?: string;
        entregaId?: string;
        revisionFase2?: string;
      };

      // Construir contexto desde Interrogatorio del paciente
      let inputAgent: Parameters<typeof recomendarMedicamentosConsulta>[0] = {
        transcripcion: transcripcion?.trim(),
      };

      if (interrogatorioId) {
        if (![interrogatorioId, pacienteId, citaId].every(id => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id))
          || typeof entregaId !== 'string' || !/^[a-f\d-]{36}$/i.test(entregaId) || !req.userId
          || !await Cita.exists({ _id: citaId, medicoId: req.userId, pacienteId })) {
          throw new Error('No se pudo verificar la cita y la preconsulta.');
        }
      }
      if (pacienteId) {
        const [paciente, interrogatorio] = await Promise.all([
          Paciente.findById(pacienteId).lean(),
          interrogatorioId
            ? Interrogatorio.findOne({ _id: interrogatorioId, pacienteId }).select('+sugerenciasFase2').lean()
            : Interrogatorio.findOne({ pacienteId }).sort({ updatedAt: -1 }).lean(),
        ]);
        if (interrogatorioId && (!interrogatorio || interrogatorio.fase2Reinicio?.pendiente
          || (revisionFase2 && interrogatorio.sugerenciasFase2?.revision !== revisionFase2))) {
          throw new Error('La preconsulta ya no está disponible.');
        }

        if (paciente) {
          const p = paciente as any;
          inputAgent.pacienteNombre = `${p.nombre} ${p.apellido}`.trim();
          inputAgent.sexo = p.sexoBiologico;
          if (p.fechaNacimiento) {
            inputAgent.edad = Math.floor((Date.now() - new Date(p.fechaNacimiento).getTime()) / 31557600000);
          }
        }

        if (interrogatorio?.sugerenciasFase2) {
          if (interrogatorio.sugerenciasFase2.fechaInterrogatorioHistorico && !borradorHistoricoVigente(interrogatorio)) {
            throw new Error('La entrevista histórica ya no está vigente.');
          }
          // Separar los datos de cada cita y conservar siempre el borrador original de fase 2.
          // Al cambiar la entrevista o iniciar otra revisión dejan de ser válidas las escrituras anteriores.
          const campo = `sugerenciasFase2.consultas.${citaId}`;
          const filtro = { _id: interrogatorio._id, pacienteId, ...filtroTrabajo(interrogatorio) };
          const inicio = { id: entregaId, estado: 'procesando', iniciadoEn: new Date() };
          const reserva = await Interrogatorio.updateOne({ ...filtro, [campo + '.id']: { $ne: entregaId } },
            { $set: { [campo]: inicio } }, { timestamps: false });
          if (!reserva.matchedCount) throw new Error('La entrevista cambió antes de la revisión.');
          guardarRevision = async (resultado, codigoError) => {
            const cambio = await Interrogatorio.updateOne({ ...filtro, [campo + '.id']: entregaId, [campo + '.estado']: 'procesando' },
              { $set: { [campo]: { ...inicio, estado: resultado ? 'completado' : 'error',
                ...(resultado ? { generadoEn: new Date(), resultado } : { fallidoEn: new Date(), codigoError }) } } }, { timestamps: false });
            return !!cambio.matchedCount;
          };
          const hallazgos = req.body?.seccionesValidadas;
          const secciones = ['motivo_consulta', 'enfermedad_actual', 'antecedentes', 'revision_sistemas', 'examen_fisico']
            .filter(k => typeof hallazgos?.[k] === 'string' && hallazgos[k].trim())
            .map(k => k + ' = ' + hallazgos[k]);
          inputAgent = { transcripcion: transcripcion?.trim(), seccionesValidadas: secciones.join('\n'),
            entrevistaConfirmada: entradaTerapeutica(interrogatorio, 'revision') };
        } else if (interrogatorio) {
          const i = interrogatorio as any;
          const hc = i.historiaClinica;
          if (hc?.motivoConsulta?.motivoPrincipal) inputAgent.motivoConsulta = hc.motivoConsulta.motivoPrincipal;
          if (hc?.enfermedadActual) {
            const ea = hc.enfermedadActual;
            inputAgent.enfermedadActual = [ea.sintomas, ea.sintomasAsociados, ea.evolucion, ea.estadoActual].filter(Boolean).join('. ');
            inputAgent.medicamentosActuales = ea.medicamentosUtilizados;
          }
          if (hc?.antecedentes) {
            const ant = hc.antecedentes;
            inputAgent.antecedentes = [ant.patologicos, ant.farmacologicos].filter(Boolean).join('. ');
            inputAgent.alergias = ant.alergicos;
          }
          const analisis = i.analisisFisiologicoIA;
          if (Array.isArray(analisis) && analisis.length) {
            inputAgent.sistemasComprometidos = analisis
              .filter((a: any) => a.nivel === 'critico' || a.nivel === 'moderado')
              .map((a: any) => `${a.sistema || a.nombre} (${a.nivel})`)
              .join(', ');
          }
        }
      }

      if (!inputAgent.transcripcion && !inputAgent.motivoConsulta && !inputAgent.entrevistaConfirmada) {
        return complete({ medicamentos: [], suplementos: [], habitos: [], laboratorios: [] });
      }

      const clasificador = await cargarClasificadorProductos();
      inputAgent.instruccionesClasificacion = clasificador.instrucciones;
      let result: { medicamentos: any[]; suplementos: any[]; habitos: any[]; laboratorios: any[] };
      try {
        result = await recomendarMedicamentosConsulta({ ...inputAgent, timeoutMs: 600000,
          ...(streaming ? { signal: abort.signal, onReset: () => send({ type: 'reset' }), onItem: (category, item) => {
            const entrega = category === 'medicamentos' || category === 'suplementos'
              ? clasificador.clasificar(item) : { category, item };
            // Las pestañas anteriores no conocen esta categoría adicional.
            if (entrega.category === 'pendientesClasificacion' && !admitePendientes) return;
            if (firstItemMs === undefined) {
              firstItemMs = Date.now() - started;
              console.log('[RecomendacionIA] primer elemento', { ms: firstItemMs, category: entrega.category });
            }
            itemCount++;
            send({ type: 'item', ...entrega });
          } } : {}),
        });
      } catch (agentErr: any) {
        // Una alternativa sin las verificaciones de las dos herramientas no sustituye al borrador.
        if (abort.signal.aborted || guardarRevision) throw agentErr;
        // Retirar cualquier adelanto antes de usar la respuesta alternativa existente.
        if (streaming) send({ type: 'reset' });
        console.warn('[RecomendacionIA] Agent falló, usando Claude directo como fallback:', agentErr.message);
        const partes = [
          inputAgent.pacienteNombre && `Paciente: ${inputAgent.pacienteNombre}${inputAgent.edad ? `, ${inputAgent.edad} años` : ''}`,
          inputAgent.motivoConsulta && `Motivo: ${inputAgent.motivoConsulta}`,
          inputAgent.enfermedadActual && `Enfermedad actual: ${inputAgent.enfermedadActual}`,
          inputAgent.medicamentosActuales && `Medicamentos actuales: ${inputAgent.medicamentosActuales}`,
          inputAgent.alergias && `Alergias: ${inputAgent.alergias}`,
          inputAgent.sistemasComprometidos && `Sistemas comprometidos: ${inputAgent.sistemasComprometidos}`,
        ].filter(Boolean).join('\n');
        const raw = await invokeBedrockText(
          `${partes || '(sin datos de preconsulta)'}\n\n${inputAgent.transcripcion ? `Transcripción:\n${inputAgent.transcripcion}` : ''}`,
          { system: MEDS_FALLBACK_SYSTEM, maxTokens: 1500, temperature: 0.1 }
        );
        try {
          const start = raw.indexOf('{'); const end = raw.lastIndexOf('}');
          const parsed = start !== -1 && end > start ? JSON.parse(raw.slice(start, end + 1)) : {};
          result = {
            medicamentos:  Array.isArray(parsed.medicamentos)  ? parsed.medicamentos  : [],
            suplementos:   Array.isArray(parsed.suplementos)   ? parsed.suplementos   : [],
            habitos:       Array.isArray(parsed.habitos)       ? parsed.habitos       : [],
            laboratorios:  Array.isArray(parsed.laboratorios)  ? parsed.laboratorios  : [],
          };
        } catch {
          result = { medicamentos: [], suplementos: [], habitos: [], laboratorios: [] };
        }
      }
      const clasificado = clasificador.resultado(await enriquecerLaboratorios(result));
      if (guardarRevision && !await guardarRevision(clasificado)) throw new Error('Revisión sustituida o entrevista reiniciada.');
      console.log('[RecomendacionIA] categorias verificadas', {
        medicamentos: clasificado.medicamentos.length, suplementos: clasificado.suplementos.length,
        pendientes: clasificado.pendientesClasificacion?.length || 0,
      });
      return complete(clasificado);
    } catch (err: any) {
      const codigoError: RevisionTerapeutica['codigoError'] =
        ['FORMATO_INVALIDO', 'RESPUESTA_INCOMPLETA', 'EVALUACION_INCOMPLETA'].includes(err?.codigoError)
          ? err.codigoError : 'ERROR_REVISION';
      if (guardarRevision) await guardarRevision(undefined, codigoError)
        .catch(() => console.warn('[RecomendacionIA] no se pudo actualizar el estado de revisión'));
      console.error('[RecomendacionIA] error:', { codigoError, ms: Date.now() - started, firstItemMs, itemCount });
      const message = 'No se pudieron completar las sugerencias. Vuelve a intentarlo.';
      if (streaming) {
        send({ type: 'error', codigoError, message });
        res.end();
        return res;
      }
      return res.status(500).json({ error: message, codigoError, medicamentos: [], suplementos: [], habitos: [], laboratorios: [] });
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      res.off('close', disconnected);
    }
  }
);

export default router;
