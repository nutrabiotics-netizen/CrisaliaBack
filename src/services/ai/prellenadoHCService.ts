import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { PROMPT_PRELLENADO_HC, interpretarPrellenadoHC, esquemaPrellenadoHC, camposFaltantesPrellenadoHC } from './prellenadoHCFlow';

// Perfil de inferencia oficial para Haiku 4.5 en Bedrock (US).
export const MODELO_PRELLENADO_HC = (process.env.BEDROCK_PRELLENADO_MODEL_ID || 'us.anthropic.claude-haiku-4-5-20251001-v1:0').trim();
const client = new BedrockRuntimeClient({
  region: process.env.BEDROCK_TEXT_REGION || process.env.AWS_REGION || 'us-east-1',
  maxAttempts: 1,
  credentials: process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY ? {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    ...(process.env.AWS_SESSION_TOKEN ? { sessionToken: process.env.AWS_SESSION_TOKEN } : {}),
  } : undefined,
});

export async function generarPrellenadoHC(datos: Record<string, any>): Promise<Record<string, any>> {
  const input = JSON.stringify(datos);
  // No recortar silenciosamente respuestas ni dejar fuera medicamentos/familiares.
  if (input.length > 250000) throw new Error('INTERROGATORIO_DEMASIADO_EXTENSO');
  const response = await client.send(new ConverseCommand({
    modelId: MODELO_PRELLENADO_HC,
    system: [{ text: PROMPT_PRELLENADO_HC }],
    messages: [{ role: 'user', content: [{ text: input }] }],
    inferenceConfig: { maxTokens: 6500, temperature: 0 },
    toolConfig: {
      tools: [{ toolSpec: { name: 'registrar_borrador_hc', description: 'Entrega el borrador inicial distribuido en los campos de la historia clínica.',
        inputSchema: { json: esquemaPrellenadoHC(datos.respuestas ?? {}) } } }],
      toolChoice: { tool: { name: 'registrar_borrador_hc' } },
    },
  }), { abortSignal: AbortSignal.timeout(75000) });
  const entregas = response.output?.message?.content?.filter(c => c.toolUse?.name === 'registrar_borrador_hc') ?? [];
  if (response.stopReason !== 'tool_use' || entregas.length !== 1) throw new Error('PRELLENADO_INCOMPLETO');
  const campos = interpretarPrellenadoHC(JSON.stringify(entregas[0].toolUse!.input));
  if (camposFaltantesPrellenadoHC(campos, datos.respuestas ?? {}).length) throw new Error('PRELLENADO_INCOMPLETO');
  return campos;
}
