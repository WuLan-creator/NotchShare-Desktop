'use strict';
// No native clipboard, filesystem-backed history, process launch, or network.
// A fresh in-memory window models one explicitly authorized two-peer bridge.
const test = require('node:test');
const assert = require('node:assert/strict');
const {setImmediate:turn} = require('node:timers/promises');
const {deflateSync,crc32} = require('node:zlib');
const {ClipboardSync} = require('../ui/app/clipboard-sync.cjs');

const TEXT = 'text/plain', PNG = 'image/png';
const group = ['left','right'];
const u32 = n => {const b=Buffer.alloc(4); b.writeUInt32BE(n); return b;};
function pixel(level) {
  const chunk = (name,bytes) => {
    const body=Buffer.concat([Buffer.from(name),bytes]);
    return Buffer.concat([u32(bytes.length),body,u32(crc32(body))]);
  };
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([u32(1),u32(1),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT',deflateSync(Buffer.from([0,50,100,150]),{level})),
    chunk('IEND',Buffer.alloc(0))]);
}
const png=pixel(0), normalized=pixel(9);

function fixture(t) {
  const f = {configs:[],acks:[],sent:[],written:[],records:[],pending:[],reads:0,
    formats:[TEXT],text:'Local fixture',image:png};
  let serial=0, upload;
  f.incoming=(peer,data,extra={})=>{
    const payload=Buffer.from(data);
    const item={id:'handle-'+(++serial),peer,origin:peer,eventId:'event-'+serial,
      size:payload.length,sourceTime:Date.now()-1000,mime:TEXT,apply:true,forwarded:false,...extra};
    f.pending.push({item,payload});
    return item;
  };
  f.core={desktopWake:true,async call(action,args={}) {
    const head=f.pending[0];
    switch(action) {
      case 'clip_config':
        f.configs.push(args);
        if (!args.enabled) f.pending.length=0;
        return f.configReply || {...args,history:!!args.peers};
      case 'clip_begin':
        assert.ok(!upload,'uploads must be serialized');
        assert.ok(Number.isSafeInteger(args.sourceTime));
        upload={...args,id:'upload-'+(++serial),parts:[],offset:0};
        return {id:upload.id};
      case 'clip_chunk':
        assert.equal(args.id,upload.id);
        assert.equal(args.offset,upload.offset);
        assert.ok(args.data.length>0 && args.data.length<=128*1024);
        upload.parts.push(Buffer.from(args.data));
        upload.offset+=args.data.length;
        return {offset:upload.offset};
      case 'clip_commit': {
        assert.equal(args.id,upload.id);
        assert.equal(upload.offset,upload.size);
        const entry={mime:upload.mime,data:Buffer.concat(upload.parts),chunks:upload.parts.length};
        if (f.onCommit) await f.onCommit();
        upload=null;
        f.sent.push(entry);
        return {delivered:true,accepted_newer:true,failedPeers:f.failedPeers||[]};
      }
      case 'clip_peek':
        return {item:head?{...head.item}:null,remaining:Math.max(f.pending.length-1,0)};
      case 'clip_read':
        assert.equal(args.id,head.item.id);
        if (f.onRead) await f.onRead(head.item);
        return {data:Array.from(head.payload.subarray(args.offset,args.offset+128*1024))};
      case 'clip_ack':
        assert.equal(args.id,head.item.id);
        f.acks.push(args);
        f.pending.shift();
        return {ok:true,forwardQueued:!!args.forward};
      default: throw Error('unknown_synthetic_ipc');
    }
  }};
  f.nativeImage={createFromBuffer(bytes){
    return {isEmpty:()=>!bytes.equals(png)&&!bytes.equals(normalized),toPNG:()=>Buffer.from(normalized)};
  }};
  f.clipboard={
    availableFormats:()=>f.formats,
    readBuffer:()=>Buffer.alloc(4),
    readText:()=>{f.reads++;return f.text;},
    readImage:()=>{f.reads++;return {toPNG:()=>f.image};},
    async writeText(value){
      if(f.onWrite)await f.onWrite();
      f.written.push(value);
      f.formats=[TEXT];
      f.text=value.replace(/\r?\n/g,'\r\n');
    },
    writeImage(image){
      f.formats=[PNG];
      f.image=image.toPNG();
      f.written.push(f.image);
    }
  };
  f.history={
    async add(row){f.records.push({...row,data:Buffer.from(row.data)});},
    async read(id){return f.records.find(row=>row.id===id);}
  };
  f.sync=new ClipboardSync({core:f.core,clipboard:f.clipboard,nativeImage:f.nativeImage,
    history:f.history,group:[...group],ownership:()=>false,
    watcher:(changed,failed)=>{
      f.watcher={changed,failed};
      return {ready:Promise.resolve(),stop(){delete f.watcher;}};
    }});
  t.after(()=>f.sync.close());
  f.start=peer=>f.sync.configure(true,peer||group[0]);
  return f;
}

