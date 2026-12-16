import { Router, Response } from 'express';
import { authenticate, authorize, AuthRequest } from '../../middleware/auth';
import { UserRole } from '../../types';
import { recomendarMedicamentosConsulta, INSTRUCCIONES_CONCENTRACION_RECOMENDACIONES } from '../../services/ai/crisaliaAgentService';
import { invokeBedrockText } from '../../services/ai/bedrockTextService';
import Interrogatorio from '../../models/Interrogatorio';
import Paciente from '../../models/Paciente';
import Cups2026 from '../../models/Cups2026';
import { cargarClasificadorProductos } from '../../services/ai/catalogoClasificacionService';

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
    const disconnected = () => { if (!res.writableEnded) abort.abort(); };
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
      const { pacienteId, transcripcion } = req.body as {
        citaId?: string;
        pacienteId?: string;
        transcripcion?: string;
      };

      // Construir contexto desde Interrogatorio del paciente
      let inputAgent: Parameters<typeof recomendarMedicamentosConsulta>[0] = {
        transcripcion: transcripcion?.trim(),
      };

      if (pacienteId) {
        const [paciente, interrogatorio] = await Promise.all([
          Paciente.findById(pacienteId).lean(),
          Interrogatorio.findOne({ pacienteId }).sort({ updatedAt: -1 }).lean(),
        ]);

        if (paciente) {
          const p = paciente as any;
          inputAgent.pacienteNombre = `${p.nombre} ${p.apellido}`.trim();
          inputAgent.sexo = p.sexoBiologico;
          if (p.fechaNacimiento) {
            inputAgent.edad = Math.floor((Date.now() - new Date(p.fechaNacimiento).getTime()) / 31557600000);
          }
        }

        if (interrogatorio) {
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

      if (!inputAgent.transcripcion && !inputAgent.motivoConsulta) {
        return complete({ medicamentos: [], suplementos: [], habitos: [], laboratorios: [] });
      }

      const clasificador = await cargarClasificadorProductos();
      inputAgent.instruccionesClasificacion = clasificador.instrucciones;
      let result: { medicamentos: any[]; suplementos: any[]; habitos: any[]; laboratorios: any[] };
      try {
        result = await recomendarMedicamentosConsulta({ ...inputAgent, timeoutMs: 600000,
          ...(streaming ? { signal: abort.signal, onItem: (category, item) => {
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
        if (abort.signal.aborted) throw agentErr;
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
      // Enriquecer laboratorios con código CUPS desde la BD
      const laboratoriosEnriquecidos = await Promise.all(
        (result.laboratorios || []).map(async (lab: any) => {
          if (lab.codigoCups) return lab;
          if (!lab.nombre) return lab;
          try {
            const palabras = lab.nombre.replace(/[^\w\sáéíóúñ]/gi, '').trim()
              .split(/\s+/).filter((w: string) => w.length > 3).slice(0, 3);
            if (!palabras.length) return lab;
            const regex = new RegExp(palabras.join('.*'), 'i');
            const cups = await Cups2026.findOne({ nombre: { $regex: regex } }).lean();
            if (cups) return { ...lab, codigoCups: (cups as any).codigo, nombre: (cups as any).nombre };
          } catch { /* ignorar */ }
          return lab;
        })
      );

      const clasificado = clasificador.resultado({ ...result, laboratorios: laboratoriosEnriquecidos });
      console.log('[RecomendacionIA] categorias verificadas', {
        medicamentos: clasificado.medicamentos.length, suplementos: clasificado.suplementos.length,
        pendientes: clasificado.pendientesClasificacion?.length || 0,
      });
      return complete(clasificado);
    } catch (err: any) {
      console.error('[RecomendacionIA] error:', err.message);
      if (streaming) {
        send({ type: 'error', message: 'No se pudieron completar las sugerencias. Vuelve a intentarlo.' });
        res.end();
        return res;
      }
      return res.status(500).json({ error: err.message, medicamentos: [], suplementos: [], habitos: [], laboratorios: [] });
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      res.off('close', disconnected);
    }
  }
);

export default router;
