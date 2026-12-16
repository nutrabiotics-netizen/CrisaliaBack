const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function cargar(ruta, deps) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', ruta), 'utf8');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const exports = {};
  new Function('require', 'exports', 'process', outputText)(id => {
    if (!Object.hasOwn(deps, id)) throw Error('Dependencia inesperada ' + id);
    return deps[id];
  }, exports, { env: {} });
  return exports;
}

function preparar() {
  const consultas = [];
  const datos = [
    { codigo: 'R10.4', descripcion: 'TEXTO EXACTO, CON TILDE Á' },
    { codigo: 'I10', descripcion: 'Etiqueta sin relleno' },
    { codigo: 'A000', descripcion: 'Primera variante' },
    { codigo: 'A00.0', descripcion: 'Segunda variante' },
  ];
  const servicio = cargar('services/cie10/cie10Service.ts', {
    '../../models/Cie10': {
      find(filtro) {
        consultas.push(filtro);
        return {
          select(campos) { assert.equal(campos, 'codigo descripcion -_id'); return this; },
          maxTimeMS(ms) { assert.equal(ms, 5000); return this; },
          lean() { return datos.filter(d => filtro.codigo.$in.includes(d.codigo)); },
        };
      },
    },
  });
  const controlador = cargar('controllers/shared/cie10/cie10Controller.ts', {
    '../../../services/cie10/cie10Service': servicio, '../../../utils/errors': { handleError(err) { throw err; } },
  });
  const consultar = async codigos => {
    const res = { status(n) { this.code = n; return this; }, json(body) { this.body = body; } };
    await controlador.obtenerDescripcionesCie10({ body: { codigos } }, res);
    return res;
  };
  return { consultas, consultar, controlador };
}

test('consulta en lote una sola vez, conserva el texto exacto y admite equivalencias del importador SISPRO', async () => {
  const { consultar, consultas } = preparar();
  const res = await consultar([' r104 ', 'I10X', 'R104', 'R10', 'A000', 'A00.0', 'R10.5']);
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.items, [
    { codigo: 'R104', descripcion: 'TEXTO EXACTO, CON TILDE Á' },
    { codigo: 'I10X', descripcion: 'Etiqueta sin relleno' },
    { codigo: 'A000', descripcion: 'Primera variante' },
    { codigo: 'A00.0', descripcion: 'Segunda variante' },
  ]);
  assert.equal(consultas.length, 1);
  assert.equal(consultas[0].activo, true);
  assert.equal(new Set(consultas[0].codigo.$in).size, consultas[0].codigo.$in.length);
});

test('rechaza listas vacías, lotes excesivos y entradas que no sean códigos', async () => {
  const { consultar, consultas } = preparar();
  for (const valor of [undefined, 'R104', [], Array(51).fill('R104'), ['R104', {}], ['R10.'], ['texto libre']]) {
    assert.equal((await consultar(valor)).code, 400);
  }
  assert.equal(consultas.length, 0);
});

test('POST /descripciones solo consulta el catálogo tras autenticar y autorizar al médico', async () => {
  const { controlador, consultas } = preparar();
  const tipos = { UserRole: { MEDICO: 'medico', PACIENTE: 'paciente' } };
  const auth = cargar('middleware/auth.ts', {
    '../types': tipos,
    jsonwebtoken: { verify(token) {
      if (!['medico', 'paciente'].includes(token)) throw Error('Token sintético inválido');
      return { userId: 'prueba', role: token };
    } },
  });
  const router = cargar('routes/medico/cie10/index.ts', {
    express: require('express'), '../../../middleware/auth': auth, '../../../types': tipos,
    '../../../controllers/shared/cie10/cie10Controller': controlador,
  }).default;
  const invocar = token => new Promise((resolve, reject) => {
    const req = { method: 'POST', url: '/descripciones', body: { codigos: ['R104'] },
      headers: token ? { authorization: 'Bearer ' + token } : {} };
    const res = { status(n) { this.code = n; return this; }, json() { resolve(this.code); } };
    router.handle(req, res, err => reject(err || Error('Ruta sin controlador')));
  });
  assert.equal(await invocar(), 401);
  assert.equal(await invocar('invalido'), 401);
  assert.equal(await invocar('paciente'), 403);
  assert.equal(consultas.length, 0);
  assert.equal(await invocar('medico'), 200);
  assert.equal(consultas.length, 1);
});
