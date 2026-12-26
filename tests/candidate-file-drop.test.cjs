'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),Module=require('node:module');
const built=require('esbuild').buildSync({entryPoints:[path.resolve(__dirname,'../ui/island/island-file-drop.ts')],bundle:true,write:false,platform:'node',format:'cjs',logLevel:'silent'});
const compiled=new Module(path.join(__dirname,'in-memory-file-drop.cjs'),module);compiled.filename=compiled.id;compiled.paths=module.paths;compiled._compile(built.outputFiles[0].text,compiled.filename);
const {IslandFileDrop}=compiled.exports;
const file={name:'本轮拖放测试.txt'},selection={id:'selection-1',files:[{name:file.name,size:17}]};
const ok=result=>({ok:true,result}),fail=error=>({ok:false,result:null,error});
function fixture(peers=[{id:'paired-1',online:true}]){
 const calls=[],sdk={drop:async files=>{calls.push(['stage',files]);return ok(selection)},action:async action=>{calls.push([action]);return ok({peers})},page:async page=>{calls.push(['page',page]);return ok(true)},send:async(peer,id)=>{calls.push(['send',peer,id]);return ok({id:'transfer-1'})}};
 return {model:new IslandFileDrop(),sdk,calls};
}
function drag(type,{types=['Files'],files=[],relatedTarget=null}={}){
 const e=new Event(type,{cancelable:true});Object.defineProperties(e,{dataTransfer:{value:{types,files,dropEffect:'none'}},relatedTarget:{value:relatedTarget}});return e;
}
const drain=()=>new Promise(resolve=>setImmediate(resolve));

