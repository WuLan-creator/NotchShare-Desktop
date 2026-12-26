'use strict';
// Translate an existing JSON API response on the website side. Only JSON
// Pointer lookups and literal state mappings. No evaluation or network access.
const fs=require('node:fs');
const {parseSnapshot}=require('../../ui/app/monitor-contract.cjs');
function lookup(doc,ptr) {
  if(typeof ptr!=='string'||ptr.length>512||!ptr.startsWith('/')||/~(?![01])/.test(ptr))throw Error('invalid_pointer');
  return ptr.slice(1).split('/').reduce((v,k)=>{
    k=k.replace(/~1/g,'/').replace(/~0/g,'~');
    return v!==null&&typeof v==='object'&&Object.hasOwn(v,k)?v[k]:undefined;
  },doc);
}
function map(config,doc){
  if(!config||!Array.isArray(config.items)||config.items.length>64)throw Error('invalid_mapping');
  return parseSnapshot({schema:'notchshare.monitor.v1',title:config.title,ttl_seconds:config.ttl_seconds,
    observed_at:lookup(doc,config.observed_at),items:config.items.map(rule=>{
      const value=lookup(doc,rule.value), key=lookup(doc,rule.state);
      const validValue=typeof value==='string'||Number.isFinite(value);
      const state=validValue&&['string','number','boolean'].includes(typeof key)&&rule.states&&Object.hasOwn(rule.states,String(key))
        ?rule.states[key]:'unknown';
      const row={id:rule.id,label:rule.label,state};
      if(validValue){row.value=value;if(rule.unit)row.unit=rule.unit}
      if(rule.detail){const m=lookup(doc,rule.detail);if(typeof m==='string' && m)row.detail=m}
      return row;
    })});
}
if(require.main===module){
  const args=process.argv.slice(2);
  if(args.length!==2){console.error('Usage: node map-json.cjs mapping.json upstream.json');process.exitCode=2}
  else try {
    const read=p=>{if(fs.statSync(p).size>1024*1024)throw Error();return JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''))};
    console.log(JSON.stringify(map(read(args[0]),read(args[1]))));
  }catch{console.error('Cannot map this input. Check the JSON pointers, sample timestamp, types and limits.');process.exitCode=1}
}
module.exports={map};
