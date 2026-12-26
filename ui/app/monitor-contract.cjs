'use strict';
const schema = require('./monitor-v1.schema.json');
const { publicUrl } = require('./public-site-probe.cjs');
const RESOURCE = 'notchshare://monitor/v1/snapshot';
const DEMO = 'http://127.0.0.1:47661/notchshare-demo/';
const isDemo = c => !!c && ((c.transport === 'mcp' && c.endpoint === DEMO+'mcp') ||
  (c.transport === 'json' && c.endpoint === DEMO+'status.json'));
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x) &&
  (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
const only = (x, keys) => obj(x) && Object.keys(x).every(k=>keys.includes(k));
const text = (x,max) => typeof x === 'string' && x.trim().length > 0 &&
  [...x].length<=max && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(x);

function parseSnapshot(doc,now=Date.now()) {
  const bad=()=>{throw Error('invalid_snapshot')};
  const p=schema.properties, it=p.items.items.properties;
  if (!only(doc,Object.keys(p)) || doc.schema !== p.schema.const || !text(doc.title,p.title.maxLength) ||
      typeof doc.observed_at !== 'string' || !new RegExp(p.observed_at.pattern).test(doc.observed_at) ||
      !Number.isInteger(doc.ttl_seconds) || doc.ttl_seconds<p.ttl_seconds.minimum || doc.ttl_seconds>p.ttl_seconds.maximum ||
      !Array.isArray(doc.items) || doc.items.length>p.items.maxItems) bad();
  const time=Date.parse(doc.observed_at);
  if (!Number.isFinite(time) || time>now+30000 || new Date(time).toISOString().slice(0,19)!==doc.observed_at.slice(0,19)) bad();
  const seen=new Set(), validId=new RegExp(it.id.pattern);
  const items=doc.items.map(row=>{
    if (!only(row,Object.keys(it)) || typeof row.id !== 'string' || !validId.test(row.id) || seen.has(row.id) ||
        !text(row.label,it.label.maxLength) || !it.state.enum.includes(row.state)) bad();
    seen.add(row.id);
    if (Object.hasOwn(row,'value') && !(Number.isFinite(row.value)||text(row.value,it.value.oneOf[0].maxLength))) bad();
    for (const k of ['unit','detail']) if (Object.hasOwn(row,k) && !text(row[k],it[k].maxLength)) bad();
    return {...row};
  });
  return {schema:doc.schema,title:doc.title,observed_at:doc.observed_at,ttl_seconds:doc.ttl_seconds,items};
}

function parseConnection(c) {
  const bad=()=>{throw Error('invalid_connection')};
  if (!only(c,['schema','title','endpoint','transport']) || c.schema!=='notchshare.connection.v1' ||
    !['mcp','json'].includes(c.transport) || (Object.hasOwn(c,'title')&&!text(c.title,80))) bad();
  if (!isDemo(c)) {
    if (typeof c.endpoint!=='string'||!c.endpoint.startsWith('https://')) bad();
    try { publicUrl(c.endpoint); } catch { bad(); }
  }
  return {...c,endpoint:new URL(c.endpoint).href};
}
module.exports={parseSnapshot,parseConnection,isDemo,RESOURCE};
