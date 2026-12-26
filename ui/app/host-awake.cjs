'use strict';
class HostAwake {
  constructor({powerSaveBlocker,powerMonitor,platform=process.platform}) {
    this.blocker=powerSaveBlocker;this.monitor=powerMonitor;this.id=null;this.closed=false;
    this.state={supported:platform==='win32',active:false,on_battery:false,error:''};
  }
  release() {
    if(this.id===null)return;
    this.blocker.stop(this.id);
    if(this.blocker.isStarted(this.id))throw new Error('power_keepawake_failed');
    this.id=null;
  }
  update(hostEnabled) {
    if(!this.state.supported||this.closed)return this.state;
    try {
      const battery=this.monitor.isOnBatteryPower();
      this.state={...this.state,on_battery:battery,active:false,error:''};
      if(hostEnabled&&!battery) {
        if(this.id===null||!this.blocker.isStarted(this.id))this.id=this.blocker.start('prevent-app-suspension');
        if(!this.blocker.isStarted(this.id))throw new Error('power_keepawake_failed');
        this.state.active=true;
      }else this.release();
    }catch{this.state={...this.state,active:false,error:'power_keepawake_failed'};}
    return this.state;
  }
  close() {
    this.closed=true;
    try{this.release();this.state={...this.state,active:false,error:''};}
    catch{this.state={...this.state,active:false,error:'power_keepawake_failed'};}
  }
}
module.exports={HostAwake};
