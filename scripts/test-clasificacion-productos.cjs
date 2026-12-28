const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const config=require('../src/data/clasificacion_catalogo_complementaria.json');
const mod={exports:{}};
const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/services/ai/clasificacionProductos.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
new Function('require','module','exports',code)(()=>config,mod,mod.exports);
const {crearClasificadorProductos}=mod.exports;
const suplementoNames=['NEURESSENS','CORAESSENS','HEMOGEST','MYOESSENS','MULTIESSENS MINERALES','MULTIESSENS VITAMINAS','GLUTACEON','QUINTESSENS'];
const materiales=suplementoNames.filter(n=>n!=='NEURESSENS').map(nombre=>({nombre:nombre+'®',codigo:nombre.replaceAll(' ','_'),categoria:'SUPLEMENTO DIETARIO',registroSanitario:'SD2020-0000001'}));
materiales.push({codigo:'REMSOL',nombre:'REMSOL®',categoria:'MEDICAMENTOS'},{codigo:'ALIPOR_PO',nombre:'A-LipoR PO®',categoria:'MEDICAMENTOS',registroSanitario:'INVIMA 2021M-0020142'});
const classifier=crearClasificadorProductos(materiales);
const product=nombre=>({nombre,dosis:'Dato documentado',concentracion:'',unidadMedida:'',frecuencia:'Dato documentado',indicacion:'Conservar todas las precauciones, sin iniciar si falta el dato indispensable.',componentes:'Ficha',via:'Vía documentada'});
const base={medicamentos:[],suplementos:[],habitos:[],laboratorios:[]};

test('reclasifica los 11 nombres de la prueba: tres medicamentos y ocho suplementos, sin agregar productos',()=>{
 const names=[...suplementoNames,'A-LIPOR','BLUESSENS','REMSOL'];
 const result=classifier.resultado({...base,suplementos:names.map(product)});
 assert.deepEqual(result.medicamentos.map(x=>x.nombre),['A-LIPOR','BLUESSENS','REMSOL']);
 assert.equal(result.suplementos.length,8);assert.equal(result.pendientesClasificacion,undefined);
 for(const item of [...result.medicamentos,...result.suplementos]){
  const {clasificacionCatalogo,...clinical}=item;assert.deepEqual(clinical,product(item.nombre));assert.ok(clasificacionCatalogo.fuentes.length);
 }
});
test('no fuerza una cuota ni altera selección: solo suplementos deja medicamentos vacío',()=>{
 const result=classifier.resultado({...base,medicamentos:[product('NEURESSENS'),product('MYOESSENS')]});
 assert.equal(result.medicamentos.length,0);assert.equal(result.suplementos.length,2);
 assert.deepEqual(classifier.resultado(base),base);
 assert.match(classifier.instrucciones,/No existe una cuota mínima/);
});
test('identifica alias exactos y reemplaza la clasificación inventada por el modelo',()=>{
 for(const name of ['A-LipoR P.O.®','A_LIPOR_IV','ALIPOR PO','BLUESSENS®']){
  const result=classifier.clasificar({...product(name),clasificacionCatalogo:{tipo:'suplemento'}});
  assert.equal(result.category,'medicamentos');assert.equal(result.item.clasificacionCatalogo.tipo,'medicamento');
 }
 assert.equal(classifier.clasificar(product('A-LIPOR FALSO')).category,'pendientesClasificacion');
});
test('no clasifica por vía, ingredientes ni menciones de medicamentos en el texto',()=>{
 const item={...product('SIN TIPO'),via:'INTRAVENOSA',componentes:'Ácido alfa lipoico',indicacion:'Este medicamento es seguro según el texto generado'};
 const result=classifier.clasificar(item);assert.equal(result.category,'pendientesClasificacion');
 assert.equal(result.item.clasificacionCatalogo.tipo,'pendiente');
});
test('alimentos, cosméticos y fuentes contradictorias se separan para revisión',()=>{
 const c=crearClasificadorProductos([{nombre:'ALIMENTO',categoria:'ALIMENTO'},{nombre:'ACEITE',categoria:'COSMÉTICO / ACEITES ESENCIALES'},
  {nombre:'CONFLICTO',categoria:'MEDICAMENTOS',registroSanitario:'SD2020-111111'},
  {nombre:'NEURESSENS',categoria:'MEDICAMENTOS'}]);
 for(const name of ['ALIMENTO','ACEITE','CONFLICTO','NEURESSENS'])assert.equal(c.clasificar(product(name)).category,'pendientesClasificacion');
});
test('fitoterapéuticos y magistrales conservan su categoría de catálogo, sin ampliar el acceso hormonal',()=>{
 const c=crearClasificadorProductos([{codigo:'LAXESSENS',categoria:'FITOTERAPÉUTICOS',registroSanitario:'PFT2022-0001946-R1'},
  {codigo:'HORMONA',categoria:'MEDICAMENTOS MAGISTRAL'}]);
 assert.equal(c.clasificar(product('LAXESSENS')).category,'medicamentos');
 assert.doesNotMatch(c.instrucciones,/HORMONA/);
 assert.doesNotMatch(c.instrucciones,/procedencia [AB]\/[AB]|origen [AB]\b/i);
 assert.match(c.instrucciones,/respaldo documental/);
 assert.equal(c.resultado(base).medicamentos.length,0);
});
