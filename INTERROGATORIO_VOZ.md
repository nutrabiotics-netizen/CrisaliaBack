# Interrogatorio conversacional de Crisalia con BPO

La conversación está implementada para primera fase, segunda fase y preguntas RDA. La voz utiliza el transporte LiveKit/Deepgram de BPO. Crisalia mantiene la autoridad sobre las preguntas, el guardado y el avance.

## Recorrido

1. El paciente pulsa **Hablar con Crisal·IA**. Si aún no existe entrevista, `accion: iniciar` prepara la primera pregunta sin registrar un síntoma ficticio ni llamar al intérprete.
2. El backend verifica al propietario y deriva una proyección desde Mongo: fase, versión, generación, pregunta, opciones, última respuesta editable y revisión SHA-256. El contexto anterior contiene una sola pregunta y su respuesta actual validada (hasta 500 caracteres), sin objetos de catálogo ni historial completo. Para el seguimiento familiar, el navegador devuelve el contexto firmado por Crisalia; se valida contra propietario, entrevista, pregunta, versión y generación antes de usar su pregunta. No puede aportar un prompt libre ni un estado clínico alternativo.
3. Crisalia crea una sesión en el agente BPO. Solo devuelve al navegador el token temporal de su sala LiveKit.
4. BPO recibe el estado por REST autenticado. El canal RTC anuncia la revisión y espera `view_ready` antes de pronunciar la pregunta exacta.
5. El modelo de BPO clasifica si el paciente responde, pide explicación, pide repetir, quiere corregir o acepta el resumen visible. La acción contiene la transcripción original. Las respuestas y confirmaciones pasan por los mismos controladores que la pantalla.
6. Al guardar, se bloquea el micrófono y se interrumpe el audio anterior. React confirma la nueva vista, Crisalia envía su estado actualizado con una secuencia creciente y BPO espera otra confirmación visual. Las acciones repetidas, revisiones antiguas y generaciones anteriores se descartan.

Las búsquedas de ocupación y antecedentes personales reciben **dictado editable**. La persona revisa y selecciona las opciones antes de guardar; la voz no inventa códigos CIUO, CUM o CIE10. Familiares y medicamentos tienen conversación contextual. El resumen final admite aceptación explícita por voz o mediante su botón. Una corrección de segunda fase reutiliza `accion: editar`.

### Conversación de antecedentes familiares

Se retiró la asignación por patrones de frases. BPO remite el relato original a la conversación clínica de Crisalia (`POST /paciente/antecedentes/familia/conversar`), donde Bedrock interpreta parentescos, referencias y aclaraciones con el contexto vigente. Los fragmentos se validan contra las palabras originales y el catálogo de familiares permitidos; la interpretación CIE10 reutiliza el servicio existente. Un parentesco ambiguo se aclara conservando el relato.

El coordinador contempla muletillas y discordancias gramaticales cuando el parentesco está nombrado de forma inequívoca. Una respuesta que incumple el contrato —por ejemplo, `aclarar` con una pregunta vacía— se reinterpreta una sola vez con el relato original y el motivo de rechazo. La propuesta corregida vuelve a pasar todas las validaciones antes de interpretar enfermedades o modificar el borrador. Los fallos registran únicamente etapa, causa controlada, longitud y presencia de contexto; nunca el relato ni la salida cruda del proveedor.

Cada turno devuelve los familiares y una pregunta de seguimiento, junto con un contexto firmado y acotado que permanece en la sesión del navegador. Esa pregunta se proyecta al snapshot con `editorRevision`; React confirma que la muestra antes de que BPO la pronuncie literalmente. Una respuesta como «es tipo dos» llega al familiar pendiente. No se repite la pregunta general ni se exige nombrar al familiar en cada aclaración. El contexto y las respuestas tardías se invalidan cuando cambia la pregunta clínica.

Cuando ya no faltan aclaraciones, se pregunta si quiere añadir otros antecedentes o continuar. La petición explícita de seguir, por voz o con el botón, guarda mediante los comprobantes y el controlador habitual de fase 1. No adelanta el guardado mientras hay datos por aclarar. El formulario manual sigue disponible antes de entrar en la conversación.

