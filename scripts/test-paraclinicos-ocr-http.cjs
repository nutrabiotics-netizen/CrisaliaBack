// HTTP real en loopback. Autenticación y controlador del proyecto con datos sintéticos en memoria.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const { harness, load } = require('./test-fase2.cjs');

const tipos = load('src/types/index.ts');
const env = { JWT_SECRET: 'solo-para-pruebas-locales-de-ocr' };
const auth = load('src/middleware/auth.ts', { jsonwebtoken: jwt, '../types': tipos }, env);
const limite = 2 * 1024 * 1024;
const adulterado = JSON.stringify({
  paraclinicos: Array.from({ length: 20 }, (_, i) => ({
    nombre: 'examen-' + i + '.pdf',
    ocrValores: Array.from({ length: 40 }, (_, j) => ({
      nombre: 'Indicador de laboratorio de prueba ' + j, valor: '123.45', unidad: 'mg/dL',
      referencia: 'Intervalo de referencia del laboratorio',
    })),
  })),
});

const json = JSON.stringify({paraclinicoIds:Array.from({length:20},(_,i)=>String(i+1).padStart(24,'0'))}).padEnd(110*1024);

test('rechaza valores del navegador e informes ajenos sin modificar el interrogatorio', async t => {
  const {h,enviar}=await servidor(t);
  assert.equal((await enviar(adulterado)).status,400);
  assert.equal((await enviar(JSON.stringify({paraclinicoIds:['f'.repeat(24)]}))).status,409);
  assert.equal(h.doc.respuestas.examenes_paraclinicos,undefined);
});

async function servidor(t) {
  const h = harness();
  const { _id, pacienteId } = h.doc;
  const router = load('src/routes/paciente/interrogatorio/paraclinicosOcr.ts', {
    express, '../../../middleware/auth': auth, '../../../types': tipos,
    '../../../controllers/paciente/interrogatorio/interrogatorioController': {
      async agregarParaclinicosOcr(req, res) {
        assert.equal(req.userId, pacienteId);
        assert.equal(req.params.interrogatorioId, _id);
        const r = await h.ocr(req.body);
        res.status(r.statusCode).json(r.body);
      },
    },
  }).default;
  const app = express();
  const base = '/api/paciente/interrogatorio';
  app.use(base, router);
  app.use(express.json());
  app.use((_req, res) => res.sendStatus(204));
  // Identifica errores que alcanzan el lector general, sin alterar el resto de la API.
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ general: true, tipo: err.type, limite: err.limit }));
  const http = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => http.close(resolve)));
  await once(http, 'listening');
  const enviar = (body, { ruta = 'paraclinicos-ocr', metodo = 'POST', rol = 'paciente' } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (rol) headers.Authorization = 'Bearer ' + jwt.sign({ userId: pacienteId, role: rol }, env.JWT_SECRET);
    return fetch('http://127.0.0.1:' + http.address().port + base + '/' + _id + '/' + ruta, { method: metodo, body, headers });
  };
  return { h, enviar };
}

test('OCR admite 20 exámenes por encima de 100 KB y hasta 2 MB inclusive', async t => {
  const { h, enviar } = await servidor(t);
  assert.ok(Buffer.byteLength(json) > 100 * 1024);
  for (const cuerpo of [json, json.padEnd(limite)]) {
    const res = await enviar(cuerpo);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).data.valoresGuardados, 20);
    const guardados = h.doc.respuestas.examenes_paraclinicos;
    assert.equal(guardados.length, 20);
    assert.equal(guardados[19].valores.length, 40);
  }
});

test('OCR rechaza 2 MB más un byte con 413 y un JSON mal formado con 400, sin guardar', async t => {
  const { h, enviar } = await servidor(t);
  const exceso = await enviar(json.padEnd(limite + 1));
  assert.equal(exceso.status, 413);
  const error = await exceso.json();
  assert.equal(error.success, false);
  assert.match(error.message, /resultados.*2 MB.*menos archivos/);
  const invalido = await enviar('{');
  assert.equal(invalido.status, 400);
  assert.match((await invalido.json()).message, /resultados/);
  assert.equal(h.doc.respuestas.examenes_paraclinicos, undefined);
});

test('solo el POST exacto de OCR admite JSON mayor y se autentica antes de leerlo', async t => {
  const { enviar } = await servidor(t);
  assert.equal((await enviar('{', { rol: null })).status, 401);
  assert.equal((await enviar('{', { rol: 'medico' })).status, 403);
  for (const opciones of [{ ruta: 'perfil-radar' }, { ruta: 'paraclinicos-ocr/otra' }, { metodo: 'PUT' }]) {
    const res = await enviar(json, opciones);
    assert.deepEqual(await res.json(), { general: true, tipo: 'entity.too.large', limite: 100 * 1024 });
  }
});
