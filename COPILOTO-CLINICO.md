# Copiloto de examen físico: Crisalia + BPO

Implementación local en CrisaliaBack/Front y MozartBPO-Back/Front. Usa el servicio LiveKit/Deepgram existente de BPO. No usa ElevenLabs ni copia claves de proveedores. No modifica la Lambda académica.

## Flujo

1. **Invitar al examen físico** verifica que el médico pertenece a la cita y envía a BPO los campos clínicos permitidos de la preconsulta y del formulario actual.
2. BPO crea una sesión privada en `/clinical/start` del servicio de voz. El navegador recibe un token LiveKit corto y limitado a esa sala. El worker recibe por separado un ticket de un solo uso para el WSS del motor clínico.
3. LiveKit recibe una copia del micrófono del médico; Deepgram Nova-3 en español la transcribe. BPO consulta `AgenteAcademico`; Claude prepara una respuesta breve basada en el reporte. Deepgram Aura genera la voz y LiveKit la entrega al navegador.
4. En videoconsulta, Web Audio conecta únicamente la voz del bot a un segundo asistente Chime `copiloto-*`. Médico y paciente lo escuchan. El audio mezclado de la llamada y el micrófono remoto del paciente no se publican hacia LiveKit. En consulta presencial se usan altavoces locales.

El adaptador mantiene un elemento de audio silenciado para activar el stream remoto en Chromium; la salida audible pasa únicamente por el grafo Web Audio y respeta silencio/interrupción. El cierre libera ese elemento y sus referencias.

El navegador del médico aloja el puente; cerrar o recargar requiere volver a invitar al copiloto. Usa un DeviceController propio y no detiene el micrófono original al retirarse.

Se puede decir **Copiloto** seguido de una pregunta, pulsar **Hablar con el copiloto**, escribir, pausar escucha, silenciar voz o interrumpir. Se respeta el silencio del médico en videoconsulta. Los fragmentos finales STT se agrupan tras 550 ms sin otro fragmento; las transcripciones parciales permiten interrumpir al dirigirse al copiloto.

**Actualizar caso** abre una sesión nueva con los cambios actuales y recalcula evidencia. Las aclaraciones reutilizan el reporte en memoria; nuevas preguntas pueden consultar la Lambda. Las sugerencias no se guardan automáticamente como hallazgos. El reporte y las referencias quedan visibles para revisión del médico.

## Saludo durante la consulta académica

Al comenzar la primera consulta académica de una sesión, el copiloto dice: «Hola, doctor. Estoy revisando la información de la preconsulta y de la consulta actual, y consultando las fuentes académicas para orientarte con el examen físico».

El backend conserva ese saludo para la primera invocación académica de la sesión. Antes de cada nueva invocación posterior dice: «Doctor, estoy consultando nuevamente las fuentes académicas para responder a tu pregunta». Las aclaraciones que reutilizan el reporte y la espera de una misma petición ya enviada no generan otro aviso. Una nueva invitación o Actualizar caso abre otra sesión y vuelve a saludar.

Lambda continúa sin esperar a la síntesis. Deepgram reproduce ambos avisos con la misma voz y cola que la orientación, evitando superposición. Los avisos no entran en el historial del modelo ni en la evidencia. Sus textos operativos están en `ACADEMIC_GREETING` y `ACADEMIC_RECHECK_NOTICE` del router clínico; el prompt configurable del agente sigue gobernando la orientación.

El estado de Crisalia permanece en «Consultando y validando fuentes académicas…» mientras suena el aviso. Silenciar, interrumpir y retirar el copiloto mantienen sus efectos. Los eventos `audio_start` distinguen `proposito: aviso` de `respuesta`; `aviso_audio_ms` mide el primer audio del saludo o aviso breve del turno y `primer_audio_ms` conserva la medición de la respuesta médica.

