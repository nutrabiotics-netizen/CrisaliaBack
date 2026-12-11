import type { TracePart } from '@aws-sdk/client-bedrock-agent-runtime';
import { CloudWatchLogsClient, CreateLogStreamCommand, PutLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';

/** Proyección explícita: excluye prompts, respuestas, parámetros, documentos y razonamiento. */
export function resumirTrazaHormonal(part: TracePart) {
  const trace = part.trace?.orchestrationTrace;
  const pre = part.trace?.preProcessingTrace;
  const post = part.trace?.postProcessingTrace;
  const failure = part.trace?.failureTrace;
  const input = trace?.invocationInput;
  const observation = trace?.observation;
  const modelInput = trace?.modelInvocationInput || pre?.modelInvocationInput || post?.modelInvocationInput;
  const modelOutput = trace?.modelInvocationOutput || pre?.modelInvocationOutput || post?.modelInvocationOutput;
  const step = input || observation || modelInput || modelOutput || failure;
  if (!step) return undefined;
  const metadata = modelOutput?.metadata || observation?.actionGroupInvocationOutput?.metadata
    || observation?.knowledgeBaseLookupOutput?.metadata || observation?.agentCollaboratorInvocationOutput?.metadata
    || observation?.codeInterpreterInvocationOutput?.metadata || observation?.finalResponse?.metadata;
  return {
    etapa: pre ? 'preProcessing' : post ? 'postProcessing' : failure ? 'failure' : 'orchestration',
    tipo: input ? 'invocationInput' : observation ? 'observation' : modelInput ? 'modelInvocationInput' : modelOutput ? 'modelInvocationOutput' : 'failure',
    traceAgentId: part.agentId, traceAgentAliasId: part.agentAliasId, agentVersion: part.agentVersion,
    traceId: step.traceId, invocationType: input?.invocationType, observationType: observation?.type,
    actionGroupName: input?.actionGroupInvocationInput?.actionGroupName,
    knowledgeBaseId: input?.knowledgeBaseLookupInput?.knowledgeBaseId,
    model: modelInput?.foundationModel, failureCode: failure?.failureCode,
    durationMs: metadata?.totalTimeMs, operationTotalTimeMs: metadata?.operationTotalTimeMs,
    clientRequestId: metadata?.clientRequestId, inputTokens: metadata?.usage?.inputTokens,
    outputTokens: metadata?.usage?.outputTokens,
    retrievedReferences: observation?.knowledgeBaseLookupOutput?.retrievedReferences?.length,
  };
}

export interface ContextoTrazaHormonal {
  enabled: boolean; region: string; agentId: string; agentAliasId: string;
  invocationId: string; sessionId: string; fase: string; conexionOrigen?: number;
}

function tipoError(err: unknown): string {
  const name = err instanceof Error ? err.name : undefined;
  return name && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(name) ? name : 'Error';
}

/** Los fallos de telemetría nunca invalidan un análisis; se conserva también el log técnico del servidor. */
export function crearRegistroHormonal(contexto: ContextoTrazaHormonal) {
  const inicio = Date.now();
  const logGroupName = process.env.HORMONAL_AGENT_LOG_GROUP?.trim() || '/crisalia/bedrock/hormonal';
  const logStreamName = `${new Date(inicio).toISOString().slice(0, 10)}/${contexto.invocationId}`;
  const eventos: { timestamp: number; message: string }[] = [];
  let requestId: string | undefined;
  let trazas = 0;
  let omitidas = 0;
  const base = { servicio: 'hormonal', agentId: contexto.agentId, agentAliasId: contexto.agentAliasId,
    invocationId: contexto.invocationId, sessionId: contexto.sessionId, fase: contexto.fase,
    conexionOrigen: contexto.conexionOrigen ?? null, productosPermitidos: contexto.conexionOrigen === 2 || contexto.conexionOrigen === 3 };
  const registrar = (evento: string, datos: Record<string, unknown> = {}) => {
    if (!contexto.enabled) return;
    const timestamp = Date.now();
    const message = JSON.stringify({ ...base, requestId, evento, fecha: new Date(timestamp).toISOString(), elapsedMs: timestamp - inicio, ...datos });
    eventos.push({ timestamp, message });
    console.info('[Hormonal] ' + message);
  };
  return {
    iniciar() { registrar('inicio'); },
    respuesta(id?: string) { requestId = id; registrar('respuesta'); },
    traza(part: TracePart) {
      if (!contexto.enabled) return;
      const resumen = resumirTrazaHormonal(part);
      if (!resumen) return;
      trazas++;
      if (trazas > 500) { omitidas++; return; }
      registrar('traza', resumen);
    },
    terminar(error?: unknown) { registrar(error ? 'error' : 'completado', { traceEvents: trazas, omittedTraceEvents: omitidas, ...(error ? { errorType: tipoError(error) } : {}) }); },
    async publicar() {
      if (!contexto.enabled || !eventos.length) return;
      const client = new CloudWatchLogsClient({ region: contexto.region, maxAttempts: 1 });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        try { await client.send(new CreateLogStreamCommand({ logGroupName, logStreamName }), { abortSignal: controller.signal }); }
        catch (err) { if (!(err instanceof Error) || err.name !== 'ResourceAlreadyExistsException') throw err; }
        const ordenados = eventos.sort((a, b) => a.timestamp - b.timestamp);
        let lote: typeof eventos = [], bytes = 0;
        const enviar = async () => {
          if (!lote.length) return;
          const response = await client.send(new PutLogEventsCommand({ logGroupName, logStreamName, logEvents: lote }), { abortSignal: controller.signal });
          if (response.rejectedLogEventsInfo) console.warn('[Hormonal] CloudWatch rechazó eventos fuera de su intervalo permitido', { invocationId: contexto.invocationId });
          lote = []; bytes = 0;
        };
        for (const evento of ordenados) {
          const size = Buffer.byteLength(evento.message, 'utf8') + 26;
          if (bytes + size > 900000) await enviar();
          lote.push(evento); bytes += size;
        }
        await enviar();
      } catch (err) {
        console.warn('[Hormonal] No se pudieron publicar las trazas en CloudWatch', { invocationId: contexto.invocationId, errorType: tipoError(err) });
      } finally { clearTimeout(timer); client.destroy(); }
    },
  };
}
