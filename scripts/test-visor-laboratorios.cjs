// Prueba local de firma sin llamadas a S3.
require('ts-node/register/transpile-only');
const {test}=require('node:test');
const assert=require('node:assert/strict');
process.env.AWS_S3_DOCUMENTS_BUCKET='pruebas-visor-local';
process.env.AWS_ACCESS_KEY_ID='local';
process.env.AWS_SECRET_ACCESS_KEY='local';
process.env.AWS_REGION='us-east-1';
const {firmarAdjuntosFase2}=require('../src/utils/s3Documents');

test('el navegador puede abrir adjuntos privados sin cabeceras especiales',async()=>{
  const docs=['\u00e2\u0080\u00af','\u00e2\u20ac\u00af','\u202f',' '].map((espacio,i)=>({
    nombre:'Captura 7.29.24'+espacio+'a.m..png',archivoFase2Key:'privado/imagen '+i+'.png'
  }));
  await firmarAdjuntosFase2(docs);
  for(const [i,d] of docs.entries()){
    const url=new URL(d.urlArchivo);
    assert.equal(url.protocol,'https:');
    assert.equal(decodeURIComponent(url.pathname),'/privado/imagen '+i+'.png');
    assert.equal(url.searchParams.get('X-Amz-SignedHeaders'),'host');
    assert.equal(url.searchParams.get('X-Amz-Expires'),'900');
    assert.ok(url.searchParams.get('X-Amz-Signature'));
    assert.equal('archivoFase2Key' in d,false);
    assert.equal(d.nombre,'Captura 7.29.24 a.m..png');
  }
});
test('conserva las URL anteriores y los nombres ya correctos',async()=>{
  const doc={nombre:'Análisis clínico.pdf',urlArchivo:'https://example.org/a.pdf'};
  const antes={...doc};
  await firmarAdjuntosFase2([doc]);
  assert.deepEqual(doc,antes);
});
