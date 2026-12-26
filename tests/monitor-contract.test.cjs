'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {parseConnection,parseSnapshot,isDemo}=require('../ui/app/monitor-contract.cjs');
const {demoSnapshot}=require('../examples/monitor-provider/server.cjs');
const {map}=require('../examples/monitor-provider/map-json.cjs');
test('an existing API can be mapped without executing expressions or claiming missing data is healthy',()=>{
 const config=require('../examples/monitor-provider/mapping.example.json'),sample=require('../examples/monitor-provider/upstream.example.json');
 const result=map(config,{...sample,collector:{}});
 assert.equal(result.observed_at,sample.last_actual_observation);assert.equal(result.items[0].state,'unknown');assert.equal(result.items[0].value,undefined);
 assert.equal(result.items[1].state,'warning');assert.equal(result.items[1].value,2);
});
const make=(endpoint,transport='mcp')=>({schema:'notchshare.connection.v1',transport,endpoint});
test('labels and variable metrics pass without assuming a domain-specific field',()=>{
 const s=demoSnapshot();s.items=[{id:'orders',label:'今日订单',value:0,unit:'单',state:'ok'},{id:'queue',label:'待处理',value:'暂停',state:'warning',detail:'等待上游'}];
 assert.deepEqual(parseSnapshot(s),s);assert.deepEqual(parseSnapshot({...s,items:[]}).items,[]);
});
test('rejects bad clocks, duplicate ids, excessive counts, unknown schema/actions, nonfinite and bidirectional control characters',()=>{
 const s=demoSnapshot(),row=s.items[0];
 for(const bad of [{items:[row,row]},{items:Array(65).fill(row)},{observed_at:'2025-02-29T00:00:00Z'},{observed_at:'2099-01-01T00:00:00Z'},{ttl_seconds:0},{schema:'notchshare.monitor.v2'},{action:'run'},{items:[{...row,label:'abc\u202e'}]},{items:[{...row,value:Infinity}]},{items:[{...row,id:'bad id'}]}]){
  assert.throws(()=>parseSnapshot({...s,...bad}),/invalid_snapshot/);
 }
 assert.equal(parseSnapshot({...s,observed_at:'2000-01-01T00:00:00Z'}).observed_at,'2000-01-01T00:00:00Z');
});
test('manual connections are inert data; exact loopback demo is the sole cleartext exception',()=>{
 const local=make('http://127.0.0.1:47661/notchshare-demo/mcp');
 assert(isDemo(parseConnection(local)));assert.equal(parseConnection(make('https://example.org/monitor/mcp')).endpoint,'https://example.org/monitor/mcp');
 for(const c of [{...local,transport:'json'},{...local,token:'not permitted'},{...local,command:'exe'},make('http://example.org/mcp'),make('https://user@example.org/mcp'),make('https://127.0.0.1/private'),make('https://example.org/?key=secret')])
  assert.throws(()=>parseConnection(c),/invalid_connection/);
});