Validación: `scripts/test-familia-conversacion.cjs`, `scripts/test-fase1-ui.cjs --antecedentes-voz`, `scripts/check-familia-conversacion-bedrock.cjs` (relatos ficticios con Bedrock real) y `scripts/check-familia-voz-live.cjs` (BPO local, LiveKit y audio real, sin pacientes). Este ajuste requiere recargar CrisaliaBack y la API local BPO8002; utiliza el worker remoto existente sin transferirle código.

### Conversación de medicamentos y suplementos

La respuesta hablada de `s01_medicamentos_actuales` entra en `POST /paciente/medicamentos/conversar`, en lugar de buscar la frase completa en CUM. Se conservan el relato, las aclaraciones y los productos seleccionados manualmente antes de hablar. El intérprete existente separa productos, pide aclaraciones de nombres dudosos y valida evidencia y códigos; desconocer un envase no obliga a elegir una presentación arbitraria.

El coordinador distingue aportar datos, explicar y continuar. No recordar más permite dejar códigos pendientes sin borrar productos ni guardar automáticamente. Una petición explícita de continuar genera el comprobante habitual de medicamentos y el guardado de fase 1 controla la versión. Si ese turno también corrige un producto, se interpreta antes de firmar. El contexto firmado se vincula a paciente, entrevista, pregunta, versión y generación; el endpoint vuelve a comprobar la vigencia después de la IA.

Las cantidades habladas se comparan numéricamente sin modificar las evidencias: «quinientos miligramos» se reconoce como una cantidad con unidad, igual que «500 mg». La comparación admite centenas, miles y decimales, sin convertir unidades ni completar las que falten. La conversación pregunta por un producto a la vez y conserva la pregunta respondida junto a cada fuente en el contexto firmado. Una cantidad sin destinatario claro en una pregunta antigua agrupada se conserva y se aclara a qué producto corresponde; no se copia a todos ni se vuelve a pedir el número. Las preguntas del asistente nunca sirven como evidencia clínica.

La voz utiliza el modo `respuesta` existente de BPO y conserva la transcripción original. El frontend procesa esa respuesta como un turno del borrador, bloquea la escucha durante el análisis y sincroniza la pregunta firmada mediante `editorRevision`. Solo se pronuncia después de `view_ready`. La API BPO admite esa revisión exclusivamente para esta pregunta y modo. No requiere actualizar el worker remoto.

Validación: `scripts/test-medicamentos-conversacion.cjs`, `scripts/test-medicamentos-abiertos.cjs`, `scripts/test-fase1-ui.cjs --medicamentos-voz`, `scripts/check-medicamentos-conversacion-bedrock.cjs` y `scripts/check-familia-voz-live.cjs --medicamentos`. Las pruebas de proveedor y audio usan relatos sintéticos y no guardan respuestas de pacientes.

Regresión de cantidades: `scripts/test-cantidades-medicamentos.cjs` y las variantes `--cantidades` y `--grupo-antiguo` de `scripts/check-medicamentos-conversacion-bedrock.cjs` comprueban reconocimiento hablado, atribución por producto y aclaración contextual sin repetir la cantidad.

### Latencia e interrupciones

Se puede interrumpir hablando durante la respuesta o pulsando **Interrumpir**. El inicio de habla detectado por VAD corta la síntesis y la salida de audio sin esperar la transcripción. El micrófono continúa abierto. La interrupción se inyecta desde TTS hacia la salida; no vacía la cola de audio entrante, para conservar la primera sílaba. Los eventos de revisiones o turnos anteriores no pueden reactivar audio cancelado.

Pedir literalmente que repita la pregunta ya no requiere un modelo. Una respuesta que coincide exactamente con una única etiqueta de opción visible también evita el clasificador: envía el valor canónico y el texto original por el guardado habitual de Crisalia. Las dudas, preguntas, correcciones o frases con información adicional conservan la interpretación por IA. El servidor valida la selección como lo hace con un clic; nunca se confirma un resumen automáticamente.

Un fragmento `final` de Deepgram ya no se interpreta como final de la respuesta. Se espera el fin acústico de la voz (600 ms de silencio) y una ventana adicional de 900 ms para permitir pausas y rectificaciones. Si la persona continúa, se cancela el envío y se conservan los fragmentos; si aún queda una transcripción parcial, no se guarda un prefijo incompleto. Deepgram mantiene su endpointing de 400 ms para transcribir fragmentos. Este margen de escucha es independiente de la interrupción rápida del audio.