test('the selected pair opts in to bridging, changing the primary outside it remains one-to-one',async t=>{
  const f=fixture(t);
  const state=await f.start('right');
  assert.deepEqual(f.configs.at(-1),{enabled:true,peer:'right',peers:group,legacyBridge:true});
  assert.equal(state.legacyBridge,true);
  await f.start('third');
  assert.deepEqual(f.configs.at(-1),{enabled:true,peer:'third'});
  f.incoming('third','New primary');
  await f.sync.receive();
  assert.deepEqual(f.written,['New primary']);
  assert.ok(!f.acks[0].forward);
});

test('a v102 or partially configured host cannot silently claim two recipients',async t=>{
  for (const reply of [{enabled:true},{history:true,peers:['left'],legacyBridge:true}]) {
    const f=fixture(t);
    f.configReply=reply;
    await assert.rejects(f.start(),/peer_version_old/);
    assert.equal(f.watcher,undefined);
    assert.equal(f.sync.state.enabled,false);
    assert.deepEqual(f.configs.at(-1),{enabled:false});
  }
});

test('manager, exclusion markers, files, password-like text, and foreign peers never enter the history or bridge',async t=>{
  const f=fixture(t);
  await f.start();
  await f.sync.capture('1Password');
  for (const format of ['org.nspasteboard.ConcealedType','x-kde-passwordManagerHint',
    'CanIncludeInClipboardHistory','CanUploadToCloudClipboard','CF_HDROP','text/uri-list']) {
    f.formats=[TEXT,format];
    await f.sync.capture('editor');
  }
  assert.equal(f.reads,0);
  f.formats=[TEXT];
  f.text='Fake!123x';
  await f.sync.capture('editor');
  f.incoming('left',f.text);
  f.incoming('third','outside the allowlist');
  await f.sync.receive();
  assert.deepEqual(f.acks.map(a=>!!a.forward),[false,false]);
  assert.equal(f.records.length+f.sent.length+f.written.length,0);
});

test('only the newest item applies and forwards once, CRLF-normalized writes do not echo',async t=>{
  const f=fixture(t);
  await f.start();
  const first=f.incoming('left','Earlier copy',{apply:false});
  const value='试用\nПример\t📎\n';
  const last=f.incoming('right',value);
  await f.sync.receive();
  assert.deepEqual(f.acks,[{id:first.id},{id:last.id,forward:true}]);
  assert.deepEqual(f.written,[value]);
  assert.deepEqual(f.records.map(r=>r.id),['left:'+first.eventId,'right:'+last.eventId]);
  assert.equal(f.records[1].at,last.sourceTime);
  assert.equal(f.text,value.replace(/\n/g,'\r\n'));
  await f.sync.capture('editor');
  assert.equal(f.sent.length,0);
  assert.equal(f.records.length,2);
  f.incoming('left','Already forwarded',{forwarded:true});
  await f.sync.receive();
  assert.equal(f.written.at(-1),'Already forwarded');
  assert.ok(!f.acks.at(-1).forward);
});

test('a fresh peek before writing prevents an in-flight stale event from replacing a newer one',async t=>{
  const f=fixture(t);
  await f.start();
  f.incoming('left','old');
  f.onRead=item=>{
    f.onRead=null;
    item.apply=false;
    f.incoming('right','new');
  };
  await f.sync.receive();
  assert.deepEqual(f.records.map(r=>r.source),group);
  assert.deepEqual(f.written,['new']);
  assert.deepEqual(f.acks.map(a=>!!a.forward),[false,true]);
});

test('restoring a remote PNG sends its original bytes once, including when the OS re-encodes it',async t=>{
  const f=fixture(t);
  await f.start();
  f.incoming('left',png,{mime:PNG});
  await f.sync.receive();
  assert.equal(f.acks[0].forward,true);
  assert.deepEqual(f.written,[normalized]);
  assert.notDeepEqual(normalized,png);
  await f.sync.capture('editor');
  assert.equal(f.sent.length,0);
  assert.equal(await f.sync.restore(f.records[0].id),true);
  await f.sync.tail;
  await f.sync.capture('editor');
  assert.deepEqual(f.sent,[{mime:PNG,data:png,chunks:1}]);
  assert.equal(f.records.length,1);
  assert.deepEqual(f.written,[normalized,normalized]);
});