Aplicado el 2 de diciembre de 2026 a la API clínica local y a `mozart-copiloto-local.service`, comprobando que no hubiera salas clínicas activas. El adaptador anterior quedó respaldado en `/home/ubuntu/MozartBPO-BackTelefonia/pipecat/clinical_livekit.py.antes-saludo-20261202T172927Z`. El servicio general de llamadas no se reinició.

Verificación: 43 pruebas Python aprobadas y prueba de interfaz con React/Web Audio para estado, silencio, interrupción y rechazo de audio tardío. La prueba real con un caso totalmente ficticio recibió audio no silencioso del saludo antes de la evidencia (pico 0,467), exactamente un aviso, dos respuestas, reporte de 9.015 caracteres y cierre HTTP 200. Se midieron 25,6 s de Lambda, 27,1 s hasta el audio de orientación y 1,6 s para la aclaración; el aviso se generó a los 52 ms del turno en el worker. Estas métricas no representan latencia completa percibida. La prueba usó preguntas escritas y reproducción real; no incluyó micrófono de un médico ni reunión Chime real. Recargar Crisalia y volver a invitar para usar el cambio.

Ampliación verificada para consultas posteriores: 44 pruebas Python aprobadas, incluidas nuevas búsquedas por herramienta, reutilización del mismo reporte e interrupción sin duplicar invocaciones ni avisos. Se reinició únicamente la API clínica local, sin sesiones activas. La prueba real con datos totalmente ficticios completó tres turnos: primera consulta con saludo, otra consulta a Lambda con aviso corto y una aclaración con evidencia reutilizada sin aviso. Hubo exactamente dos avisos y tres respuestas con audio real, ambos avisos antes de su nueva evidencia, sin errores y con cierre HTTP 200. El servicio de voz existente ya soportaba ambos avisos y no requirió otro reinicio.

## Prompt configurable del agente en BPO

El copiloto usa el campo `system_prompt` guardado en **Copiloto Examen Físico** para definir tono, estructura y nivel de detalle de la conversación. Con motor Claude se edita en **Prompt del sistema**; con motor Bedrock Agent y copiloto habilitado, en **Copiloto clínico · Crisalia → Prompt del copiloto**. Ambos controles guardan el mismo campo. Ejemplo: «Habla al médico con tono profesional. Explica un paso a la vez y amplía el detalle cuando te lo pida».

Después de guardar, retirar el copiloto y volver a invitarlo. El prompt se captura al iniciar la sesión; una sesión abierta conserva su configuración. Si el campo está vacío, se mantiene el estilo breve predeterminado. La configuración no sustituye las reglas clínicas: las afirmaciones deben salir de la evidencia académica, no se inventan hallazgos y el médico valida las sugerencias. El prompt del agente no se envía a Lambda como evidencia ni modifica sus instrucciones de recuperación y validación.

Verificación: 41 pruebas Python, cuatro de configuración de BPO Front y compilación frontend aprobadas (con avisos previos del proyecto). Dos pruebas contra el modelo real, con datos ficticios y copias del agente en memoria, confirmaron que cambiar el prompt cambia el comienzo y estilo de la respuesta. No se sobrescribió el prompt guardado del agente durante las pruebas. La API clínica local se reinició para aplicar el cambio.

## Resumen revisable al retirar al copiloto

**Retirar copiloto** detiene la escucha y la salida audible, retira el participante y solicita un borrador con tres apartados editables: hallazgos comunicados por el médico, sugerencias de la IA y pendientes. La generación usa únicamente los intercambios dirigidos al copiloto, no la transcripción completa médico/paciente ni la preconsulta como si fuera una observación nueva del médico. Omite el saludo, los avisos de espera y la instrucción automática inicial. No transforma preguntas, hipótesis ni sugerencias en hallazgos realizados; conserva negaciones y correcciones. El resumen tiene instrucciones documentales propias y no hereda el prompt de estilo del agente.

