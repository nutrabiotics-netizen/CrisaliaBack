# Laboratorios en la fase 2

La pantalla de preconsulta usa el mismo multipart de paraclínicos con el campo fase2=true. Las cargas de perfil siguen su ruta anterior. Desplegar juntos frontend y backend. La ruta de vinculación ya no admite el formato anterior con valores OCR del navegador.

## Flujo

1. El backend extrae texto de PDF o usa Textract. Coteja nombre, apellidos, número de documento y sexo biológico con el paciente autenticado. Requiere campos rotulados en líneas independientes como «Paciente: Nombre Apellido», «Documento: 00000001» y «Sexo: F». Una discrepancia permite el guardado como adjunto pendiente y excluye el informe del análisis. Si se marca «Es de otra persona», se omiten OCR y Bedrock. Si faltan campos y se detectan filas de laboratorio legibles se activa la vía provisional descrita abajo. No se autentica la firma del emisor.
2. Guarda el original en S3 y registra Paraclinico tras validar la entrevista y su generación. Los adjuntos pendientes usan cifrado aws:kms, una clave interna y enlaces de 15 minutos para el paciente y el médico con cita. Verificar los permisos de escritura y descifrado del rol de la aplicación antes de desplegar. El campo interrogatoriosFase2 conserva referencias de las entrevistas. Deduplica por paciente y SHA-256 de los bytes. Una copia reescaneada puede tener otro hash. No equivale a un historial de correcciones clínicas.
3. Retira cabeceras reconocidas, sin garantía de anonimización de texto libre. El agente recibe texto, nunca píxeles. Exige JSON y evidencia textual. Se rechazan contenidos vacíos o mayores de 40 000 caracteres y salidas no comprobables. No asumir que el OCR o el modelo detectan todas las filas. La fecha de carga no sustituye a la toma.
4. La respuesta de carga entrega _id y posibleCritico para informes verificados. Los pendientes devuelven adjuntoId y, si procede, orientacion. Un reintento usa la copia existente. Un fallo posterior al almacenamiento puede dejar el archivo guardado sin lectura, fuera del interrogatorio.
5. POST /paciente/interrogatorio/:interrogatorioId/paraclinicos-ocr recibe paraclinicoIds (hasta 20), generacion y reemplazarPreparacion. Solo incorpora lecturas listas del paciente. En respuestas.examenes_paraclinicos, archivo y paraclinicoId identifican el documento. contexto es una sugerencia de IA. La preparación anticipada se invalida cuando cambia el contexto.

## Lectura provisional de capturas

El extractor ordena por página y coordenadas de las líneas de Textract. Admite filas de nombre, marca opcional, valor con comparador, unidad y hasta dos celdas de referencia. Conserva la evidencia de cada fila. El modelo elige temas permitidos e información pendiente. No genera de nuevo las mediciones de las tablas. Una salida con errores de formato se reintenta una vez y luego se marca como pendiente. Los informes narrativos usan validación literal. Un recorte sin identidad ni filas numéricas legibles queda como adjunto pendiente sin temas.

Cuando falta identidad y hay una tabla, el backend envía solo las filas detectadas a Bedrock, guarda el original pendiente sin registrar valores clínicos, y devuelve una orientación firmada con vigencia de una hora y ligada a la cuenta, entrevista y generación. El navegador envía orientaciones junto a paraclinicoIds. Se conservan temas en fase2.temasProvisionales para seleccionar preguntas del catálogo, fuera de respuestas.examenes_paraclinicos. No sirven para emitir avisos, establecer diagnósticos ni respaldar la síntesis clínica. La selección está condicionada por las preguntas disponibles y el motivo de consulta. La prioridad de alertas se mantiene.

La coincidencia de encabezados requiere etiquetas compatibles. El OCR no garantiza la detección de todos los datos identificativos, la captura de filas fuera de formato ni la separación de documentos mezclados. No se debe usar esta prueba como certificación clínica. Se requiere JWT_SECRET configurado para el intercambio firmado.

## Configuración

El runtime usa AWS_REGION (por defecto us-east-1) y las credenciales del SDK. BEDROCK_LABORATORIOS_AGENT_ID usa por defecto 31QIDL36SB y BEDROCK_LABORATORIOS_ALIAS_ID usa TSTALIASID. Antes de producción configurar un alias versionado, verificar permisos de invocación, acceso privado a originales, gestión de datos y el índice único parcial por paciente y fase2Hash. No subir informes a la KB docente.

El aviso visual y la notificación interna del médico no garantizan entrega. No hay integración con el Cuidador Digital ni canal directo. Se requiere aprobación clínica de las alertas y validación con formatos representativos, documentos multipágina y escaneados. La ruta no sustituye la revisión médica. Probar en entorno aislado con datos sintéticos.

## Pruebas desde CrisaliaBack

- node --test scripts/test-laboratorios-fase2.cjs scripts/test-paraclinicos-ocr-http.cjs scripts/test-fase2.cjs scripts/test-fase2-prompt.cjs
- node -r ts-node/register/transpile-only scripts/test-laboratorios-bedrock.cjs --textract (consume AWS con documentos generados en memoria)
- Desde CrisaliaFront, node scripts/test-fase2-ui.cjs ejecuta Chrome con red interceptada.

## Resumen médico tras confirmar

La escritura que confirma la fase 2 añade un trabajo en resumenesFase2 si la entrevista incluye referencias de paraclínicos. El paciente no espera a Bedrock. Solo se procesan documentos de ese paciente vinculados a la entrevista, con lectura lista y mediciones, excluyendo los pendientes de verificación. Las entrevistas ya cerradas antes del cambio siguen usando la generación bajo demanda.

El proceso persistente de src/server-ws.ts o src/index.ts fuera de Vercel consulta la cola cada cinco segundos. En Vercel se requiere que el servidor persistente esté activo y conectado a la misma base de datos. Se recuperan reservas vencidas tras doce minutos. Hay tres intentos con esperas de treinta y sesenta segundos. El estado error no impide que el médico vuelva a solicitar el resumen.

La vista del médico conserva el control de acceso y utiliza el mismo servicio que el trabajo automático. Paraclinico.resumenMedico guarda texto y huella de entrevista, mediciones y contexto seleccionado. Los resultados válidos se reutilizan en reintentos. Las solicitudes simultáneas en un mismo proceso comparten la generación. El texto de analisisIA y las notas médicas permanecen independientes.

Prueba local con persistencia simulada mediante `node --test scripts/test-resumenes-auto.cjs`. La variante `node scripts/test-resumenes-auto.cjs --bedrock` realiza una generación real con datos sintéticos y requiere credenciales configuradas.