Las transcripciones parciales solo cancelan, sin consultas repetidas a Mongo; los turnos finales conservan la lectura del estado autorizado antes de actuar. La prueba sintética por LiveKit incluye «Azul», una pausa de 800 ms y «Perdón, quería decir verde»: debe llegar una sola acción con ambas partes, después del final de la frase.

El panel de voz de ambas fases muestra en gris `Tú: …` mientras el paciente habla. El worker envía `patient_transcript` directamente por RTC, con la revisión visible y una secuencia creciente; acumula fragmentos finales y reemplaza el parcial actual. El navegador descarta eventos antiguos y limpia el texto al cambiar de pregunta, pausar o cerrar la voz. Esta vista previa no guarda respuestas ni genera acciones. Su activación requiere actualizar también `pipecat/clinical_livekit.py` en el worker que atiende la sesión.

Mediciones puntuales de esa prueba: repetir hasta primer audio, 302 ms; inicio de voz hasta aviso de corte, 416 ms; final de la frase rectificada hasta acción clasificada por IA, 3.531 ms. El valor anterior de 740 ms para una opción aislada correspondía al cierre agresivo de 250 ms y no describe el comportamiento actual.

Son mediciones puntuales de voz/BPO; no incluyen el guardado posterior de una entrevista clínica ni garantizan esos tiempos con otro micrófono o red. Las explicaciones libres y los turnos clínicos que requieren análisis continúan dependiendo del tiempo del modelo.

La prueba puede ejecutarse desde `MozartBPO-Back` con `venv\Scripts\python.exe scripts/verificar_interrogatorio_desde_windows.py --crisalia-env <ruta-al-.env-de-CrisaliaBack>`. Utiliza el enlace local configurado y pasa su credencial al host de pruebas por stdin cifrado de SSH, sin guardarla allí ni mostrarla en argumentos.

### Correcciones durante la conversación

Una rectificación dentro de la respuesta actual, como «azul, perdón, verde», conserva la frase completa para su interpretación. Cambiar una respuesta anterior usa `editar` tanto en fase 1 como en fase 2. En fase 1 se limita a datos ya guardados, conserva la pregunta pendiente y reutiliza sus validaciones y control de versión. Los campos que requieren editor de catálogo siguen requiriendo revisión visual.

Si falta el dato a corregir o su nuevo valor, BPO pide únicamente lo que falta antes de enviar una edición. Acumula temporalmente los turnos de la corrección (máximo 4.000 caracteres), sin reemplazar los anteriores al aclarar, y entrega las palabras originales al controlador clínico. Repetir durante una corrección repite su aclaración pendiente, no la pregunta de seguimiento. Cambiar de pregunta descarta ese contexto. Guardar una corrección no confirma el resumen ni completa la entrevista.

Para distinguir una corrección de una respuesta al seguimiento, BPO recibe `anterior` desde el backend: por ejemplo, categoría de alergia «Medicamentos» antes de preguntar el medicamento concreto. «Me equivoqué, tengo alergias a alimentos» corrige la categoría; no exige conocer el alimento concreto, que corresponde al seguimiento actualizado. La prueba `scripts/verificar_correcciones_interrogatorio.py` comprueba estas intenciones con Bedrock real y datos ficticios, incluyendo sinónimos, tres turnos y rectificaciones de la respuesta actual.

La API local registra en `tmp/copiloto-voz/interrogatorio-api.stderr.log` eventos de recepción, clasificación y envío de acciones, con fecha, sesión, turno, fase, versión y longitud del mensaje. No registra transcripciones, respuestas, prompts ni identificadores de paciente. Antes de añadir estas trazas, los intentos sin acción no quedaban reconstruibles desde el historial clínico.

Regresión de la categoría de alergia: antes del ajuste, tres casos con el clasificador real pedían aclaraciones sin editar. Con el contexto anterior y la memoria acumulada pasaron ocho casos, incluyendo frases distintas y correcciones del medicamento actual que deben seguir siendo respuestas normales. También pasó el cambio por audio real en la prueba LiveKit y el recorrido de pantalla `node scripts/test-fase1-ui.cjs --correccion-alergia`: cambia el seguimiento a alimentos, acepta «Maní» y avanza. El contrato pasó 49 pruebas BPO y 15 de Crisalia, además de `tsc --noEmit` del backend.

## Configuración