El médico edita los tres apartados, marca que los revisó y pulsa **Guardar resumen en la consulta** antes de finalizarla. El borrador no confirma hallazgos ni rellena automáticamente el formulario de examen físico. El guardado conserva el borrador original, el contenido revisado, el médico revisor y la fecha; un resumen confirmado no se sobrescribe con otra generación. Los resúmenes guardados se muestran en el panel del copiloto y en **Resumen de la consulta**, también tras recargar. Son anexos vinculados a la cita, no una modificación automática de la HC firmada ni de sus PDF existentes.

**Llenar HC con Crisal•IA** sigue su flujo existente: toma la transcripción general y las secciones actuales, con apoyo de la preconsulta, para completar la HC. No llama a la generación de este resumen ni incorpora automáticamente sus sugerencias como hallazgos. El resumen del copiloto se genera con **Retirar copiloto** o automáticamente al salir hacia el cierre de consulta.

**Cierre de consulta:** carga los resúmenes por `citaId` desde la API autenticada. Los borradores se pueden revisar, editar y confirmar en esta pantalla; los ya guardados se consultan en su versión revisada. Si la generación sigue en curso, el panel actualiza el resultado; ante fallos permite volver a cargar o reintentar la generación. El listado informa si la cita está cerrada para mostrar sus borradores como no confirmados y de solo lectura.

**Paso automático al cierre:** tanto **Ir a Cierre de consulta** como **Finalizar consulta** desde la pantalla activa retiran al copiloto si tiene una sesión abierta. Detienen su escucha y audio, solicitan el borrador y esperan el retiro antes de desmontar el componente; los botones muestran el estado de preparación y evitan solicitudes duplicadas. Si ya se estaba retirando manualmente, esperan esa misma operación. Un resumen ya generado se reutiliza. Tras el retiro automático, la cita sigue abierta para la revisión; el médico confirma y guarda el contenido y finaliza desde el cierre. Si la generación falla, la voz se cierra y se pasa el identificador de sesión para ofrecer recuperación incluso si el servidor no alcanzó a registrar el borrador. Los resúmenes guardados se recuperan de la base de datos, no del estado de navegación. Una navegación por otros enlaces o el cierre abrupto del navegador conserva su limpieza habitual y no inicia esta generación automática.

Persistencia y recuperación: BPO registra temporalmente los mensajes del médico y las respuestas completas generadas por IA, aparte de la memoria conversacional de ocho mensajes. El registro admite 200 entradas y 128.000 caracteres; si se supera, el borrador se marca explícitamente como parcial. Durante la sesión tiene la caducidad de la sesión; al cerrar conserva el registro hasta 30 minutos para recuperar la generación. Mongo elimina por TTL, de forma asíncrona. Al generar correctamente el borrador se elimina el registro de intercambios de BPO, conservando solo el resultado temporal para reintentos. Crisalia almacena el borrador y su versión revisada en `ResumenCopilotoClinico`, ligados a la cita y al médico. Las consultas y el guardado validan esa relación; el guardado exige revisión explícita, una versión vigente y consulta abierta. La salida de voz no graba audio para este resumen.

Rutas nuevas: BPO `POST /copiloto-clinico/{agent_id}/sesiones/{session_id}/resumen`; Crisalia `POST /medico/copiloto-voz/sesiones-clinicas/:sessionId/finalizar`, `GET /medico/copiloto-voz/resumenes/:citaId` y `PUT /medico/copiloto-voz/resumenes/:resumenId`. Cerrar por navegación, error o Actualizar caso sigue liberando la voz; la generación del borrador corresponde al botón Retirar y a su reintento explícito.

