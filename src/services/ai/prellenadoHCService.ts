import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { PROMPT_PRELLENADO_HC, interpretarPrellenadoHC, esquemaPrellenadoHC, camposFaltantesPrellenadoHC } from './prellenadoHCFlow';
import { recuperarCandidatosDiagnosticos, interpretarSeleccionDiagnosticos, PROMPT_SELECCION_DIAGNOSTICOS,
  type CandidatosDiagnostico, type DiagnosticoPrellenado } from './diagnosticosPrellenado';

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

export async function generarPrellenadoHC(datos: Record<string, any>, onDiagnosticosListos?: (diagnosticos: DiagnosticoPrellenado[]) => Promise<void>): Promise<Record<string, any>> {
  let input = JSON.stringify(datos);
  // El contexto secundario no debe desplazar respuestas ni impedir el prellenado.
  if (input.length > 250000 && (datos.sintesisFuncional || datos.pronosticoTratamiento)) {
    const { sintesisFuncional, pronosticoTratamiento, ...originales } = datos;
    input = JSON.stringify({ ...originales, sintesisFuncional });
    if (input.length > 250000) input = JSON.stringify(originales);
  }
  // No recortar silenciosamente respuestas ni dejar fuera medicamentos/familiares.
  if (input.length > 250000) throw new Error('INTERROGATORIO_DEMASIADO_EXTENSO');
  const abortSignal = AbortSignal.timeout(90000);
  const response = await client.send(new ConverseCommand({
    modelId: MODELO_PRELLENADO_HC,
    system: [{ text: PROMPT_PRELLENADO_HC }],
    messages: [{ role: 'user', content: [{ text: input }] }],
    inferenceConfig: { maxTokens: 7200, temperature: 0 },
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
  // El borrador ya pasó los controles de cobertura. Nunca guardar las propuestas crudas como diagnósticos.
  const propuestas = campos.diagnosticos;
  let diagnosticos: DiagnosticoPrellenado[] = [];
  const sinCodigo = new Set<string>();
  let revisar = !Array.isArray(propuestas);
  let intentos = 0;
  try {
    const grupos = await recuperarCandidatosDiagnosticos(propuestas, datos.respuestas ?? {});
    revisar ||= grupos.length !== propuestas.length;
    for (const g of grupos) if (!g.candidatos.length) sinCodigo.add(g.concepto);
    let pendientes = grupos.filter(g => g.candidatos.length > 0);
    while (pendientes.length && intentos < 2 && !abortSignal.aborted) {
      intentos++;
      const principalPrevio = diagnosticos.some(d => d.relacionado === 'Principal');
      let seleccion: unknown;
      try {
        seleccion = await seleccionarDiagnosticos(datos, pendientes, abortSignal, intentos === 2, principalPrevio);
      } catch {
        // La pasada fallida deja pendientes sus índices. Se comparte el plazo del llenado inicial.
        console.warn('[PrellenadoHC] Selección CIE-10 no disponible', { intento: intentos, agotado: abortSignal.aborted });
      }
      const resultado = interpretarSeleccionDiagnosticos(seleccion, pendientes, datos.respuestas, diagnosticos);
      diagnosticos = resultado.diagnosticos;
      pendientes = resultado.pendientes;
      resultado.sinCodigo.forEach(concepto => sinCodigo.add(concepto));
      console.info('[PrellenadoHC] Selección CIE-10', { intento: intentos, validos: diagnosticos.length,
        pendientes: pendientes.length, sinCorrespondencia: resultado.sinCodigo.length });
    }
    pendientes.forEach(g => sinCodigo.add(g.concepto));
    if (onDiagnosticosListos && diagnosticos.length > 0) {
      await onDiagnosticosListos(diagnosticos).catch(() => {});
    }
  } catch {
    revisar = true;
    console.warn('[PrellenadoHC] Diagnósticos pendientes de revisión manual', { intentos });
  }
  campos.diagnosticos = diagnosticos;
  const revisarRelacion = diagnosticos.length > 0 &&
    (!diagnosticos.some(d => d.relacionado === 'Principal') || diagnosticos.some(d => !d.relacionado));
  if (diagnosticos.length > 0 || revisar || sinCodigo.size) {
    campos.revisionCie10 = { sinCodigo: [...sinCodigo], revisarRelacion: revisar || revisarRelacion || diagnosticos.length > 0 };
  }
  return campos;
}

async function seleccionarDiagnosticos(datos: Record<string, any>, disponibles: CandidatosDiagnostico[],
  abortSignal: AbortSignal, reintento: boolean, principalPrevio: boolean) {
    let instrucciones = PROMPT_SELECCION_DIAGNOSTICOS;
    if (reintento) {
      instrucciones += '\nCorrige solo los índices enviados. Conserva sus números originales, aunque no sean consecutivos. Copia un código exacto de los candidatos de ese mismo índice o devuelve null si ninguno corresponde. ';
      instrucciones += principalPrevio
        ? 'Ya existe un principal. Usa solo Relacionado para los códigos adicionales.'
        : 'Propón un único Principal si corresponde al motivo actual. No asignes un principal por descarte.';
    }
    const fuentes = new Set(disponibles.flatMap(g => g.fuentes));
    // El motivo permite distinguir el principal de antecedentes incidentales.
    for (const id of ['s03_motivo', 's03_sintoma_principal', 's03_sintomas_tabla']) {
      if (Object.prototype.hasOwnProperty.call(datos.respuestas ?? {}, id)) fuentes.add(id);
    }
    const preguntas = Array.isArray(datos.preguntas) ? datos.preguntas.filter(q => q &&
      (fuentes.has(q.id) || (Array.isArray(q.items) && q.items.some((i: any) => i && fuentes.has(i.id))))) : [];
    const responseSeleccion = await client.send(new ConverseCommand({
      modelId: MODELO_PRELLENADO_HC, system: [{ text: instrucciones }],
      messages: [{ role: 'user', content: [{ text: JSON.stringify({ propuestas: disponibles, preguntas,
        respuestas: Object.fromEntries([...fuentes].map(id => [id, datos.respuestas[id]])) }) }] }],
      inferenceConfig: { maxTokens: 2500, temperature: 0 },
      toolConfig: { tools: [{ toolSpec: { name: 'seleccionar_diagnosticos', description: 'Selecciona solo códigos recuperados del catálogo, o null si no hay correspondencia.',
        inputSchema: { json: { type: 'object', additionalProperties: false, required: ['selecciones'], properties: {
          selecciones: { type: 'array', minItems: disponibles.length, maxItems: disponibles.length,
            items: { type: 'object', additionalProperties: false, required: ['indice', 'codigo', 'tipo', 'relacion', 'evidenciaTipo'], properties: {
              indice: { type: 'integer', enum: disponibles.map(g => g.indice) },
              codigo: { type: ['string', 'null'], enum: [...new Set(disponibles.flatMap(g => g.candidatos.map(c => c.codigo))), null] },
              tipo: { type: ['string', 'null'], enum: ['01', '02', '03', null] },
              relacion: { type: ['string', 'null'], enum: principalPrevio ? ['Relacionado', null] : ['Principal', 'Relacionado', null] },
              evidenciaTipo: { type: ['object', 'null'], additionalProperties: false, required: ['fuente', 'texto'],
                properties: { fuente: { type: 'string' }, texto: { type: 'string', maxLength: 1000 } } },
            } } },
        } } } } }], toolChoice: { tool: { name: 'seleccionar_diagnosticos' } } },
    }), { abortSignal });
    const selecciones = responseSeleccion.output?.message?.content?.filter(c => c.toolUse?.name === 'seleccionar_diagnosticos') ?? [];
    return responseSeleccion.stopReason === 'tool_use' && selecciones.length === 1 ? selecciones[0].toolUse!.input : undefined;
}
