// Simula las reservas y actualizaciones condicionales de los trabajos en una sola entrevista.
const clone = x => structuredClone(x);
const value = (o, key) => key.split('.').reduce((r, k) => r?.[k], o);
function matches(o, q) {
  return Object.entries(q).every(([k,v]) => {
    if(k === '$or') return v.some(sub=>matches(o,sub));
    const a=value(o,k);
    if(v && typeof v==='object' && !(v instanceof Date)) return Object.entries(v).every(([op,b])=>
      op==='$exists' ? (a!==undefined)===b : op==='$ne' ? a!==b : op==='$lt' ? a<b : op==='$lte' ? a<=b : op==='$gte' ? a>=b : false);
    return a===v;
  });
}
function set(o,key,v,remove=false) {const ks=key.split('.'),last=ks.pop();for(const k of ks)o=o[k]??={};if(remove)delete o[last];else o[last]=clone(v);}
function memory(initial) {
  let doc=clone(initial); const writes=[];
  const update=(q,u)=>{if(!matches(doc,q))return null;writes.push(clone(u));for(const[k,v]of Object.entries(u.$set||{}))set(doc,k,v);
    for(const[k,v]of Object.entries(u.$inc||{}))set(doc,k,(value(doc,k)||0)+v);for(const k of Object.keys(u.$unset||{}))set(doc,k,null,true);return clone(doc);};
  const query=fn=>({select(){return this;},lean:async()=>fn()});
  return {get doc(){return doc;},writes, model:{findOne:q=>query(()=>matches(doc,q)?clone(doc):null),findById:()=>query(()=>clone(doc)),
    findOneAndUpdate:(q,u)=>query(()=>update(q,u)),updateOne:async(q,u)=>({matchedCount:update(q,u)?1:0}),updateMany:async(q,u)=>update(q,u)}};
}
module.exports = { set, memory };
