# Análisis hormonal de preconsulta y pronóstico

Al confirmar las fases 1 y 2 se guarda, en la misma actualización del interrogatorio, un trabajo hormonal pendiente y una copia de sus respuestas. El agente `QITS4V0G2P`, alias `4N8YPYYUPP`, produce una preconsulta y un pronóstico estructurados en una sola invocación por fase. Se conservan la evaluación inicial y la actualizada. Los resultados generales no se reemplazan.

## Datos que recibe el agente

El agente hormonal interpreta la evidencia del paciente con su propia base de conocimiento. Cada intento comienza una sesión nueva. La fase 1 incluye las respuestas clínicas iniciales, el motivo de consulta y las zonas de dolor. La fase 2 incluye las respuestas clínicas de ambas fases, los resultados de exámenes, las aclaraciones, los relatos de alerta del paciente y las respuestas sobre discapacidad y exposición a factores de riesgo. La conexión de origen determina si se pueden recomendar productos.

Se filtran los datos al guardar la copia de cada fase y de nuevo antes de invocar al agente, incluso para trabajos pendientes y reintentos de entrevistas anteriores. Quedan fuera el cierre de fase 1, las causas propuestas, el historial del chat, la sección 37 y la síntesis general. Los datos de origen y los informes ya completados se conservan.

## Procesamiento

`src/services/jobs/analisisHormonalJob.ts` arranca después de conectar MongoDB en el servidor API persistente y en `server-ws.ts` (el proceso configurado en Railway). Consulta trabajos cada cinco segundos y procesa hasta dos a la vez por proceso, uno de cada fase. Usa reservas atómicas de seis minutos, un plazo de cinco minutos por invocación y hasta tres intentos con espera. Los trabajos pendientes y las reservas vencidas sobreviven a un reinicio; los resultados tardíos se descartan mediante revisión, token y generación. Reiniciar fase 2 elimina únicamente su trabajo hormonal y su copia de respuestas.

En Vercel (`VERCEL` definido), la API solo registra trabajos; el proceso existente de Railway los consume de la misma base de datos. Deben desplegarse ambos servicios del backend y configurarse el acceso a MongoDB y AWS en el proceso persistente. No se ha añadido un servicio externo ni desplegado infraestructura.

## Persistencia y API

- `analisisHormonal.fase1` y `.fase2`: estado (`pendiente`, `procesando`, `completado`, `error`), revisión, fechas, intentos y resultado.
- `fuentesHormonal`: copia de las respuestas confirmadas, excluida por defecto de las consultas mediante `select: false`. Solo el worker y el reintento autorizado la solicitan explícitamente.
- El detalle existente `/medico/anamnesis/:id` incluye los resultados hormonales.
- `POST /medico/anamnesis/:id/analisis-hormonal/reintentar`, con `{ "fase": "fase1" | "fase2" }`, permite recuperar un error o generar el resultado de una entrevista anterior. Exige relación médico-paciente y confirmación de esa fase. Las solicitudes repetidas no duplican trabajos pendientes ni completados.

Los dos modales ofrecen pestañas General/Hormonal y selección de fase. Consultan nuevamente el detalle mientras el hormonal está pendiente o procesándose, y mientras esperan el cierre de la fase 2 si la fase 1 ya está confirmada. Las tarjetas y el gráfico hormonal derivan de los mismos ejes estructurados; los puntajes decimales y ceros se conservan y `null` significa información insuficiente. Todos los ejes aparecen en el gráfico: con tres o más se muestra radar; con uno o dos, barras. Los ejes sin puntaje usan 1/10 únicamente como posición de referencia visual, con puntos huecos o barras rayadas y etiquetas de información insuficiente. Las tarjetas, los datos guardados y las respuestas del agente conservan el puntaje ausente; no se convierten en una puntuación clínica de 1.

## Configuración y verificación

Las variables opcionales están en `.env.hormonal.example`. Se usa la cadena habitual de credenciales AWS, sin claves en el código. El rol del servidor debe permitir `bedrock:InvokeAgent` para el alias. El prompt conserva la política de productos según la conexión del paciente. En ambas salidas los productos se identifican por nombre; se omiten las etiquetas «Producto N del catálogo» también al validar la respuesta, conservando presentaciones, dosis, condiciones y precauciones.

### Métricas y trazas en CloudWatch

La región es `us-east-1`. El rol de la versión 5 del agente hormonal, `AmazonBedrockExecutionRoleForAgents_KBTP1P4PCI`, tiene la política `CrisaliaHormonalCloudWatchMetrics`: permite `cloudwatch:PutMetricData` exclusivamente para el namespace `AWS/Bedrock/Agents` en esta región. En CloudWatch → Métricas se puede filtrar `InvocationCount` por `Operation=InvokeAgent` y por el ARN del alias `QITS4V0G2P/4N8YPYYUPP`. Las métricas corresponden a llamadas posteriores a la habilitación del permiso.

`HORMONAL_AGENT_TRACE=true` activa `enableTrace` al invocar el agente. Es el valor por defecto; `false` desactiva la captura y publicación de las trazas del servicio. `HORMONAL_AGENT_LOG_GROUP` define el destino, por defecto `/crisalia/bedrock/hormonal`. El grupo está configurado en AWS con retención de 14 días. La identidad del backend necesita `logs:CreateLogStream` y `logs:PutLogEvents`, restringidos a los streams de este grupo; el servicio no crea grupos ni modifica permisos en ejecución.

En CloudWatch → Logs → Grupos de logs → `/crisalia/bedrock/hormonal`, cada llamada crea un stream con fecha UTC y un `invocationId`. Los eventos `inicio`, `respuesta`, `traza`, `completado` o `error` se correlacionan por `invocationId`, `sessionId` y `requestId`. Incluyen agente, alias, versión, fase, conexión, duración, nombres de herramientas (`actionGroupName`), identificadores de bases de conocimiento y uso de tokens cuando Bedrock los informa. El `sessionId` contiene el identificador técnico del interrogatorio para localizar una llamada concreta.

Solo se registra una selección explícita de metadatos. No se publican prompts, respuestas clínicas, parámetros de herramientas, documentos recuperados, mensajes de error ni razonamiento interno. Los eventos técnicos también aparecen en la consola del servidor. La publicación en CloudWatch se realiza al finalizar cada llamada, con un máximo de 500 trazas y un contador de las omitidas. Tiene un plazo de 10 segundos; un fallo de publicación no invalida el resultado del agente.

Los permisos y el grupo ya están configurados en AWS. El backend actualizado debe ejecutarse en cada entorno que haga las llamadas (incluido Railway) para publicar sus trazas; las llamadas hechas con versiones anteriores del código no se registran retroactivamente.

Consulta de ejemplo en CloudWatch Logs Insights, sobre el grupo hormonal:

```text
fields @timestamp, evento, agentId, agentAliasId, agentVersion, invocationId, requestId, actionGroupName, knowledgeBaseId, elapsedMs, errorType
| filter servicio = "hormonal"
| sort @timestamp desc
| limit 100
```

Pruebas sin servicios externos:

```sh
node --test scripts/test-fase1.cjs scripts/test-fase2.cjs scripts/test-reinicio-fase2.cjs scripts/test-pronostico-conexion.cjs scripts/test-hormonal.cjs
node --test scripts/test-hormonal-trace.cjs
```

En `CrisaliaFront`:

```sh
node scripts/test-hormonal-ui.cjs
node scripts/test-preconsulta-familiares-ui.cjs
```

No hay regeneración masiva de entrevistas anteriores. El médico puede solicitarla individualmente desde la pestaña Hormonal.