En BPO, crear o editar un agente de tipo IA con motor **Claude**, elegir un modelo disponible en la integración del tenant, completar su **Prompt del sistema** y activar **Interrogatorio por voz · Crisalia** y su **API externa**. Este modo usa el prompt del agente y la herramienta estructurada del interrogatorio; no ejecuta herramientas del callcenter ni la Lambda académica del copiloto. La integración Claude del tenant determina si la inferencia sale por AWS Bedrock o por Anthropic.

Configurar únicamente en el backend de Crisalia:

```dotenv
INTERROGATORIO_BPO_API_URL=https://<api-bpo-del-tenant>/api
INTERROGATORIO_BPO_AGENT_ID=<id-del-agente-de-interrogatorio>
INTERROGATORIO_BPO_API_KEY=<clave-externa-de-ese-agente>
```

La URL debe incluir el prefijo del tenant si su despliegue lo necesita. Si se omite `INTERROGATORIO_BPO_API_URL`, se utiliza `COPILOTO_BPO_API_URL`. El agente y la clave requieren configuración específica. No colocar estas claves en variables `VITE_*`.

Actualizar los cuatro componentes antes de habilitar el agente: CrisaliaBack, CrisaliaFront, MozartBPO-Back y el worker que carga `pipecat/clinical_livekit.py`; MozartBPO-Front expone la configuración del agente. El worker admite `modo: interrogatorio` en `/clinical/start`. Conserva la configuración existente de LiveKit, Deepgram, token de voz y callback; el callback nuevo es `/api/interrogatorio-voz/sesiones/{sid}/motor`.

La prueba local está configurada con un agente dedicado, API clínica local y un worker aislado de pruebas. En producción, el backend de Crisalia debe configurar las tres variables anteriores y apuntar a `https://api.nutrabioticsbpo.mozartai.com.co/api`. Las credenciales se configuran en el servidor; no se incluyen en Git ni en el frontend. El despliegue de código no copia el `.env` local.

La integración está disponible exclusivamente para el tenant de Crisalia (`nutrabioticsbpo`). El formulario BPO consulta `GET /api/callcenter/agentes-ia/interrogatorio-voz/disponibilidad`, con autenticación de administrador o supervisor, antes de mostrar sus campos. La decisión usa el tenant resuelto en el servidor, no el nombre mostrado en el navegador. Otros tenants pueden seguir creando agentes normales, pero no habilitar el interrogatorio ni abrir sus sesiones REST o WebSocket. La comprobación se comparte con el script de configuración local.

### Prompt editable en BPO

El interrogatorio utiliza exactamente el `system_prompt` guardado en su agente. Se edita en BPO, en **Configuración → Agentes IA → editar agente → Prompt del sistema**, y se guarda con el formulario habitual. Cada conexión de voz conserva el prompt que leyó al iniciarse; después de guardar un cambio, desconectar y volver a activar la voz aplica las instrucciones nuevas.

`utils/interrogatorio_voz_prompt.py` contiene únicamente la plantilla inicial con las instrucciones probadas. El script local la guarda al crear el agente o al encontrar su prompt vacío, con una actualización condicionada para no sobrescribir ediciones concurrentes. Conserva cualquier prompt personalizado. El motor no utiliza esa plantilla como sustituto oculto: una sesión sin prompt válido se rechaza antes de abrir la sala.

Las preguntas visibles, los resúmenes y los avisos de guardado mantienen su lectura literal. La herramienta estructurada y las validaciones de versión, opciones, propietario y confirmación siguen siendo parte del código. El prompt configura la interpretación conversacional y las explicaciones.

### Arranque de la prueba local

En `MozartBPO-Back`, ejecutar:

```powershell
.\scripts\iniciar_interrogatorio_local.ps1
```

El comando reutiliza procesos sanos o inicia la API clínica en `127.0.0.1:8002` y el túnel SSH en segundo plano. Usa la configuración privada existente de `tmp/copiloto-voz`; no imprime claves. La API local carga las rutas del copiloto y del interrogatorio. Mantener además CrisaliaBack y CrisaliaFront en ejecución como habitualmente.

El túnel conecta `18765` local con el worker de pruebas `8768` y devuelve el callback remoto `18000` a la API local `8002`. El worker aislado es `mozart-interrogatorio-local.service`, creado como unidad temporal; si el host de voz reinicia, hay que volver a preparar ese worker. No se reinician los servicios de llamadas ni el copiloto productivo.