Verificación del 2 de diciembre de 2026: 52 pruebas Python, 17 pruebas de CrisaliaBack, TypeScript completo de CrisaliaBack, TypeScript de los componentes/hook nuevos y prueba React/Chrome de revisión, edición, silencio, interrupción, cierre y recuperación al recargar. Se inspeccionó visualmente el editor. Con un caso totalmente ficticio se verificaron Lambda, dos respuestas con voz real, generación del borrador por el modelo, edición y persistencia mediante los controladores y Mongo reales, lectura tras cerrar la cita y rechazo de otro médico. Los registros de prueba en Crisalia se eliminaron por sus IDs exclusivos. El modelo envolvió inicialmente el JSON en Markdown; se admitió ese envoltorio completo sin relajar campos ni aceptar prosa adicional, y el reintento recuperó el mismo registro temporal. API clínica local actualizada y rutas disponibles en CrisaliaBack local; no se desplegaron las aplicaciones de producción.

## Cambio del agente existente a Bedrock Agent (2 de diciembre de 2026)

Se actualizó únicamente `motor: claude` a `motor: bedrock_agent` en el agente `6b0f80bb4d5f6e6f36f14d77` de `nutrabioticsbpo`. Se comprobó que el resto del documento permaneciera idéntico, incluidos prompt, modelo, ARN y credencial de API externa. La configuración clínica habilitada con ARN válido pasó el validador sin exigir Agent ID ni Alias ID. El formulario carga ahora Bedrock Agent y permite editar el prompt en el bloque clínico. Recargar BPO y abrir de nuevo el editor; en Crisalia, volver a invitar al copiloto para usar una sesión nueva.

Verificación con el motor ya guardado: las cuatro pruebas de configuración del frontend pasaron. La primera apertura de la prueba real agotó su espera de 25 s; los servicios siguieron disponibles y una comprobación de autenticación y acceso a Mongo respondió en 0,34 s. La repetición, sin cambiar nuevamente la configuración, completó BPO → Lambda → LiveKit/Deepgram con contexto totalmente ficticio extenso, reporte de 7.709 caracteres, dos respuestas, audio decodificado no silencioso (pico 0,918) y cierre HTTP 200. Lambda tardó 27,5 s; el primer audio se generó a los 29,2 s y el de la aclaración a los 2,0 s. Son métricas de generación en el worker, no de latencia completa percibida. Se probaron inicio y pregunta escrita, con reproducción real; no se probó habla del médico ni una reunión Chime real en esta verificación.

## Incidencia de Lambda con contexto extenso (2 de diciembre de 2026)

Después de la prueba desde Crisalia se reprodujo, usando solo datos ficticios, un `FunctionError: Unhandled` / `ValidationException` en `Retrieve`: `HYBRID search type is not supported ... because your text is not filterable`. La comparación directa mostró que HYBRID acepta una consulta breve pero rechaza una extensa de 13.560 caracteres; SEMANTIC devolvió resultados con ambas longitudes y con los filtros de los orígenes A y B.

**Corrección publicada en AWS:** se cambió únicamente `overrideSearchType: HYBRID` por `SEMANTIC` dentro de `recuperar_origen` de AgenteAcademico. Conserva filtros, validación documental y generación del reporte. Se descargó el paquete publicado y se comprobó que su código coincidiera exactamente con el editor antes de modificarlo; SHA256 normalizado anterior `ed505b96f6a86fff772089092e766b432713784d0c9d07f40a53f68990bc831d`, corregido `5a532ceac5210ff205091a00cb0e4d4a7dd390aea164a7c0b3a4e94e8478e95c`. AWS confirmó que la función se actualizó correctamente.

`scripts/preparar_lambda_academica.py` verifica mediante AST que solo cambie el modo de búsqueda. Las copias revisadas están en `MozartBPO-Back/tmp/copiloto-voz/lambda-publicada-antes-semantic.py` y `lambda-publicada-semantic.py`; el paquete original descargado se conserva para recuperación. La credencial de integración sigue limitada: la publicación se hizo desde la consola autenticada, sin ampliar permisos.