test('history selection while paused is local only, locked or stale selection never writes',async t=>{
  const f=fixture(t);
  await f.start();
  f.records.push({id:'local-row',mime:TEXT,data:Buffer.from('restore fixture')});
  const started=Promise.withResolvers(), resume=Promise.withResolvers();
  const read=f.history.read;
  f.history.read=async id=>{started.resolve();await resume.promise;return read(id);};
  const pending=f.sync.restore('local-row');
  await started.promise;
  await f.sync.pause();
  resume.resolve();
  await assert.rejects(pending,/clipboard_missing/);
  f.sync.locked=true;
  await assert.rejects(f.sync.restore('local-row'),/clipboard_missing/);
  f.sync.locked=false;
  await assert.rejects(f.sync.restore('expired'),/clipboard_missing/);
  await f.sync.restore('local-row');
  await f.sync.tail;
  assert.deepEqual(f.written,['restore fixture']);
  assert.equal(f.sent.length,0);
});

test('multichunk local copies are serialized while independent receives continue and a partial delivery is visible',async t=>{
  const f=fixture(t);
  await f.start();
  const started=Promise.withResolvers(), resume=Promise.withResolvers();
  f.onCommit=async()=>{started.resolve();await resume.promise;};
  f.text='é'.repeat(70000);
  const first=f.sync.capture('editor');
  await started.promise;
  f.text='second copy';
  const second=f.sync.capture('editor');
  await turn();
  assert.equal(f.sync.queued,2);
  f.incoming('right','remote copy');
  await f.sync.receive();
  assert.deepEqual(f.written,['remote copy']);
  f.failedPeers=['left'];
  resume.resolve();
  await Promise.all([first,second]);
  assert.deepEqual(f.sent.map(e=>e.chunks),[2,1]);
  assert.equal(f.sent[0].data.toString(),'é'.repeat(70000));
  assert.equal(f.sent[1].data.toString(),'second copy');
  assert.equal(f.sync.queuedBytes,0);
  assert.equal(f.sync.state.error,'clipboard_partial');
  assert.deepEqual(f.records.map(row=>row.source),['local','local','right']);
});

test('history write failure does not prevent a local copy from reaching the peers',async t=>{
  const f=fixture(t);
  await f.start();
  f.history.add=async()=>{throw Error('synthetic_history_locked');};
  await f.sync.capture('editor');
  assert.equal(f.sync.historyError,true);
  assert.equal(f.sent.length,1);
  assert.equal(f.records.length,0);
});

test('a blocked transport cannot grow the local FIFO beyond its bound, and pause revokes pending sends',async t=>{
  const f=fixture(t);
  await f.start();
  const started=Promise.withResolvers(), resume=Promise.withResolvers();
  f.onCommit=async()=>{started.resolve();await resume.promise;};
  const pending=[f.sync.capture('editor')];
  await started.promise;
  for(let i=1;i<=20;i++) {
    f.text='queued fixture '+i;
    pending.push(f.sync.capture('editor'));
    await turn();
  }
  assert.equal(f.sync.queued,20);
  assert.equal(f.sync.state.error,'clipboard_busy');
  await f.sync.pause();
  resume.resolve();
  await Promise.all(pending);
  assert.equal(f.sent.length,1); // Only the already-started commit reached IPC.
  assert.equal(f.sync.state.sent,0);
  assert.equal(f.sync.queued,0);
  assert.equal(f.sync.queuedBytes,0);
  assert.equal(f.watcher,undefined);
});

test('capture selects local PNG over fallback text and a locked desktop does not read either format',async t=>{
  const f=fixture(t);
  await f.start();
  f.formats=[TEXT,'image/png'];
  f.sync.locked=true;
  await f.sync.capture('editor');
  assert.equal(f.reads,0);
  f.sync.locked=false;
  await f.sync.capture('editor');
  assert.deepEqual(f.sent,[{mime:PNG,data:png,chunks:1}]);
  assert.equal(f.records.length,1);
  assert.equal(f.records[0].mime,PNG);
  assert.equal(f.records[0].source,'local');
});

test('a corrupt PNG must not poison the queue or block following text',async t=>{
  const f=fixture(t);
  await f.start();
  f.incoming('left',png.subarray(0,8),{mime:PNG});
  f.incoming('right','usable');
  await f.sync.receive();
  assert.deepEqual(f.acks.map(a=>!!a.forward),[false,true]);
  assert.deepEqual(f.written,['usable']);
  assert.deepEqual(f.records.map(row=>row.source),['right']);
});

test('a concurrent history restore cannot consume a still-applicable incoming copy without writing it',async t=>{
  const f=fixture(t);
  await f.start();
  const started=Promise.withResolvers(), resume=Promise.withResolvers();
  f.onWrite=async()=>{started.resolve();await resume.promise;};
  f.records.push({id:'selection',mime:TEXT,data:Buffer.from('selected')});
  const restoring=f.sync.restore('selection');
  await started.promise;
  f.incoming('right','incoming');
  const receiving=f.sync.receive();
  await turn();
  resume.resolve();
  await Promise.all([restoring,receiving]);
  await f.sync.tail;
  await f.sync.receive();
  assert.deepEqual(f.written,['selected','incoming']);
  assert.equal(f.acks.length,1);
  assert.equal(f.acks[0].forward,true);
});
