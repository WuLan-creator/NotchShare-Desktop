'use strict';
class Receive {
  constructor({core,dialog,shell,window,hold=()=>{},defaultPath}){Object.assign(this,{core,dialog,shell,window,hold,defaultPath});this.seen=new Set();this.choosing=new Set();this.error='';}
  seed(transfers){for(const t of transfers)if(t.state==='completed')this.seen.add(t.id);}
  async accept(id){
    if(typeof id!=='string'||this.choosing.size)throw new Error('receive_choosing');
    this.choosing.add(id);
    let held=false;
    try{
      const status=await this.core.call('status');if(!status.transfers.some(t=>t.id===id&&t.direction==='receive'&&t.state==='offered'))throw new Error('invalid_task_state');
      this.hold(true);held=true;
      const result=await this.dialog.showOpenDialog(this.window(),{title:require('./candidate-messages.cjs').receiveFolder,defaultPath:this.defaultPath,properties:['openDirectory','createDirectory']});
      if(result.canceled||!result.filePaths?.length)return {cancelled:true};
      await this.core.call('decide',{id,accept:true,destination:result.filePaths[0]});this.defaultPath=result.filePaths[0];return {accepted:true};
    }finally{this.choosing.delete(id);if(held)this.hold(false);}
  }
  async opened(transfers){for(const t of transfers){if(t.direction!=='receive'||t.state!=='completed'||!t.destination||this.seen.has(t.id))continue;this.seen.add(t.id);try{await this.open(t.id);}catch{this.error='receive_open_failed';}}}
  async open(id){const s=await this.core.call('status');const t=s.transfers.find(v=>v.id===id&&v.direction==='receive'&&v.state==='completed'&&v.destination);if(!t)throw new Error('task_missing');const error=await this.shell.openPath(t.destination);if(error)throw new Error('receive_open_failed');this.error='';return true;}
}
module.exports={Receive};