La copia corregida ya se había ejecutado localmente contra Bedrock con un caso totalmente ficticio de 13.116 caracteres: produjo un reporte validado de 9.068 caracteres en 25,2 s. La API clínica local distingue `busqueda_no_compatible`, errores de validación de evidencia y formato, sin exponer mensajes/stack de AWS ni datos clínicos. Pasaron 37 pruebas Python.

Verificación posterior al despliegue: caso totalmente ficticio extenso a través de BPO → Lambda → LiveKit/Deepgram, dos turnos completos y audio real decodificado (pico 0,71), reporte de 7.937 caracteres y cierre HTTP 200. Lambda tardó 27,3 s; primer audio 30,1 s; aclaración con evidencia reutilizada 3,1 s. API clínica y túnel respondieron HTTP 200. Se mantuvieron las validaciones de fuentes y no se reenviaron datos de pacientes para esta prueba.

## Conexión local al servidor nuevo de Nutrabiotics

Configuración aplicada el 2 de diciembre de 2026:

- Servidor: `100.59.54.169`, usuario SSH `ubuntu`.
- Voz existente: `https://voice.nutrabioticsbpo.mozartai.com.co`.
- LiveKit: `wss://livekit.nutrabioticsbpo.mozartai.com.co`.
- Base migrada: `nutrabioticsbpo`. El registro maestro del tenant todavía señala la base antigua `nutrabiotics`; por eso esta prueba utiliza una API clínica dedicada, sin el prefijo `/nutrabiotics`.
- Agente: **Copiloto Examen Físico**, ID `6b0f80bb4d5f6e6f36f14d77`. Conserva su clave de API externa y su ARN configurado: `arn:aws:lambda:us-east-1:311493920943:function:AgenteAcademico`.
- CrisaliaBack local: `COPILOTO_BPO_API_URL=http://127.0.0.1:8002/api`. Su ID y clave se guardan solo en el `.env` del backend.

Se instaló `mozart-copiloto-local.service` en el servidor nuevo, habilitado al arrancar, con escucha exclusiva en `127.0.0.1:8766`. Usa `pipecat/clinical_server.py` y `clinical_livekit.py` en `/home/ubuntu/MozartBPO-BackTelefonia/pipecat`. Hereda únicamente las claves LiveKit/Deepgram del entorno existente mediante `COPILOTO_PROVIDER_ENV_FILE`; esas claves no se copiaron al equipo local. Un `COPILOTO_VOICE_TOKEN` independiente autentica este proceso. La configuración privada remota está en `/home/ubuntu/.config/mozart-copiloto/local.env`, con permisos 0600.

El servicio general `server-mozart` conserva su implementación desplegada. Solo se añadieron las reservas de salas `clinical-*` a sus endpoints genéricos y webhook, verificando que no había llamadas activas antes de reiniciarlo. Copia previa: `/home/ubuntu/MozartBPO-BackTelefonia/pipecat/server_mozart.py.copiloto-backup-20261202T152436Z`. El script `scripts/preparar_guardas_copiloto.py` valida por AST que el resto del código no cambie. Se verificaron Pipecat 1.6.0, LiveKit RTC 1.1.13/API 1.2.0 y Deepgram SDK 7.6.0. Revisar el adaptador al actualizar estas dependencias.

En la instalación local del 2 de diciembre no se desplegaron la API clínica de producción ni las aplicaciones Crisalia. Esta conexión sigue disponible para probar código local. La conexión productiva de BPO se habilitó el 3 de diciembre y se describe más abajo.

### Volver a levantar la prueba local

La API clínica y el túnel quedaron iniciados en segundo plano durante la instalación. Después de reiniciar el equipo, ejecutar desde `C:\Users\brian\Documents\athenea\MozartBPO-Back`, en dos terminales que deben permanecer abiertas:

```powershell
.\venv\Scripts\python.exe scripts/servir_copiloto_local.py --env-file tmp/copiloto-voz/backend-local.env --port 8002
```

