'use strict'
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto')
const {execFile}=require('node:child_process')
const run=require('node:util').promisify(execFile)
const valid=id=>typeof id==='string'&&/^[0-9a-f]{64}$/.test(id)

// Keep desktop consent separate from RDP, keyboard sharing and clipboard pairing.
// The OS-protected record identifies both endpoints, never a name or IP address.
class ConsoleGrants {
  constructor(directory,storage,confirm){
    this.file=path.join(directory,'windows-console-v1.bin')
    this.storage=storage
    this.confirm=confirm
    this.grants=new Set()
    this.epoch=0
  }
  read(){
    try{
      if(!fs.existsSync(this.file))return
      const info=fs.lstatSync(this.file)
      if(!info.isFile()||info.size>65536||!this.storage.isEncryptionAvailable())throw Error()
      const r=JSON.parse(this.storage.decryptString(fs.readFileSync(this.file)))
      if(r.kind!=='notchshare.windows-console.v1'||r.host!==this.host||
        !Array.isArray(r.peers)||!r.peers.every(valid))throw Error()
      this.grants=new Set(r.peers)
    }catch{this.failed=true}
  }
  write(peers){
    const tmp=this.file+'.'+randomUUID()
    try{
      if(!peers.size)fs.rmSync(this.file,{force:true})
      else{
        if(!this.storage.isEncryptionAvailable())throw Error()
        const record={kind:'notchshare.windows-console.v1',host:this.host,peers:[...peers]}
        const data=this.storage.encryptString(JSON.stringify(record))
        fs.writeFileSync(tmp,data,{mode:0o600,flag:'wx'})
        fs.renameSync(tmp,this.file)
      }
      this.grants=peers
      this.failed=false
      this.epoch++
    }catch{
      this.failed=true
      this.grants.clear()
      this.epoch++
      try{fs.rmSync(this.file,{force:true})}catch{}
      throw Error('remote_settings_failed')
    }finally{fs.rmSync(tmp,{force:true})}
  }
  observe(status,enabled){
    if(!valid(status?.id)||!Array.isArray(status.peers))return false
    if(!this.host){this.host=status.id;this.read()}
    if(this.host!==status.id){this.failed=true;this.grants.clear();return false}
    const paired=new Set(status.peers.map(p=>p.id))
    const kept=new Set([...this.grants].filter(p=>enabled&&paired.has(p)))
    if(kept.size!==this.grants.size){
      try{this.write(kept)}catch{return false}
    }
    return !this.failed
  }
  remove(peer){
    this.epoch++
    if(peer!==undefined&&!this.grants.has(peer))return
    const kept=new Set(this.grants)
    if(peer===undefined)kept.clear()
    else kept.delete(peer)
    this.write(kept)
  }
  has(peer){return !this.failed&&valid(peer)&&this.grants.has(peer)}
  add(peer){
    if(!valid(this.host)||!valid(peer)||peer===this.host)throw Error('peer_missing')
    this.write(new Set([...this.grants,peer]))
  }
  view(){return {console_grants:[...this.grants],console_grant_error:!!this.failed}}
}

// Only the local Windows console can approve a new device. Non-interactive
// connection requests never reach this prompt or change the saved list.
async function confirmLocal({owner,dialog,lang,device}){
  const local=async()=>{
    if(!owner||owner.isDestroyed()||!owner.isVisible()||owner.isMinimized())return false
    const command='$s=(Get-Process -Id $PID).SessionId; $q=& quser.exe $s 2>$null; if(($q | Out-String) -notmatch "\\bconsole\\b"){exit 1}'
    try{await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,timeout:8000})}
    catch{return false}
    return true
  }
  if(!await local()||!owner.isFocused())throw Error('remote_local_required')
  const name=String(device.name).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,80)
  const zh=/^zh/i.test(lang)
  const decision=await dialog.showMessageBox(owner,{
    type:'question',title:'NotchShare',defaultId:0,cancelId:0,noLink:true,
    buttons:zh?['取消','允许这台电脑']:['Cancel','Allow this device'],
    message:zh?'允许「'+name+'」以后直接控制这台电脑？':'Allow '+name+' to control this PC without asking again?',
    detail:(zh?'设备标识末尾 ':'Device ID ending in ')+device.id.slice(-8)+'\n\n'+
      (zh?'这台设备可从其他网络查看主屏、控制键盘和鼠标，并访问当前账户的文件。授权持续到你撤销或取消配对。接电时会防止电脑自动睡眠，锁屏后停止共享。':
        'This device can view your screen, use your mouse and keyboard, and access your files over other networks until revoked or unpaired. This PC stays awake on AC power. Locking it stops sharing.')
  })
  if(decision.response!==1)return false
  if(!await local())throw Error('remote_local_required')
  return true
}
module.exports={ConsoleGrants,confirmLocal}
