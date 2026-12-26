'use strict'
const {test} = require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path'), fs=require('node:fs'), os=require('node:os'), crypto=require('node:crypto')
const {trialCore}=require('../ui/app/island-studio/trial-core.cjs')
const hash=value=>crypto.createHash('sha256').update(value).digest('hex')
function fixture(t){
  const tmp=fs.realpathSync(os.tmpdir())
  const root=fs.mkdtempSync(path.join(tmp,'ns-clip-runtime-'))
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(root)),tmp)
    assert.match(path.basename(root),/^ns-clip-runtime-[a-zA-Z0-9]{6}$/)
    fs.rmSync(root,{recursive:true,force:true})
  })
  const profile=path.join(root,'profile'), trial=path.join(root,'trial','notchd.exe')
  const official=path.join(root,'releases','102','target','release','notchd.exe')
  const runtime=path.join(root,'runtime','notchd.exe')
  const pins=path.join(profile,'clipboard-group.json')
  const pin={version:1,coreMode:'runtime',legacyBridge:true,peers:['a'.repeat(64),'b'.repeat(64)],sha256:hash('new'),original:hash('base')}
  for(const [file,value] of [[trial,'new'],[runtime,'base'],[official,'base'],[pins,JSON.stringify(pin)]]){
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,value)
  }
  return {runtime,official,trial,pins,pin,read:()=>trialCore({root,profile,trial})}
}
test('opted-in trial replaces only the runtime and restores exact original bytes even after interruption',t=>{
  const f=fixture(t)
  for(const crash of [false,true]){
    const lease=f.read()
    assert.equal(fs.readFileSync(f.runtime,'utf8'),'base')
    lease.activate()
    assert.equal(fs.readFileSync(f.runtime,'utf8'),'new')
    assert.equal(fs.readFileSync(f.official,'utf8'),'base')
    const current=crash?f.read():lease
    if(crash)current.activate()
    current.restore()
    assert.equal(fs.readFileSync(f.runtime,'utf8'),'base')
    assert.deepEqual(fs.readdirSync(path.dirname(f.runtime)),['notchd.exe'])
  }
})
test('do not overwrite changed binaries or silently resume a revoked grant',t=>{
  const f=fixture(t), lease=f.read()
  fs.writeFileSync(f.trial,'bad')
  assert.throws(()=>lease.activate(),/trial_changed/)
  assert.equal(fs.readFileSync(f.runtime,'utf8'),'base')
  fs.writeFileSync(f.trial,'new')
  lease.activate()
  fs.writeFileSync(f.runtime,'different')
  assert.throws(()=>lease.restore(),/runtime_changed/)
  assert.equal(fs.readFileSync(f.runtime,'utf8'),'different')
  fs.writeFileSync(f.runtime,'new')
  lease.revoke()
  lease.restore()
  assert.deepEqual(f.read(),{})
})
test('no trial activation from partial or duplicate device grants',t=>{
  const f=fixture(t)
  fs.writeFileSync(f.pins,JSON.stringify({...f.pin,peers:Array(2).fill(f.pin.peers[0])}))
  assert.throws(f.read,/release_mismatch/)
  fs.unlinkSync(f.pins)
  assert.deepEqual(f.read(),{})
})