```powershell
.\scripts\iniciar_tunel_copiloto.ps1 -Servidor 100.59.54.169 -Clave .\tmp\copiloto-voz\identity.pem -ArchivoHosts .\tmp\copiloto-voz\known_hosts -PuertoBpoLocal 8002 -Reconectar
```

El archivo privado `tmp/copiloto-voz/backend-local.env` selecciona la base migrada y las direcciones del túnel. `tmp/` está excluido de Git. La identidad SSH tiene permisos restringidos y se verifica contra `known_hosts`. Si se cambia de equipo, preparar estos archivos de forma privada; no incluir claves en el repositorio.

`-Reconectar` mantiene el túnel durante la prueba y reintenta después de una desconexión, con espera de 5 a 30 segundos. No lo inicia automáticamente al encender Windows ni recupera una conversación interrumpida: si ocurre durante una consulta, vuelve a invitar al copiloto cuando se restablezca. Sin esta opción, SSH termina al perder la conexión. Si BPO responde pero el servidor de voz no es accesible, Crisalia muestra un mensaje específico sobre la conexión de voz en lugar de un error genérico de configuración.

```text
CrisaliaBack -> API clínica local 127.0.0.1:8002 (base nutrabioticsbpo)
API clínica -> 127.0.0.1:18765 -> SSH -> voz remota 127.0.0.1:8766
Voz remota -> 127.0.0.1:18000 -> SSH -> API clínica local 127.0.0.1:8002
Navegador del médico <-> LiveKit de Nutrabiotics
```

La API dedicada carga Mongo desde el `.env` de BPO y cambia `DB_NAME` solo para ese proceso; no inicia los programadores ni las tareas del callcenter. No cambiar el `.env` general a la base nueva para esta prueba.

Iniciar o reiniciar CrisaliaBack (`npm run dev`) para que lea el entorno actualizado, levantar CrisaliaFront como de costumbre y usar **Invitar al examen físico** con una consulta sintética. El backend de Crisalia usa el puerto 4000. Comprobar `http://127.0.0.1:8002/health` (base `nutrabioticsbpo`) y `http://127.0.0.1:18765/health` (servicio `copiloto-clinico`) antes de probar. Si estos puertos ya responden, no iniciar procesos duplicados.

### Configuración del agente y despliegue posterior

En el formulario BPO, **Motor → Bedrock Agent** muestra **Copiloto clínico · Crisalia**. Al habilitar el copiloto y configurar un ARN válido, Agent ID y Alias ID son opcionales para este flujo. El ARN es obligatorio al habilitarlo y no tiene valor de respaldo en el código; el modelo conversacional permanece editable. Los agentes clínicos anteriores con motor Claude siguen funcionando. Los cambios se aplican a sesiones nuevas.

BPO usa la integración AWS de Claude del tenant o el rol IAM seleccionado. Se comprobó `lambda:InvokeFunction` con DryRun 204 y con invocaciones reales sintéticas. La Lambda mantiene su propio rol y contrato; no se modificó su implementación.

Para producción, publicar los routers/utilidades clínicas y aplicaciones, definir el callback HTTPS/WSS correspondiente al despliegue y autorizar su origen en `COPILOTO_BPO_ORIGINS`. Los overrides `COPILOTO_VOICE_URL`, `COPILOTO_VOICE_TOKEN` y `COPILOTO_CALLBACK_BASE` permiten aislar esta conexión de la configuración general de voz. El callback no termina en `/api`; incluye el tenant solo en una API que realmente use ese prefijo. No reutilizar las direcciones loopback del túnel como configuración pública.

## Conexión productiva de BPO (3 de diciembre de 2026)

BPO Back está publicado en `https://api.nutrabioticsbpo.mozartai.com.co`. Su `.env` configura `COPILOTO_VOICE_URL=http://127.0.0.1:8767`, `COPILOTO_CALLBACK_BASE=https://api.nutrabioticsbpo.mozartai.com.co` y un token clínico productivo independiente. Las credenciales permanecen en el servidor.

