'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {readClipboardGrant}=require('../ui/app/island-studio/clipboard-grant.cjs')
const {isRelease,isStudio,isTrial}=require('../ui/app/island-studio/mode.cjs')
const {ClipboardSync}=require('../ui/app/clipboard-sync.cjs')
const {Sharing}=require('../ui/app/sharing.cjs')

const win='a'.repeat(64),mac='b'.repeat(64),uos='c'.repeat(64)
const pins={
  win32:{version:1,coreMode:'runtime',legacyBridge:true,original:'0'.repeat(64),sha256:'1'.repeat(64),peers:[mac,uos]},
  darwin:{version:1,mode:'adaptive',primary:win,peers:[win,uos]},
  linux:{version:1,mode:'adaptive',primary:win,peers:[mac,win]}
}
function profile(t,grant) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'notch-release-'))
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}))
  if(grant)fs.writeFileSync(path.join(dir,'clipboard-group.json'),JSON.stringify(grant))
  return dir
}

test('signed release activates the island without the v102 launcher or a borrowed core',()=>{
  assert.equal(isStudio({}),false)
  assert.equal(isTrial({NOTCH_RELEASE_VERSION:'102',NOTCH_STUDIO_ATTACHED:'1'}),true)
  for(const v of ['102','103x','-103','10e3','undefined'])assert.equal(isRelease({NOTCH_RELEASE_VERSION:v}),false)
  for(const v of ['103','104','1205']){
    const env={NOTCH_RELEASE_VERSION:v}
    assert.equal(isStudio(env),true)
    assert.equal(isTrial({...env,NOTCH_STUDIO_ATTACHED:'1'}),false)
  }
})

test('no implicit second peer on a clean upgrade, malformed grants or a different OS',t=>{
  const dir=profile(t)
  const file=path.join(dir,'clipboard-group.json')
  assert.deepEqual(readClipboardGrant(dir,'win32'),{})
  for(const bad of [{version:2},{mode:'revoked'},{legacyBridge:false},{sha256:null},
    {peers:[mac,mac]},{peers:[uos]},{peers:[mac,uos,win]},{peers:[uos,'untrusted']}]){
    fs.writeFileSync(file,JSON.stringify({...pins.win32,...bad}))
    assert.deepEqual(readClipboardGrant(dir,'win32'),{})
  }
  fs.writeFileSync(file,JSON.stringify(pins.win32))
  assert.deepEqual(readClipboardGrant(dir,'darwin'),{})
  fs.writeFileSync(file,JSON.stringify({...pins.darwin,primary:mac}))
  assert.deepEqual(readClipboardGrant(dir,'linux'),{})
  assert.deepEqual(readClipboardGrant(dir,'win32'),{})
  fs.writeFileSync(file,'{}')
  assert.deepEqual(readClipboardGrant(dir,'darwin'),{})
})

for(const platform of Object.keys(pins))test(platform+' preserves the approved peers and routes, then revokes on unpair', async t=>{
  const pin=pins[platform],dir=profile(t,pin)
  const grant=readClipboardGrant(dir,platform)
  assert.deepEqual(grant.group,pin.peers)
  assert.equal(grant.preferred,pin.primary)
  assert.equal(grant.activate,undefined)
  assert.equal(grant.restore,undefined)
  const configs=[]
  const core={desktopWake:true,async call(action,msg){
    assert.equal(action,'clip_config')
    configs.push(msg)
    return {...msg,history:true}
  }}
  const clip=new ClipboardSync({core,clipboard:{},group:grant.group,preferred:grant.preferred,revokeGroup:grant.revoke,
    watcher:()=>({ready:Promise.resolve(),stop(){}}),ownership:()=>false})
  t.after(()=>clip.close())
  const file=path.join(dir,'sharing-settings.json')
  const peer=pin.primary||mac
  fs.writeFileSync(file,JSON.stringify({peer,clipboard:true,keyboard:false}))
  const sharing=new Sharing({core,clip,file,platform,kvm:{state:{enabled:false}}})
  const paired=pin.peers.map(id=>({id,online:true}))
  await sharing.update({peers:paired})
  assert.equal(clip.state.group,true)
  if(platform==='win32'){
    assert.deepEqual(configs.at(-1),{enabled:true,peer,peers:[mac,uos],legacyBridge:true})
  }else{
    assert.deepEqual(configs.at(-1),{enabled:true,peer:win})
    await sharing.update({peers:paired.map(p=>({...p,online:p.id!==win}))})
    assert.deepEqual(configs.at(-1),{enabled:true,peer:platform==='darwin'?uos:mac})
    await sharing.update({peers:paired})
    assert.deepEqual(configs.at(-1),{enabled:true,peer:win})
  }
  await sharing.update({peers:[{id:peer,online:true}]})
  assert.equal(clip.state.group,false)
  assert.deepEqual(readClipboardGrant(dir,platform),{})
  await sharing.update({peers:paired})
  assert.deepEqual(clip.state.peers,[peer])
})

test('recovered profile lacking a pinned peer cannot start a group even once', async t=>{
  const dir=profile(t,pins.win32),grant=readClipboardGrant(dir,'win32')
  const file=path.join(dir,'sharing-settings.json')
  fs.writeFileSync(file,JSON.stringify({peer:mac,keyboard:false,clipboard:true}))
  const calls=[]
  const core={desktopWake:true,async call(_,args){calls.push(args);return args}}
  const clip=new ClipboardSync({core,clipboard:{},group:grant.group,revokeGroup:grant.revoke,ownership:()=>false,
    watcher:()=>({ready:Promise.resolve(),stop(){}})})
  t.after(()=>clip.close())
  const sharing=new Sharing({platform:'win32',file,core,clip,kvm:{state:{enabled:false}}})
  await sharing.update({peers:[{id:mac,online:true},{id:'d'.repeat(64),online:true}]})
  assert.ok(calls.every(args=>!args.peers&&!args.legacyBridge))
  assert.equal(clip.state.group,false)
  assert.deepEqual(clip.state.peers,[mac])
  assert.deepEqual(readClipboardGrant(dir,'win32'),{})
})
