// npm run benchmark:fase2 [-- --bedrock --textos]  ·  Solo casos inventados, sin base de datos.
// Sin --bedrock mide tamaños y verifica el flujo con respuestas fijas, nunca tiempos de IA.
// La comparación usa el orquestador anterior a la optimización y mantiene fijo el controlador.
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { load, harness, seleccionar, flow } = require('./test-fase2.cjs');
const { errors } = require('./antecedentes-harness.cjs');
const real = process.argv.includes('--bedrock');
const file = 'src/services/ai/anamnesisOrchestratorService.ts';
const anterior = execFileSync('git', ['show', '85fceaa20ca8cbd3d0a4198fa21d10b4bd6109b5:' + file],
  { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
const casos = [
  ['sueño', 'Me despierto varias veces por la noche desde hace tres meses y al día siguiente me falta energía.', 's13_horas_sueno', ['s13','s23']],
  ['digestivo', 'Después de comer se me hincha la barriga y desde hace varios meses alterno entre estreñimiento y diarrea.', 's17_frecuencia_evacuacion', ['s15','s16','s17','s19','s21']],
  ['dolor', 'Me duelen las rodillas y la espalda casi todos los días desde hace ocho meses. Me cuesta salir a caminar.', 's28_dolor_cronico', ['s26','s27','s28']],
];
let cliente, redactor;
if (real) {
  require('dotenv').config({ quiet: true });
  cliente = load('src/services/ai/anamnesisAgentService.ts', {
    '@aws-sdk/client-bedrock-agent-runtime': require('@aws-sdk/client-bedrock-agent-runtime'), '../../utils/errors': errors,
  }, process.env);
  redactor = load('src/services/ai/fase2Interpreter.ts', {
    '@aws-sdk/client-bedrock-runtime': require('@aws-sdk/client-bedrock-runtime'),
  }, process.env);
}

async function medir([caso, motivo, ejemplo, areas], variante) {
  const sessionId = 'bench-fase2-' + randomUUID();
  const m = { caso, variante, bedrock: real, intentos: 0, entrada: 0, salidaJSON: 0 };
  const orquestador = load(file, { fs, path, './anamnesisAgentService': {
    async invokeAnamnesisAgent(prompt) {
      m.entrada += prompt.length;
      m.intentos++;
      const inicio = performance.now();
      try {
        const d = real ? await cliente.invokeAnamnesisAgent(prompt, { sessionId }) : seleccionar(ejemplo);
        m.salidaJSON += JSON.stringify(d).length;
        m.campos = Object.keys(d);
        m.ids = d.id_pregunta;
        return d;
      } catch (error) {
        m.error = error.cause?.code || error.code || error.name;
        throw error;
      } finally {
        if (real) m.agenteMs = (m.agenteMs || 0) + Math.round(performance.now() - inicio);
      }
    },
  } }, {}, variante === 'anterior' ? anterior : undefined);
  // La misma primera ronda fija termina con una respuesta numérica, antes de iniciar el cronómetro.
  const doc = harness().doc;
  doc.respuestas.s03_sintoma_principal = motivo;
  const h = harness({ doc,
    agent: (input, n) => n === 1 ? seleccionar('s11_nivel_estres') : orquestador.consultarSiguientePaso(input),
    async redact(qs, contexto, signal) {
      if (!real || !m.intentos) return qs.map(q => ({ id: q.id, texto: flow.textoRespaldoFase2(q) }));
      const inicio = performance.now();
      try { return await redactor.redactarPreguntasFase2(qs, contexto, signal); }
      catch (error) { m.respaldo = error.code || error.name; throw error; }
      finally { m.redaccionMs = Math.round(performance.now() - inicio); }
    },
  });
  await h.send({ accion: 'continuar' });
  await h.send({ accion: 'responder', mensajeUsuario: '5', valorRespuesta: 5 });
  if (!h.last.finRonda) throw Error('No se completó la ronda de referencia');
  const inicio = performance.now();
  const res = await h.send({ accion: 'continuar' });
  if (real) m.totalMs = Math.round(performance.now() - inicio);
  m.estado = res.statusCode;
  const estado = h.doc.fase2;
  const qs = estado.estado === 'preguntando' ? estado.preguntas : [];
  const textos = qs.map(q => flow.presentarPreguntaFase2(q).respuesta);
  m.preguntas = qs.length;
  m.temaDirecto = qs.some(q => areas.includes(q.seccionId));
  m.descartados = Array.isArray(m.ids) ? m.ids.filter(id => !estado.decision?.id_pregunta?.includes(id)) : [];
  m.repetidas = qs.length - new Set(qs.map(q => q.id)).size + qs.filter(q => q.id === 's11_nivel_estres').length;
  m.sinInterrogacion = textos.filter(t => !/¿[^?]+\?/.test(t)).length;
  console.log(JSON.stringify(m));
  if (process.argv.includes('--textos')) qs.forEach((q,i) => console.log(q.id, textos[i]));
  if (m.error || m.estado !== 200 || !m.temaDirecto || m.repetidas || m.descartados.length || m.sinInterrogacion || m.respaldo) process.exitCode = 1;
  return m;
}

(async () => {
  const resultados = { anterior: [], actual: [] };
  for (const [i, caso] of casos.entries()) {
    // Alternar el orden para repartir el coste de la primera conexión.
    for (const variante of i % 2 ? ['actual', 'anterior'] : ['anterior', 'actual']) {
      const m = await medir(caso, variante);
      if (m.error) return;
      resultados[variante].push(m);
    }
  }
  if (process.exitCode) return;
  const campos = real ? ['entrada', 'salidaJSON', 'agenteMs', 'redaccionMs', 'totalMs'] : ['entrada'];
  for (const campo of campos) {
    const promedio = datos => datos.reduce((suma, m) => suma + m[campo], 0) / datos.length;
    const antes = promedio(resultados.anterior);
    const ahora = promedio(resultados.actual);
    console.log(campo, { antes: Math.round(antes), ahora: Math.round(ahora), reduccion: (100 * (1 - ahora / antes)).toFixed(1) + '%' });
  }
})().catch(error => { console.error(error.name, error.message); process.exitCode = 1; });
