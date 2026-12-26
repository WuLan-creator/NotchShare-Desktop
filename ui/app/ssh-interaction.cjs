'use strict';
// Native file dialogs can leave the pointer outside the island after dismissal.
// One owner covers overlapping requests and a bounded time to move back.
class SshInteraction {
 constructor(hold,{delay=12000,schedule=setTimeout,cancel=clearTimeout}={}) {
  Object.assign(this,{hold,delay,schedule,cancel});this.pending=0;this.timer=null;this.closed=false;
 }
 clear(){if(this.timer!==null){this.cancel(this.timer);this.timer=null;}}
 async run(work){
  if(this.closed)throw Error('ssh_unavailable');
  this.clear();this.pending++;this.hold(true);
  try{return await work();}finally{
   if(--this.pending===0&&!this.closed){
    this.timer=this.schedule(()=>{this.timer=null;if(!this.closed&&!this.pending)this.hold(false);},this.delay);
    this.timer?.unref?.();
   }
  }
 }
 close(){this.closed=true;this.clear();this.hold(false);}
}
module.exports={SshInteraction};
