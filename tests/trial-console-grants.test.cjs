'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const os=require('node:os'),fs=require('node:fs'),path=require('node:path')
const {ConsoleGrants}=require('../ui/app/island-studio/console-grants.cjs')
const {ConsoleHost}=require('../ui/app/console-host.cjs')
const {Remote}=require('../ui/app/remote.cjs')
const win='1'.repeat(64),mac='2'.repeat(64),uos='3'.repeat(64)
for(const platform of ['linux','darwin'])test(platform+' trial selects Windows RDP or the shared screen without switching protocols',async()=>{
  const calls=[]
  const core={call:async(name,args)=>{
    calls.push([name,args])
    return {incoming:[],controller:null,grants:[]}
  }}
  const remote=new Remote({platform,trial:true,core,directory:'.',engine:{available:()=>true},
    viewer:{available:()=>true},credentials:{available:()=>true},suspend:async()=>{}})
  await remote.update()
  assert.equal(remote.state.windows_modes,'rdp')
  for(const mode of ['rdp','desktop']){
    await remote.action('remote_connect',{peer:win,mode})
    assert.deepEqual(calls.at(-1),['remote_connect',{peer:win,engines:[mode+'-v1']}])
  }
  await assert.rejects(remote.action('remote_connect',{peer:win,mode:'other'}),/remote_not_allowed/)
  await remote.action('remote_connect',{peer:win})
  assert.deepEqual(calls.at(-1)[1].engines,['rdp-v1','desktop-v1'])
})
test('Mac with no bundled RDP client keeps screen control only, including the installed version',async()=>{
  for(const trial of [true,false]){
    const remote=new Remote({platform:'darwin',trial,core:{},directory:'.',engine:{available:()=>!trial},
      viewer:{available:()=>true},credentials:{available:()=>true}})
    assert.equal(remote.windowsMode,undefined)
    assert.deepEqual(remote.engines(),['desktop-v1'])
    await assert.rejects(remote.action('remote_connect',{peer:win,mode:'rdp'}),/remote_not_allowed/)
  }
})
async function trial(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ns-console-grants-'))
  const vault=new Map()
  const storage={isEncryptionAvailable:()=>true,encryptString(s){
    const id='test-'+vault.size;vault.set(id,s);return Buffer.from(id)
  },decryptString(b){return vault.get(b.toString())}}
  const events=[]
  const status={id:win,peers:[mac,uos].map(id=>({id,name:'Same name'}))}
  const r={incoming:[],controller:null,grants:[uos]}
  const calls={confirm:async()=>true,query:async()=>{},capture:async()=>{}}
  const core={
    async call(name,fields){
      if(name==='remote_status')return structuredClone(r)
      if(name==='status')return structuredClone(status)
      if(name==='remote_end_desktop')r.incoming=r.incoming.filter(a=>a.id!==fields.id)
    },
    async attachDesktop(id,peer){
      const request=r.incoming.find(a=>a.id===id)
      assert.equal(request.peer,peer)
      request.state='approved'
      events.push('attach')
      return {destroy(){events.push('disconnect')}}
    }
  }
  const host=new ConsoleHost({core,directory:dir,platform:'win32',
    input(event){calls.local=event;return {ready:Promise.resolve(),send(){},query:()=>calls.query(),stop:async()=>{}}},
    media(){events.push('banner');return {start:calls.capture,stop(){events.push('closed')}}},
    transport(){events.push('stream');return {stop(){events.push('stop')}}}
  })
  function load(){return new ConsoleGrants(dir,storage,async d=>{events.push('confirm');return calls.confirm(d)})}
  const access=load()
  const remote=new Remote({core,directory:dir,storage,consoleHost:host,consoleGrants:access,platform:'win32',
    attention(){events.push('prompt')},hold(){},suspend:async()=>{},credentials:{available:()=>false},
    engine:{available:()=>false,stop:async()=>{}},viewer:{available:()=>true,stop:async()=>{}},desktopHost:{close:async()=>{}}
  })
  t.after(async()=>{
    await remote.close()
    assert.equal(path.dirname(dir),os.tmpdir())
    assert.ok(path.basename(dir).startsWith('ns-console-grants-'))
    fs.rmSync(dir,{recursive:true,force:true})
  })
  await host.set(true)
  const poll=()=>remote.update(status)
  await poll()
  let next=0
  async function request(peer,extra={}){
    r.incoming=[{peer,interactive:true,id:(++next).toString(16).padStart(32,'0'),state:'waiting',engine:'desktop-v1',...extra}]
    await poll()
  }
  const grant=async(peer,enabled=true)=>{
    const ok=await remote.action('remote_console_grant',{peer,enabled})
    await poll()
    return ok
  }
  return {remote,host,access,events,status,r,calls,poll,grant,request,load}
}
test('local opt-in is explicit, scoped to each paired device and loaded only for this host',async t=>{
  const {calls,grant,load,access,status,remote}=await trial(t)
  calls.confirm=async()=>false
  assert.equal(await grant(mac),false)
  assert.equal(access.has(mac),false)
  await assert.rejects(grant('4'.repeat(64)),/peer_missing/)
  await remote.update(status)
  calls.confirm=async()=>true
  await grant(mac);await grant(uos)
  const copy=load()
  assert.ok(copy.observe(status,true))
  assert.deepEqual(copy.view().console_grants,[mac,uos])
  assert.ok(!fs.readFileSync(copy.file,'utf8').includes(mac))
  assert.equal(load().observe({...status,id:'5'.repeat(64)},true),false)
  fs.writeFileSync(copy.file,'invalid')
  assert.equal(load().observe(status,true),false)
})
test('authorized desktop gets a visible session, no prompt, no repeat, and immediate revocation',async t=>{
  const {grant,request,events,host,poll,remote}=await trial(t)
  await grant(mac);await grant(uos)
  await request(mac)
  await poll()
  assert.deepEqual(events,['confirm','confirm','banner','attach','stream'])
  await grant(mac,false)
  assert.ok(!host.active)
  assert.ok(events.includes('disconnect'))
  assert.deepEqual(remote.state.console_grants,[uos])
  await request(mac)
  assert.equal(events.at(-1),'prompt')
  await request(uos)
  assert.equal(events.at(-1),'stream')
})
test('unapproved and RDP requests never use native consent, and no prompt repeats',async t=>{
  const {request,grant,poll,events}=await trial(t)
  await grant(mac)
  await request(uos);await poll()
  await request(mac,{engine:'rdp-v1',interactive:false})
  assert.deepEqual(events,['confirm','prompt','prompt'])
})
test('lock, local takeover and main switch end the stream, disabling clears all approvals',async t=>{
  const {grant,remote,request,calls,host,poll,access,load,status}=await trial(t)
  await grant(mac);await grant(uos)
  await request(mac);calls.local({event:'local'})
  assert.ok(!host.active)
  await poll();await request(uos)
  assert.ok(host.active)
  await remote.lock(true)
  assert.ok(!host.active)
  await request(mac)
  assert.ok(!host.active)
  await remote.lock(false)
  await remote.action('remote_desktop_setup',{enabled:false})
  assert.ok(!access.has(mac)&&!access.has(uos))
  const copy=load()
  copy.observe(status,true)
  assert.deepEqual(copy.view().console_grants,[])
})
test('unpair removes consent and a later same-name re-pair cannot recover it',async t=>{
  const {grant,request,poll,events,status,host}=await trial(t)
  await grant(mac);await request(mac)
  const device=status.peers.shift()
  await poll()
  assert.ok(!host.active)
  status.peers.push(device)
  await request(mac)
  assert.equal(events.at(-1),'prompt')
})
test('swapped peer before capture or at attachment is rejected',async t=>{
  const {request,grant,events,calls,r}=await trial(t)
  await grant(mac)
  calls.query=async()=>{r.incoming[0].peer=uos}
  await request(mac)
  assert.ok(!events.includes('banner'))
  calls.query=async()=>{}
  calls.capture=async()=>{r.incoming[0].peer=uos}
  await request(mac)
  assert.ok(events.includes('banner'))
  assert.ok(!events.includes('attach'))
})
test('lock during enrollment or revocation during capture cannot race approval',async t=>{
  const {request,remote,grant,events,calls,poll}=await trial(t)
  calls.confirm=async()=>{await remote.lock(true);await remote.lock(false);return true}
  await assert.rejects(grant(mac),/remote_busy/)
  await poll()
  calls.confirm=async()=>true
  await grant(mac)
  calls.capture=async()=>{await remote.revokeConsole(mac)}
  await request(mac)
  assert.ok(!events.includes('attach'))
})
