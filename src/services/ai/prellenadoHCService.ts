import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { PROMPT_PRELLENADO_HC, interpretarPrellenadoHC, esquemaPrellenadoHC, camposFaltantesPrellenadoHC } from './prellenadoHCFlow';
import { recuperarCandidatosDiagnosticos, interpretarSeleccionDiagnosticos, PROMPT_SELECCION_DIAGNOSTICOS } from './diagnosticosPrellenado';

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
  const abortSignal = AbortSignal.timeout(90000);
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
  }), { abortSignal });
  const entregas = response.output?.message?.content?.filter(c => c.toolUse?.name === 'registrar_borrador_hc') ?? [];
  if (response.stopReason !== 'tool_use' || entregas.length !== 1) throw new Error('PRELLENADO_INCOMPLETO');
  const campos = interpretarPrellenadoHC(JSON.stringify(entregas[0].toolUse!.input));
  if (camposFaltantesPrellenadoHC(campos, datos.respuestas ?? {}).length) throw new Error('PRELLENADO_INCOMPLETO');
  const grupos = await recuperarCandidatosDiagnosticos(campos.diagnosticos, datos.respuestas ?? {});
  const disponibles = grupos.filter(g => g.candidatos.length > 0);
  campos.diagnosticos = [];
  if (disponibles.length) {
    const fuentes = new Set(disponibles.flatMap(g => g.fuentes));
    // El motivo permite distinguir el principal de antecedentes incidentales.
    for (const id of ['s03_motivo', 's03_sintoma_principal', 's03_sintomas_tabla']) {
      if (Object.prototype.hasOwnProperty.call(datos.respuestas ?? {}, id)) fuentes.add(id);
    }
    const preguntas = Array.isArray(datos.preguntas) ? datos.preguntas.filter(q => q &&
      (fuentes.has(q.id) || (Array.isArray(q.items) && q.items.some((i: any) => i && fuentes.has(i.id))))) : [];
    const responseSeleccion = await client.send(new ConverseCommand({
      modelId: MODELO_PRELLENADO_HC, system: [{ text: PROMPT_SELECCION_DIAGNOSTICOS }],
      messages: [{ role: 'user', content: [{ text: JSON.stringify({ propuestas: disponibles, preguntas,
        respuestas: Object.fromEntries([...fuentes].map(id => [id, datos.respuestas[id]])) }) }] }],
      inferenceConfig: { maxTokens: 2500, temperature: 0 },
      toolConfig: { tools: [{ toolSpec: { name: 'seleccionar_diagnosticos', description: 'Selecciona solo códigos recuperados del catálogo, o null si no hay correspondencia.',
        inputSchema: { json: { type: 'object', additionalProperties: false, required: ['selecciones'], properties: {
          selecciones: { type: 'array', minItems: disponibles.length, maxItems: disponibles.length,
            items: { type: 'object', additionalProperties: false, required: ['indice', 'codigo', 'tipo', 'relacion', 'evidenciaTipo'], properties: {
              indice: { type: 'integer' }, codigo: { type: ['string', 'null'] },
              tipo: { type: ['string', 'null'], enum: ['01', '02', '03', null] },
              relacion: { type: ['string', 'null'], enum: ['Principal', 'Relacionado', null] },
              evidenciaTipo: { type: ['object', 'null'], additionalProperties: false, required: ['fuente', 'texto'],
                properties: { fuente: { type: 'string' }, texto: { type: 'string', maxLength: 1000 } } },
            } } },
        } } } } }], toolChoice: { tool: { name: 'seleccionar_diagnosticos' } } },
    }), { abortSignal });
    const selecciones = responseSeleccion.output?.message?.content?.filter(c => c.toolUse?.name === 'seleccionar_diagnosticos') ?? [];
    if (responseSeleccion.stopReason !== 'tool_use' || selecciones.length !== 1) throw new Error('PRELLENADO_INCOMPLETO');
    campos.diagnosticos = interpretarSeleccionDiagnosticos(selecciones[0].toolUse!.input, disponibles, datos.respuestas ?? {});
  }
  console.info('[PrellenadoHC] Correspondencias CIE-10', { conceptos: grupos.length, conCandidatos: disponibles.length, seleccionados: campos.diagnosticos.length });
  return campos;
}