El agente **Interrogatorio Crisalia · prueba local** utiliza el modelo y la integración Bedrock existentes del tenant. Sus credenciales están únicamente en el `.env` local de CrisaliaBack. `scripts/configurar_interrogatorio_local.py` permite comprobar el enlace sin escribir; `--apply` crea o reutiliza el agente dedicado y configura las tres variables. Después de cambiar `.env`, reiniciar el backend de Crisalia; ese reinicio ya se realizó al activar esta prueba.

## Contratos y protección del avance

- Crisalia: `POST /api/paciente/interrogatorio/{id}/voz`; `PUT .../voz/{sessionId}/estado`; `POST .../voz/{sessionId}/latido`; `DELETE .../voz/{sessionId}`. Requieren autenticación del paciente y propiedad de la entrevista.
- BPO: `POST /api/interrogatorio-voz/{agentId}/sesiones`; `PUT .../{sid}/estado`; `POST .../{sid}/latido`; `DELETE .../{sid}`. Requieren la clave externa del agente, tenant correcto y modo habilitado.
- `interview_action` permite responder, dictar, editar y confirmar. Confirmar requiere aceptación del paciente en la revisión vigente de fase 1 o 2, sin pregunta pendiente ni corrección en curso. El navegador descarta acciones fuera de esa vista y avanza solo tras la confirmación del guardado clínico. Leer o repetir el resumen no lo confirma.
- Una reserva única evita dos sesiones activas para la misma entrevista. Los latidos son cada 20 segundos; sin renovación la sesión vence. Cerrar la página apaga los recursos locales y solicita cierre remoto; la expiración cubre cierres abruptos.
- El contexto enviado a BPO contiene la pregunta actual, una respuesta anterior editable acotada y, durante la revisión, su resumen; excluye el perfil y el historial completo. La sesión BPO es temporal y elimina su snapshot al cerrar. Las respuestas aceptadas conservan la persistencia clínica habitual de Crisalia.
- Un fallo de voz deja disponible la interacción visual. Los errores de guardado mantienen los mecanismos existentes de reintento e idempotencia.

## Verificación local

### Lectura del resumen

En el modo `revision`, BPO lee los puntos de `snapshot.resumen` en el orden visible, con una introducción y la pregunta de si representa lo que el paciente quiso comunicar. Espera el `view_ready` correspondiente y no repite la lectura por recibir otra vez la misma revisión. Se aplica a las dos fases; si se corrige el resumen, la nueva revisión vuelve a esperar a la pantalla.

La lectura usa el texto guardado sin otra generación de IA. Cada punto se envía como un fragmento de TTS dentro del mismo turno para conservar pausas y evitar una entrada de síntesis excesivamente larga. La interrupción cancela los fragmentos pendientes. Pedir que lea o repita el resumen reproduce los mismos puntos; no confirma la entrevista.

Una aceptación como «el resumen está bien» emite `confirmar`, con las palabras originales. React reutiliza `confirmarResumen`, la misma función del botón; conserva el requestId al reintentar y el servidor valida propiedad, versión y estado. La fase 1 pasa a su cierre y la fase 2 al cierre final. Las negaciones, dudas y correcciones no confirman; si hay un cambio en «está bien, pero…», se tramita primero la corrección. Las dos fases conservan la frase original en el historial.

Pruebas sintéticas: `node scripts/test-fase1-ui.cjs --confirmacion-resumen-voz` verifica ambas fases, duplicados y reintentos con respuesta perdida; `node --test scripts/test-confirmacion-voz.cjs` comprueba el alcance de las acciones. En BPO, `python scripts/verificar_correcciones_interrogatorio.py --crisalia-env <ruta-a-CrisaliaBack/.env> --confirmacion-resumen` prueba el clasificador real. La prueba conectada `node scripts/check-familia-voz-live.cjs --resumen` comprueba audio por LiveKit, espera de pantalla, repetición natural y aceptación explícita. No consulta entrevistas de pacientes.

### Mensaje posterior a confirmar

La confirmación mantiene la sesión de voz mientras se muestra y reproduce el mensaje de cierre: el enfoque de abordaje guardado de fase 1, o la despedida guardada de fase 2. Crisalia deriva `modo: cierre` exclusivamente de una fase confirmada, con su versión y generación vigentes y sin pregunta pendiente. Una entrevista completada solo admite esta lectura; el snapshot omite el resumen y el contexto editable anterior.

