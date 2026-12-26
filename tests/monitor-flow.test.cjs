'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {MonitorDemo}=require('../ui/app/monitor-demo.cjs');
const {MonitorSources}=require('../ui/app/monitor-sources.cjs');
// The demo's fixed port is intentionally part of the public manual contract.
test('live localhost provider: MCP and JSON preview, selective persistence and removal without network or credentials',async t=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'notch-monitor-live-'));
 const demo=new MonitorDemo();let source=new MonitorSources({directory:folder,isOnline:()=>false});
 t.after(()=>{source.close();demo.close();fs.rmSync(folder,{recursive:true,force:true})});
 const connection=await demo.start();
 for(const c of [connection,{...connection,transport:'json',endpoint:connection.endpoint.replace(/mcp$/,'status.json')}]){
  const s=await source.preview(c);assert.equal(s.items.length,3);
  assert.equal(typeof s.items.find(x=>x.id==='memory').value,'number');
  assert.equal(source.view().sources.length,c.transport==='mcp'?0:1);
  await source.add(c,'',['memory']);
 }
 const before=source.view().sources;assert.equal(before.length,2);assert.deepEqual(before[0].selected,['memory']);
 source.close();source=new MonitorSources({directory:folder,isOnline:()=>false});
 for(const s of before){await source.refresh(s.id);assert.deepEqual(source.view().sources.find(x=>x.id===s.id).selected,['memory']);await source.remove(s.id)}
 assert.equal(source.view().sources.length,0);
});