test('Files types opens the sender while protected dragover exposes no files',()=>{
 const {model,sdk,calls}=fixture(),win=new EventTarget(),holds=[];let opened=0;
 const off=model.attach(win,sdk,()=>opened++,v=>holds.push(v));
 const enter=drag('dragenter');win.dispatchEvent(enter);win.dispatchEvent(drag('dragover'));
 assert(enter.defaultPrevented);assert.equal(enter.dataTransfer.dropEffect,'copy');assert.equal(opened,1);assert(model.getSnapshot().dragging);assert.equal(calls.length,0);assert.equal(holds.at(-1),true);
 off();assert.equal(holds.at(-1),false);
});
test('text and original card reordering keep their native handlers',()=>{
 const {model,sdk}=fixture(),win=new EventTarget();const off=model.attach(win,sdk,()=>assert.fail('internal drag must not navigate'),()=>{});
 for(const type of ['dragenter','dragover','drop']){const e=drag(type,{types:['text/plain']});win.dispatchEvent(e);assert(!e.defaultPrevented)}off();
});
test('cold page mount retains the real staged selection with no paired device',async()=>{
 const {model,sdk,calls}=fixture([]);await model.receive(sdk,[file]);
 let notifications=0;const off=model.subscribe(()=>notifications++);
 assert.equal(model.getSnapshot().selection,selection);assert.equal(model.getSnapshot().busy,false);assert(!calls.some(c=>c[0]==='send'));
 model.selectPeer('later');off();assert.equal(notifications,0);assert.equal(model.getSnapshot().selection,selection);
});
test('one paired device auto-sends native File objects exactly once without a UI subscriber',async()=>{
 const {model,sdk,calls}=fixture();await model.receive(sdk,[file]);
 assert.equal(calls[0][1][0],file);assert.deepEqual(calls.filter(c=>c[0]==='send'),[['send','paired-1','selection-1']]);
 assert.equal(model.getSnapshot().selection,null);assert.equal(model.getSnapshot().offered,true);assert.equal(model.getSnapshot().busy,false);
});
test('multiple devices require explicit selection, and honour a valid selected device',async()=>{
 const {model,sdk,calls}=fixture([{id:'one'},{id:'two'}]);await model.receive(sdk,[file]);assert(!calls.some(c=>c[0]==='send'));
 model.selectPeer('two');await model.receive(sdk,[file]);assert.deepEqual(calls.filter(c=>c[0]==='send'),[['send','two','selection-1']]);
});
test('a removed preferred device never redirects a batch to an arbitrary remaining device',async()=>{
 const {model,sdk,calls}=fixture([{id:'one'},{id:'two'}]);model.selectPeer('removed');await model.receive(sdk,[file]);
 assert(!calls.some(c=>c[0]==='send'));assert.equal(model.getSnapshot().selection,selection);
});
test('failed offer retains the batch for manual retry without staging a second time',async()=>{
 const {model,sdk,calls}=fixture();sdk.send=async()=>fail('connection_or_io_failed');await model.receive(sdk,[file]);
 assert.equal(model.getSnapshot().selection,selection);assert.equal(model.getSnapshot().error,'connection_or_io_failed');
 sdk.send=async(peer,id)=>{calls.push(['retry',peer,id]);return ok({id:'retry'})};await model.send(sdk,'paired-1');
 assert.equal(calls.filter(c=>c[0]==='stage').length,1);assert.equal(model.getSnapshot().selection,null);assert.equal(model.getSnapshot().error,'');assert(model.getSnapshot().offered);
});
test('path resolution and status failures are visible and always release the busy state',async()=>{
 const {model,sdk}=fixture();sdk.drop=async()=>fail('files_only');await model.receive(sdk,[file]);assert.equal(model.getSnapshot().error,'files_only');assert(!model.getSnapshot().busy);
 sdk.drop=async()=>ok(selection);sdk.action=async()=>fail('core_unavailable');await model.receive(sdk,[file]);assert.equal(model.getSnapshot().error,'core_unavailable');assert.equal(model.getSnapshot().selection,selection);assert(!model.getSnapshot().busy);
});
test('native exceptions cannot expose raw file paths as UI error messages',async()=>{
 const {model,sdk}=fixture();sdk.drop=async()=>{throw Error('private/path/file.txt')};await model.receive(sdk,[file]);assert.equal(model.getSnapshot().error,'operation_failed');assert(!model.getSnapshot().busy);
});
test('overlapping drops cannot replace the in-flight batch or duplicate its offer',async()=>{
 const {model,sdk,calls}=fixture();let resolve;sdk.drop=()=>new Promise(r=>resolve=r);
 const pending=model.receive(sdk,[file]);await model.receive(sdk,[{name:'second'}]);assert.equal(model.getSnapshot().error,'file_drop_busy');
 resolve(ok(selection));await pending;assert.equal(calls.filter(c=>c[0]==='send').length,1);
});
test('empty and excessive batches preserve an existing selection and do not access native paths',async()=>{
 const {model,sdk,calls}=fixture();model.select(selection);await model.receive(sdk,[]);assert.equal(model.getSnapshot().error,'empty_selection');
 await model.receive(sdk,Array(65).fill(file));assert.equal(model.getSnapshot().error,'too_many_files');assert.equal(model.getSnapshot().selection,selection);assert.equal(calls.length,0);
});
test('captured drop sends once, remains available to a later subscriber and releases the drag hold',async()=>{
 const {model,sdk,calls}=fixture(),win=new EventTarget(),holds=[];const off=model.attach(win,sdk,()=>{},v=>holds.push(v));
 win.dispatchEvent(drag('dragenter'));const drop=drag('drop',{files:[file]});win.dispatchEvent(drop);assert(drop.defaultPrevented);await drain();
 assert.equal(calls.filter(c=>c[0]==='send').length,1);assert(model.getSnapshot().offered);assert.equal(holds.at(-1),false);off();
});
test('Escape and detached listeners release only the drag hold',()=>{
 const {model,sdk}=fixture(),win=new EventTarget(),holds=[];const off=model.attach(win,sdk,()=>{},v=>holds.push(v));win.dispatchEvent(drag('dragenter'));
 const escape=new Event('keydown');Object.defineProperty(escape,'key',{value:'Escape'});win.dispatchEvent(escape);assert(!model.getSnapshot().dragging);assert.equal(holds.at(-1),false);
 off();win.dispatchEvent(drag('dragenter'));assert(!model.getSnapshot().dragging);
});
test('lost OS drag-end events time out rather than keeping the island permanently expanded',async()=>{
 const {model,sdk}=fixture(),win=new EventTarget(),holds=[];const off=model.attach(win,sdk,()=>{},v=>holds.push(v));win.dispatchEvent(drag('dragenter'));
 await new Promise(resolve=>setTimeout(resolve,1550));assert(!model.getSnapshot().dragging);assert.equal(holds.at(-1),false);off();
});
test('leaving the window releases a drag, but a new dragover cancels a nested leave',async()=>{
 const {model,sdk}=fixture(),win=new EventTarget();const off=model.attach(win,sdk,()=>{},()=>{});win.dispatchEvent(drag('dragenter'));win.dispatchEvent(drag('dragleave'));
 win.dispatchEvent(drag('dragover'));await new Promise(resolve=>setTimeout(resolve,130));assert(model.getSnapshot().dragging);
 win.dispatchEvent(drag('dragleave'));await new Promise(resolve=>setTimeout(resolve,130));assert(!model.getSnapshot().dragging);off();
});
test('manual file picker selection follows the same offer and retry rules',async()=>{
 const {model,sdk,calls}=fixture();model.select(selection);await model.send(sdk,'paired-1');assert(!calls.some(c=>c[0]==='stage'));assert(model.getSnapshot().offered);
});