BPO espera el `view_ready` del cierre y lee su texto literal, sin llamar al modelo ni admitir respuestas clínicas. El navegador desactiva la escucha y espera el `turn_complete` que el transporte envía después de reproducir el audio antes de cerrar sala y sesión. Interrumpir o salir de la página detiene la lectura. El botón **Escuchar mensaje** permite repetir el cierre sin publicar micrófono ni volver a confirmar la entrevista.

La prueba de pantalla `--confirmacion-resumen-voz` mantiene el audio de cierre pendiente para comprobar que no se desconecta antes de tiempo, verifica que el texto hablado ya está visible y luego completa la reproducción. La suite del hook cubre eventos tardíos, interrupción y lectura sin micrófono. La prueba conectada `node scripts/check-familia-voz-live.cjs --cierre` comprueba ambos mensajes con audio real y textos inventados.

### Correcciones en las preguntas iniciales de fase 2 (RDA)

Mientras haya una pregunta RDA pendiente, el snapshot incluye únicamente las preguntas RDA ya contestadas y sus opciones canónicas en `corregiblesRda`. BPO puede emitir `editar` con `questionIdCorregir` y `valor`; si faltan datos, conserva la solicitud entre turnos y pregunta por el dato que falta. No dirige esa intención a la confirmación del resumen.

La pantalla envía la corrección al mismo controlador RDA, con `accion: editar`, la pregunta actual, versión, generación y requestId. `rdaVersion` protege tanto la voz como el guardado frente a respuestas antiguas. Los reintentos no duplican el historial; al cambiar factores se retiran solo los detalles de categorías deseleccionadas. Después se sincroniza la pregunta pendiente con la voz. El bloque cerrado y la entrevista completada no se reabren por esta vía.

Tras recibir el guardado, la pantalla muestra `confirmacionCorreccion.texto` y solicita su lectura mediante `avisoCorreccionId`. Crisalia reconstruye el aviso desde la última corrección persistida y rechaza IDs antiguos o inventados; el navegador no proporciona el texto hablado. BPO lo lee una vez después del `view_ready`, antes de la pregunta pendiente, incluida la de exámenes al terminar RDA. Repetir la pregunta no repite el aviso, y recargar la página no vuelve a anunciar una corrección histórica.

La proyección al RDA sustituye únicamente una copia automática que aún coincide con el dato anterior, conserva registros transmitidos y cambios médicos, y permite recuperar un fallo de sincronización. La preparación clínica utiliza las respuestas actualizadas al terminar el bloque.

Pruebas: `node --test scripts/test-preguntas-rda.cjs`, `node scripts/test-fase1-ui.cjs --correcciones-rda-voz`, `python scripts/verificar_correcciones_interrogatorio.py --crisalia-env <ruta> --rda` y `node scripts/check-familia-voz-live.cjs --correccion-rda`. Las pruebas conectadas utilizan frases ficticias y no modifican entrevistas de pacientes.

### Exámenes mientras se prepara la fase 2

La pantalla de subida usa `questionId: _examenes`, modo `examenes` y la versión RDA. Crisalia valida que terminó RDA y que los exámenes siguen pendientes; devuelve el texto literal visible, sin la pregunta clínica que el Agent prepara en segundo plano. El snapshot permanece estable cuando termina esa preparación, de modo que BPO puede leer la pregunta desde que aparece sin cortarla ni repetirla.

Una negativa explícita como «no tengo exámenes» emite `responder` con `valor: no_tengo`. La pantalla comparte la continuación con el botón, espera la preparación pendiente y utiliza la versión clínica actual. Una respuesta afirmativa o incierta recibe instrucciones para adjuntar los archivos en pantalla; no adelanta la entrevista. Elegir archivos o subirlos pausa la voz para impedir que una respuesta tardía omita la selección.

Pruebas: `node scripts/test-fase1-ui.cjs --examenes-voz`, `node scripts/test-fase2-ui.cjs`, `python scripts/verificar_correcciones_interrogatorio.py --crisalia-env <ruta> --examenes` y `node scripts/check-familia-voz-live.cjs --examenes`. Las pruebas conectadas usan datos ficticios.

### Tabla de síntomas por voz (`s03_sintomas_tabla`)