El nuevo `mozart-copiloto.service` arranca automáticamente, escucha solo en `127.0.0.1:8767` y utiliza el entorno Python de `MozartBPO-BackTelefonia` con el código clínico versionado en `MozartBPO-Back/pipecat`. Su configuración privada es `/home/ubuntu/.config/mozart-copiloto/production.env`, con permisos 0600. Autoriza el callback HTTPS/WSS de la API productiva y hereda LiveKit/Deepgram del archivo de proveedores existente. El servicio de voz general y `mozart-copiloto-local.service` mantienen sus procesos y puertos anteriores.

Para conectar CrisaliaBack a producción, usar `COPILOTO_BPO_API_URL=https://api.nutrabioticsbpo.mozartai.com.co/api` junto al ID y clave de API externa del agente. La prueba local con API `8002` y túnel sigue siendo independiente. Esta configuración de BPO no publica por sí misma las aplicaciones Crisalia.

Al actualizar los módulos `pipecat/clinical_*.py`, reiniciar `mozart-copiloto.service` sin sesiones clínicas activas; el despliegue habitual de BPO no reinicia automáticamente esta unidad. El detalle operativo y las rutas de respaldo están en `MozartBPO-Back/docs/copiloto-produccion.md`.

Verificación productiva con datos completamente ficticios: creación HTTP 200, callback WSS autorizado, dos turnos con audio real recibido por LiveKit, resumen de tres apartados y cierre HTTP 200. La Lambda tardó 22,1 s en el primer turno, con aviso hablado durante la espera; el segundo reutilizó evidencia y produjo audio en 1,17 s. El seguimiento se envió por datos RTC, sin micrófono físico ni interfaz de consulta de Crisalia en esta comprobación.

## Aislamiento y cierre

La API comprueba la clave específica del agente y el tenant. LiveKit limita la sala a dos participantes; los endpoints genéricos rechazan `clinical-*`. El worker valida al médico para audio antes de STT y para control. El navegador acepta audio/datos solo del bot previsto.

El ticket del worker vence en dos minutos, es de un solo uso y no llega al navegador. Al consumirlo, el contexto inicial sale de Mongo; el reporte y la memoria conversacional breve viven en memoria. Para el resumen se conserva el registro temporal de intercambios descrito arriba, separado de las transcripciones del callcenter. El flujo no inicia grabación ni transfiere llamadas. Los logs propios contienen tiempos/tipos de error. El proceso clínico desactiva las trazas DEBUG de Pipecat, que incluyen el texto TTS. Revisar también la retención configurada en los proveedores.

Límite de sesión: dos horas. Crisalia renueva cada 20 segundos un lease de 60; BPO lo revisa cada 5 segundos. El worker cierra si pierde al médico, si nadie entra en 60 segundos o si el motor no responde durante 30 segundos. El cierre elimina sala LiveKit y asistente Chime. Tras una caída abrupta, la siguiente conexión limpia recursos antiguos; el asistente Chime puede persistir en AWS hasta esa limpieza o el fin de la reunión.

Interrumpir cierra inmediatamente el paso local de audio; el worker confirma tras cancelar síntesis y vaciar la cola LiveKit. Una Lambda síncrona ya enviada no puede cancelarse remotamente; su resultado no se pronuncia después de interrumpir. Los errores de conexión STT/TTS cierran la sesión de voz.

## Pruebas y latencia

Prueba real completada el 2 de diciembre de 2026 con un caso ficticio y el cliente LiveKit de Crisalia en Chrome: sesión en el LiveKit nuevo, reporte real de Lambda, dos respuestas completas, pista remota con audio decodificado no silencioso y cierre HTTP 200. La última ejecución usó también el adaptador real CopilotoAudio y midió 22,5 s de Lambda, 25,6 s hasta el primer audio generado y 2,8 s en la aclaración que reutilizó evidencia. Se comprobó señal de audio no silenciosa en el stream de salida preparado para Chime (pico normalizado 0,72); no se abrió una reunión Chime real. Se corrigió el límite de salida de 450 tokens que truncaba respuestas; se mantiene el rechazo de respuestas incompletas.

