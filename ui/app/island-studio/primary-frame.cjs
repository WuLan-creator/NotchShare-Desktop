'use strict'
const {spawn}=require('node:child_process')
const path=require('node:path'),fs=require('node:fs')
const {isRelease,isStudio}=require('./mode.cjs')
const file=isRelease()?path.join(__dirname,'NotchShare.Screen.exe'):
  path.resolve(__dirname,'../../../.local/windows-console/NotchShare.Screen.exe')

function available(){
  return process.platform==='win32'&&isStudio()&&
    fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()===true
}

// One private pipe pair per approved, visible session. No frame queue and no
// background sampling. Only the banner for this session can initiate a read.
class PrimaryFrame {
  constructor(win,{width,height}){
    if(!available()||!win.isVisible()||!Number.isInteger(width)||!Number.isInteger(height)||
       width<2||height<2||width>1440||height>900)throw Error('remote_host_unavailable')
    const handle=win.getNativeWindowHandle()
    const hwnd=handle.length===8?handle.readBigUInt64LE():handle.readUInt32LE()
    this.raw=width*height*4
    const proc=this.child=spawn(file,[String(width),String(height),String(hwnd)],{
      // The approved helper requires this launch marker. Keep it child-local.
      env:{...process.env,NOTCH_STUDIO_ATTACHED:'1'},windowsHide:true,stdio:['pipe','pipe','ignore']
    })
    const stop=()=>this.close()
    proc.once('error',stop)
    proc.once('exit',stop)
    proc.stdin.on('error',stop)
    proc.stdout.on('error',stop)
    proc.stdout.on('data',bytes=>this.receive(bytes))
  }
  frame(jpeg){
    if(this.closed||this.pending)throw Error('remote_engine_failed')
    return new Promise((resolve,reject)=>{
      this.pending={resolve,reject,jpeg,header:Buffer.alloc(4),n:0}
      this.child.stdin.write(jpeg?'J':'R')
    })
  }
  receive(chunk){
    const p=this.pending
    if(!p)return this.close()
    if(!p.data){
      const n=chunk.copy(p.header,p.n,0,4-p.n)
      p.n+=n
      if(p.n!==4)return
      const length=p.header.readUInt32LE()
      if(p.jpeg?(length<4||length>0x3fffff):length!==this.raw)return this.close()
      p.data=Buffer.alloc(length);p.n=0
      chunk=chunk.subarray(n)
    }
    if(chunk.length>p.data.length-p.n)return this.close()
    p.n+=chunk.copy(p.data,p.n)
    if(p.n===p.data.length){
      this.pending=null
      if(!p.jpeg)for(let i=0;i<p.data.length;i+=4){
        const b=p.data[i];p.data[i]=p.data[i+2];p.data[i+2]=b;p.data[i+3]=255
      }
      p.resolve(p.data)
    }
  }
  close(){
    if(this.closed)return
    this.closed=true
    this.pending?.reject(Error('remote_engine_failed'));this.pending=null
    this.child.stdin.destroy()
    this.child.stdout.destroy()
    if(this.child.exitCode===null)this.child.kill()
  }
}
module.exports={PrimaryFrame,available}