El intérprete `sintomasConversacion.ts` acumula un borrador en `fase1.borradorSintomas`. Cada turno extrae celdas parciales con citas literales, conserva las demás y pregunta por un solo dato pendiente. Las cantidades habladas se mantienen como texto; no se deducen causas, horarios ni frecuencias numéricas. El frontend presenta esas filas y envía los cambios manuales junto con el siguiente turno de voz. La pregunta que devuelve el controlador es también la que BPO anuncia tras confirmar la vista.

Pedir guardar o continuar confirma las filas conocidas, aunque falten detalles; desconocer un dato no inventa una respuesta ni borra síntomas. La confirmación manual sigue disponible. El borrador y el seguimiento usan el control de versión, propiedad, reintento y persistencia de fase 1, por lo que se recuperan al recargar. Las alertas clínicas mantienen el enrutamiento existente. BPO trata las correcciones de cualquier columna como respuesta a la tabla actual, aunque esté preguntando por otra celda; corregir datos ajenos a la tabla conserva el flujo de edición anterior.

Pruebas específicas:

```text
CrisaliaBack:
node --test scripts/test-sintomas-conversacion.cjs scripts/test-fase1.cjs
node scripts/check-sintomas-conversacion-bedrock.cjs

CrisaliaFront:
node scripts/test-fase1-ui.cjs --sintomas-voz

MozartBPO-Back:
python scripts/verificar_correcciones_interrogatorio.py --crisalia-env <ruta-a-CrisaliaBack/.env> --sintomas
```

Las dos pruebas conectadas usan exclusivamente frases sintéticas. La prueba de navegador comprueba las celdas visibles, la coincidencia entre pregunta visible y hablada, edición manual combinada con voz, reintentos, recarga y confirmación. El micrófono y el transporte se sustituyen en esta prueba.

Sin red externa ni pacientes reales:

```text
CrisaliaBack:
node --test scripts/test-interrogatorio-voz.cjs scripts/test-fase1.cjs scripts/test-fase2.cjs
node node_modules/typescript/bin/tsc --noEmit

CrisaliaFront:
node scripts/test-interrogatorio-voz-ui.cjs
node scripts/test-fase1-ui.cjs
node scripts/test-fase2-ui.cjs
node node_modules/vite/bin/vite.js build

MozartBPO-Back:
python -m unittest discover -s tests -p test_interrogatorio_voz.py -v
python -m unittest discover -s tests -p test_interrogatorio_voz_config.py -v
python -m unittest discover -s tests -p test_copiloto_clinico.py -v
python -m unittest discover -s tests -p test_clinical_livekit.py -v
python -m unittest discover -s tests -p test_copiloto_compatibilidad_agentes.py -v

MozartBPO-Front:
npm run build
```

Las pruebas de navegador sustituyen LiveKit, micrófono, audio, IA y persistencia por dobles sintéticos según la suite. Verifican el hook React real, sincronización, interrupciones, duplicados, dictado y arranque; las suites de fase 1 y 2 recorren las pantallas y controladores reales. La comprobación completa de tipos del frontend (`tsc -p tsconfig.app.json --noEmit`) presenta errores anteriores a esta función; el build Vite sí pasa.

La prueba conectada de `scripts/verificar_interrogatorio_local.py` pasó: sesión por la API local, audio real recibido, explicación mediante Bedrock y TTS, frase ficticia con pausa y rectificación enviada por LiveKit al STT, una sola acción con la frase completa y revisión correcta, corrección en dos turnos con el clasificador real y cierre de sesión. No utiliza pacientes ni persiste entrevistas clínicas.

La regresión de pausas/correcciones pasó 46 pruebas de voz/BPO, 8 del transporte clínico, 151 de las fases 1 y 2, la suite del hook de voz y 17 recorridos de la pantalla de fase 1. Uno de estos recorre la corrección por voz desde un editor pendiente, el guardado del dato anterior, la sincronización, la reapertura del micrófono y el avance al contestar la pregunta pendiente. El backend pasa `tsc --noEmit`; el frontend compila con Vite y mantiene sus errores de tipos preexistentes.

La aceptación con un usuario todavía debe cubrir micrófono físico en el navegador, interrupción mientras habla, cambio manual de pregunta durante una frase, dictados largos, pausa/reanudación, reconexión y las dos fases. Las pruebas automatizadas usan datos ficticios y no sustituyen esta aceptación con micrófono físico.
