'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {atomic}=require('../updater/common.cjs');
const limit=24*60*60*1000;
function validate(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['note','timer'].includes(k)))throw Error('invalid_request');
  if(value.note!==undefined&&(typeof value.note!=='string'||value.note.length>4000))throw Error('invalid_request');
  if(value.timer!==undefined){const t=value.timer;if(!t||typeof t!=='object'||Array.isArray(t)||Object.keys(t).some(k=>!['deadline','remaining','completed'].includes(k))||!Number.isSafeInteger(t.deadline)||t.deadline<0||t.deadline>Date.now()+limit+5000||!Number.isSafeInteger(t.remaining)||t.remaining<0||t.remaining>limit||typeof t.completed!=='boolean')throw Error('invalid_request');}
  return value;
}
class Widgets{
  constructor(directory,notify=()=>{}){this.file=path.join(directory,'local-widgets.json');this.notify=notify;this.state={note:'',timer:{deadline:0,remaining:25*60*1000,completed:false}};this.error='';try{if(fs.existsSync(this.file)){if(fs.statSync(this.file).size>24000)throw Error();this.state={...this.state,...validate(JSON.parse(fs.readFileSync(this.file,'utf8')))};}}catch{this.error='widget_storage_failed';}}
  save(fields){const value=validate(fields),next={...this.state,...value};try{atomic(this.file,next);fs.chmodSync(this.file,0o600);}catch{this.error='widget_storage_failed';throw Error(this.error);}this.state=next;this.error='';return this.read();}
  read(){if(this.state.timer.deadline&&this.state.timer.deadline<=Date.now()){try{this.save({timer:{deadline:0,remaining:0,completed:true}});this.notify();}catch{}}return {...this.state,error:this.error};}
}
class SystemStatus{
  sample(){const cpu=os.cpus().reduce((a,c)=>{a.idle+=c.times.idle;a.total+=Object.values(c.times).reduce((x,y)=>x+y,0);return a;},{idle:0,total:0}),previous=this.previous;this.previous=cpu;const delta=previous?cpu.total-previous.total:0;let total=os.totalmem(),free=os.freemem();if(process.platform==='linux'){try{const mem=fs.readFileSync('/proc/meminfo','utf8'),available=mem.match(/^MemAvailable:\s+(\d+) kB/m);if(available)free=Number(available[1])*1024;}catch{}}
    return {cpu_percent:delta>0?Math.max(0,Math.min(100,Math.round(100*(1-(cpu.idle-previous.idle)/delta)))):null,memory_total:total,memory_used:Math.max(0,total-free)};
  }
}
module.exports={Widgets,SystemStatus,validate};