Una ejecución intermedia recibió `1011 NET-0000` del TTS de Deepgram; la sesión se cerró y una nueva prueba terminó correctamente. No se presenta como garantía de disponibilidad ni latencia. Los dos turnos exitosos usaron inicio y pregunta escrita: falta la aceptación con voz del médico y, en videoconsulta, con el paciente en Chime.

Pruebas sintéticas sin pacientes ni ejecución de proveedores:

- BPO: `venv\Scripts\python.exe -m unittest tests.test_copiloto_clinico tests.test_clinical_livekit tests.test_copiloto_voz_config tests.test_copiloto_resumen -v`.
- BPO Front: `node scripts/test-copiloto-configuracion.mjs`; `npm run build`. Comprueba ARN válido con IDs vacíos, ARN inválido, copiloto desactivado y Bedrock convencional.
- CrisaliaBack: `node scripts/test-copiloto-clinico.cjs`; `node scripts/test-copiloto-resumen.cjs`; `npx tsc --noEmit`.
- CrisaliaFront: `node scripts/test-copiloto-audio.cjs`; `node scripts/test-copiloto-clinico-ui.cjs` (Chrome/Playwright). Cubren Web Audio, Chime simulado, React, identidad LiveKit, micrófono clonado, interrupción, evidencia fragmentada y cierre. No sustituyen la prueba RTC con SDK/proveedores reales.
- Continuidad al cierre: `node scripts/test-copiloto-cierre-ui.cjs`. Prueba las pantallas reales con servicios simulados: navegación con borrador sin completar la cita, revisión, edición, guardado, recuperación tras finalizar y recargar, aislamiento entre citas, borradores de consultas cerradas, reintentos y actualización de una generación pendiente.

Validación local: 34 pruebas Python, 4 de configuración del frontend BPO, 9 de CrisaliaBack y 4 del puente de audio aprobadas, además del flujo de interfaz en Chromium. Las pruebas Python cubren ARN obligatorio, elección de función/región, Bedrock con Lambda sin IDs y rechazo de sesiones sin configurar. TypeScript de CrisaliaBack y de los módulos nuevos del frontend pasa; MozartBPO-Front compila con sus avisos existentes. El chequeo completo previo de CrisaliaFront tenía 241 errores preexistentes (comparación con HEAD sin errores nuevos); no se presenta como una compilación completa limpia.

En staging usar una consulta sintética con médico/paciente, micrófonos y auriculares. Verificar que ambos escuchan la IA, solo el médico pregunta, cambio de micrófono, mute/interrupción, caída de red, cierre de cita y actualización del caso. Revisar que los logs no incluyan datos clínicos ni credenciales.

Métricas: `lambda_ms`, `primer_texto_ms`, `primer_texto_voz_ms`, `primer_audio_ms`, `total_ms`, `cache_evidencia`. `primer_audio_ms` mide inicio del turno en el worker → primer audio sintetizado; excluye STT, agrupación, red y reproducción Chime. `total_ms` mide el motor clínico, no duración audible. El worker espera vaciar el buffer RTC antes de anunciar fin del turno.

Medir también fin de habla → audio audible en ambos clientes, p50/p95 de al menos 30 turnos iniciales y 30 aclaraciones, diferenciando Lambda fría/caliente y nueva evidencia. El reporte inicial puede tardar más que una aclaración. En las ejecuciones con turnos completos se observaron 23–32 s de espera inicial y 2,5–3,3 s para la aclaración. Son observaciones individuales; no garantizan latencia ni sustituyen la medición con médico/paciente.
