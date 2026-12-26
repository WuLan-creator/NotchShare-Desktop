'use strict';
const {edges,cross}=require('./screen-layout.mjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
function owns(){
  const file=process.platform==='win32'?path.join(process.env.APPDATA||os.homedir(),'NotchShare/config.json'):path.join(os.homedir(),'.config/notch-share/config.json');
  if(!fs.existsSync(file))return false;
  try{return JSON.parse(fs.readFileSync(file,'utf8')).kvm_enabled!==false;}catch{throw new Error('kvm_legacy_unknown');}
}
class Native {
  constructor(event,failed){
    const win=process.platform==='win32',mac=process.platform==='darwin';
    if(!win&&!mac&&process.platform!=='linux')throw new Error('kvm_platform');
    if(!win&&process.env.XDG_SESSION_TYPE==='wayland')throw new Error('kvm_wayland');
    const command=win?path.join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/powershell.exe'):mac?require('./mac-permissions.cjs').inputExecutable():'python3';
    const args=win?['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(fs.readFileSync(path.join(__dirname,'kvm-native.ps1'),'utf8'),'utf16le').toString('base64')]:mac?['run']:[path.join(__dirname,'kvm-native.py')];
    this.child=spawn(command,args,{env:{...process.env,NOTCH_KVM_NATIVE_DIRECTORY:__dirname},stdio:['pipe','pipe','pipe'],windowsHide:true});this.stopped=false;this.requests=new Map();this.counter=0;let buffer='',ready=false;
    this.exited=new Promise(resolve=>{this.child.once('exit',resolve);this.child.once('error',resolve);});
    this.child.stdin.on('error',()=>{});this.child.stderr.on('data',()=>{});
    this.ready=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{reject(new Error('kvm_native_failed'));this.stop();},12000);
      const fail=(code='kvm_native_failed')=>{if(typeof code!=='string'||!/^kvm_[a-z_]+$/.test(code))code='kvm_native_failed';clearTimeout(timer);if(!ready)reject(new Error(code));else if(!this.stopped)failed(code);for(const r of this.requests.values())r.reject(new Error(code));this.requests.clear();};
      this.child.on('error',fail);this.child.on('exit',fail);
      this.child.stdout.setEncoding('utf8');this.child.stdout.on('data',data=>{
        buffer+=data;if(buffer.length>262144){fail();this.stop();return;}
        let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i).trim();buffer=buffer.slice(i+1);if(!line)continue;
          let value;try{value=JSON.parse(line);}catch{continue;}
          if(value.event==='ready'){ready=true;clearTimeout(timer);this.info=value;resolve(value);}
          else if(value.event==='query'&&this.requests.has(value.id)){const r=this.requests.get(value.id);this.requests.delete(value.id);r.resolve(value);}
          else if(value.event==='error'){fail(value.code);this.stop();}
          else event(value);
        }
      });
    });
  }
  send(value){if(this.stopped||this.child.stdin.destroyed)throw new Error('kvm_native_failed');if(this.child.stdin.writableLength>262144)throw new Error('kvm_limit');this.child.stdin.write(JSON.stringify(value)+'\n');}
  async query(){const id=++this.counter;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.requests.delete(id);reject(new Error('kvm_native_failed'));},1500);this.requests.set(id,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});this.send({op:'query',id});});}
  stop(){if(this.stopped)return this.exited;this.stopped=true;this.child.stdin.end();const timer=setTimeout(()=>this.child.kill(),1200);timer.unref();return this.exited.finally(()=>clearTimeout(timer));}
}
class Pointer {
  constructor(width,height,side,gain=1,point){
    this.gain=gain;this.width=width;this.height=height;this.side=side;
    this.x=point?point.x*(width-1)/65535:side==='right'?0:width-1;
    this.y=point?point.y*(height-1)/65535:(height-1)/2;this.debt=0;
  }
  move(dx,dy){
    if(!Number.isFinite(dx)||!Number.isFinite(dy)||Math.abs(dx)>32768||Math.abs(dy)>32768)throw new Error('kvm_limit');
    dx*=this.gain;dy*=this.gain;
    const horizontal=this.x<=0&&dx<0?'left':this.x>=this.width-1&&dx>0?'right':'';
    const vertical=this.y<=0&&dy<0?'top':this.y>=this.height-1&&dy>0?'bottom':'';
    const pushing=horizontal&&(!vertical||Math.abs(dx)>=Math.abs(dy))?horizontal:vertical;
    this.debt=pushing?(pushing===this.pushing?this.debt:0)+Math.abs(pushing===horizontal?dx:dy):0;
    this.pushing=pushing;
    const edge=this.debt>=40?pushing:'';
    this.x=Math.max(0,Math.min(this.width-1,this.x+dx));this.y=Math.max(0,Math.min(this.height-1,this.y+dy));
    return {edge,leave:edge===({left:'right',right:'left',top:'bottom',bottom:'top'})[this.side],event:{type:'move',x:Math.round(this.x/Math.max(1,this.width-1)*65535),y:Math.round(this.y/Math.max(1,this.height-1)*65535)}};
  }
}
function append(queue,event){if(event.type==='move'&&queue.at(-1)?.type==='move')queue[queue.length-1]=event;else queue.push(event);if(queue.length>64)throw new Error('kvm_limit');}
class Kvm {
  constructor({core,native=(e,f)=>new Native(e,f),ownership=owns,scale=()=>1}){Object.assign(this,{core,native,ownership,scale});this.state={enabled:false,active:false,role:'send',side:'right',error:''};this.generation=0;this.held=new Set();this.queue=[];this.seq=0;this.closed=false;}
  async configure(enabled,peer,role='send',side='right',routes){
    if(typeof enabled!=='boolean'||!['send','receive','duplex'].includes(role)||!['left','right'].includes(side))throw new Error('invalid_request');
    if(this.configuring)throw new Error('kvm_busy');this.configuring=true;
    try{
      await this.pause();if(!enabled)return this.state;
      if(this.ownership())throw new Error('kvm_legacy_owner');if(!peer)throw new Error('peer_missing');
      const generation=this.generation;
      this.helper=this.native(e=>this.event(e),code=>this.fail(code||'kvm_native_failed'));
      const info=await this.helper.ready;if(generation!==this.generation)throw new Error('kvm_paused');
      this.routes=routes;
      this.helper.send({op:'configure',role,side,sides:routes?this.edgeMask(routes):side});
      await this.core.call('kvm_config',{enabled:true,peer,peers:routes?.peers,board:routes?.board,role,side,width:info.width,height:info.height,scale:this.scale()});
      if(generation!==this.generation)throw new Error('kvm_paused');
      this.state={enabled:true,active:false,peer,role,side,error:''};
      this.schedule();return this.state;
    }catch(error){await this.pause();throw error;}finally{this.configuring=false;}
  }
  schedule(){
    // A session start wakes us from the authenticated desktop channel. Never
    // poll at frame cadence while waiting for a user to approach an edge.
    clearTimeout(this.timer);
    if(this.closed||!this.state.enabled)return;
    const idle=this.core.desktopWake&&!this.state.active;
    this.timer=setTimeout(()=>this.wake(),idle?3000:this.state.role==='send'?8:4);
  }
  wake(){
    if(this.closed||!this.state.enabled)return;
    this.tick().catch(e=>this.fail(/^kvm_[a-z_]+$/.test(e.message)?e.message:'kvm_connection_failed'));
    this.schedule();
  }
  event(e){
    if(!this.state.enabled)return;
    if(e.event==='local'&&this.state.role==='duplex'&&this.state.direction==='receive'){
      this.local().catch(()=>this.fail('kvm_connection_failed'));return;
    }
    if(e.event==='exit'){
      if(e.code)this.state={...this.state,error:e.code};
      (this.state.role==='receive'?this.pause(!!e.code):this.leave()).catch(()=>this.fail('kvm_connection_failed'));return;
    }
    if(e.event==='enter'&&this.state.role!=='receive'){
      this.start(e).catch(error=>{
        if(['kvm_superseded','kvm_session'].includes(error.message))return;
        const code=/^kvm_[a-z_]+$/.test(error.message)?error.message:'kvm_connection_failed';
        if(this.routes)this.state={...this.state,error:code};else this.fail(code);
      });return;
    }
    if(!this.state.active||this.starting||(this.state.role==='duplex'?this.state.direction!=='send':this.state.role!=='send'))return;
    try{
      if(e.event==='move'){
        const result=this.pointer.move(e.dx,e.dy);
        if(this.routes&&result.edge&&!this.held.size){
          const {screens,local,available}=this.routes;
          const next=cross(screens,this.state.target,[local,...available],result.edge,result.event);
          if(next){
            const task=next.id===local?this.local(next.point):this.handoff(next);
            task.catch(()=>this.fail('kvm_connection_failed'));return;
          }
        }
        if(!this.routes&&result.leave){this.leave().catch(()=>this.fail('kvm_connection_failed'));return;}
        const motion={...result.event,source_seq:++this.motionSeq};this.motion=motion;append(this.queue,motion);
      }
      if(e.event==='input'){
        if(e.value.type==='key'||e.value.type==='button'){
          const key=e.value.type+e.value.code;
          if(e.value.down)this.held.add(key);else this.held.delete(key);
        }
        append(this.queue,e.value);
      }
    }catch{this.fail('kvm_limit');}
  }
  async start(edge={}){
    if(!this.state.enabled||this.state.role==='receive'||this.state.active||this.starting||this.localTask)return;
    const side=edge.side||this.state.side;
    const next=this.routes?cross(this.routes.screens,this.routes.local,this.routes.available,side,edge):{id:this.state.peer,side};
    if(!next)return;
    this.starting=true;const generation=++this.generation;
    try{
      if(this.frame)await this.frame;
      if(generation===this.generation)await this.enter(next,generation,false);
    }finally{this.starting=false;}
  }
  async enter(next,generation,switching){
    const r=await this.core.call('kvm_begin',{peer:next.id});
    if(generation!==this.generation||!this.state.enabled)return;
    if(!Number.isInteger(r.width)||r.width<1||r.width>32768||!Number.isInteger(r.height)||r.height<1||r.height>32768||
       typeof r.session!=='string'||!r.session)throw Error('kvm_session');
    this.session=r.session;this.suppressedSession=null;
    this.pointer=new Pointer(r.width,r.height,next.side,(r.scale||1)/this.scale(),next.point);
    this.seq=0;this.motionSeq=0;this.queue=[];this.held.clear();
    this.state={...this.state,active:true,target:next.id,direction:'send',error:''};
    this.lastSend=0;this.schedule();
    this.helper.send(switching?{op:'pulse'}:{op:'capture',side:next.side});
    this.motion={...this.pointer.move(0,0).event,source_seq:++this.motionSeq};append(this.queue,this.motion);
  }
  async handoff(next){
    if(this.starting||this.localTask||!this.state.active||this.held.size)return;
    this.starting=true;const generation=++this.generation;
    try{
      // Do not copy queued keys to the next device. Finish the old stream
      // before asking for a new lease, while keeping the local pointer pinned.
      this.motion=null;
      await Promise.all([this.frame,this.motionTask]);
      if(this.generation!==generation)return;
      if(this.queue.some(e=>e.type!=='move')){
        const events=this.queue;this.queue=[];
        await this.core.call('kvm_frame',{seq:++this.seq,events,session:this.session});
      }
      if(this.generation!==generation)return;
      this.queue=[];this.suppressedSession=this.session;
      await this.core.call('kvm_local');
      if(this.generation!==generation)return;
      if(!this.routes?.available.includes(next.id))throw Error('kvm_paused');
      await this.enter(next,generation,true);
    }catch(error){
      if(this.generation!==generation)return;
      this.state={...this.state,error:/^kvm_[a-z_]+$/.test(error.message)?error.message:'kvm_connection_failed'};
      await this.local();
    }finally{this.starting=false;}
  }
  async setRoutes(routes){
    const changed=JSON.stringify(routes)!==JSON.stringify(this.routes);
    if(!changed)return;
    if(this.state.active||this.starting)await this.local();
    const peer=routes.peers[0];
    await this.core.call('kvm_routes',{peers:routes.peers,peer,role:'duplex',board:routes.board});
    this.state={...this.state,peer};this.routes=routes;
    this.helper?.send({op:'edges',sides:this.edgeMask(routes)});
  }
  edgeMask(routes){
    return [...new Set(edges(routes.screens,routes.local,routes.available).map(e=>e.side))].join(',');
  }
  async leave(){
    if(!this.state.active&&!this.starting)return;if(this.state.role==='duplex')return this.local();const send=this.state.role==='send';this.state={...this.state,active:false};this.queue=[];this.helper?.send({op:'release'});
    if(send){if(this.frame)await this.frame;await this.core.call('kvm_end',{session:this.session});}
  }
  local(point){
    if(this.localTask)return this.localTask;
    this.generation++;this.suppressedSession=this.session;this.queue=[];this.motion=null;this.held.clear();
    this.helper?.send({op:'release',point});this.state={...this.state,active:false,target:'',direction:''};
    this.localTask=this.core.call('kvm_local').finally(()=>{this.localTask=null;});return this.localTask;
  }
  async layout(side,stamp){
    if(!['left','right'].includes(side))throw new Error('invalid_request');
    if(this.state.active)await this.local();
    const result=await this.core.call('kvm_layout',{side,clock:stamp.clock,origin:stamp.origin});this.state={...this.state,side:result.side};this.helper?.send({op:'side',side:result.side});return result;
  }
  async syncLayout(){const r=await this.core.call('kvm_sync');if(r.side!==this.state.side){if(this.state.active)await this.local();this.state={...this.state,side:r.side};this.helper?.send({op:'side',side:r.side});}return r;}
  async listen(){await this.core.call('kvm_ready',{enabled:true});this.monitorTimer=setInterval(()=>this.monitor().catch(()=>this.fail('kvm_connection_failed')),this.core.desktopWake?3000:120);}
  async monitor(){
    if(this.monitorBusy||this.configuring||this.closed)return;this.monitorBusy=true;
    try{const r=await this.core.call('kvm_offer_poll');
      if(r.offer){
        try{await this.configure(true,r.offer.peer,'receive',r.offer.side);await this.core.call('kvm_offer_resolve',{id:r.offer.id,accept:true});}
        catch(e){await this.core.call('kvm_offer_resolve',{id:r.offer.id,accept:false}).catch(()=>{});throw e;}
      }else if(this.state.enabled&&!r.enabled&&!this.starting)await this.pause();
    }finally{this.monitorBusy=false;}
  }
  async sharing(enabled,peer,side='right'){
    if(!enabled){const previous=this.state.peer;await this.pause();if(previous)await this.core.call('kvm_stop_peer',{peer:previous});return this.state;}
    await this.configure(true,peer,'send',side);const generation=this.generation;
    try{await this.core.call('kvm_request',{peer,side});if(generation!==this.generation){await this.core.call('kvm_stop_peer',{peer});throw new Error('kvm_paused');}return this.state;}
    catch(error){await this.pause();throw error;}
  }
  flushMotion(){
    if(this.motionBusy||!this.motion||!this.state.active)return;
    const position=this.motion;this.motion=null;const generation=this.generation;this.motionBusy=true;
    this.motionTask=this.core.call('kvm_motion',{position,session:this.session}).catch(e=>{if(generation===this.generation&&this.state.active){if(this.state.role==='duplex'&&['kvm_session','kvm_paused'].includes(e.message)){this.helper?.send({op:'release'});this.queue=[];this.motion=null;this.state={...this.state,active:false,direction:''};}else this.fail(/^kvm_[a-z_]+$/.test(e.message)?e.message:'kvm_connection_failed');}}).finally(()=>{this.motionBusy=false;});
  }
  flushKeys(){
    if(this.keyBusy||!this.state.active||(!this.queue.some(e=>e.type!=='move')&&Date.now()-this.lastSend<100))return;
    const events=this.queue;this.queue=[];const generation=this.generation;this.keyBusy=true;
    this.frame=this.core.call('kvm_frame',{seq:++this.seq,events,session:this.session}).then(()=>{this.lastSend=Date.now();if(generation===this.generation&&this.state.active)this.helper.send({op:'pulse'});}).catch(e=>{if(generation===this.generation&&this.state.active){if(this.state.role==='duplex'&&['kvm_session','kvm_paused'].includes(e.message)){this.helper?.send({op:'release'});this.queue=[];this.motion=null;this.state={...this.state,active:false,direction:''};}else this.fail(/^kvm_[a-z_]+$/.test(e.message)?e.message:'kvm_connection_failed');}}).finally(()=>{this.keyBusy=false;});
  }
  async tick(){
    if(!this.state.enabled)return;
    if(this.starting||this.localTask)return;
    if(this.state.role==='send'||(this.state.role==='duplex'&&this.state.direction==='send')){if(this.state.active){this.flushMotion();this.flushKeys();}if(this.state.role==='send')return;}
    if(this.busy)return;this.busy=true;const generation=this.generation;
    try{const r=await this.core.call('kvm_poll');if(!this.state.enabled||generation!==this.generation)return;
      if(!r.enabled){await this.pause();return;}
      if(r.active&&r.sending&&this.state.role==='duplex')return;
      if(r.active&&r.session===this.suppressedSession)return;
      if(r.active){if(this.state.direction==='send'){this.generation++;this.queue=[];this.motion=null;this.helper.send({op:'release'});}this.session=r.session;if(r.events.length||!this.state.active||Date.now()-(this.lastApply||0)>100){this.helper.send({op:'apply',session:r.session,events:r.events});this.lastApply=Date.now();}const started=!this.state.active;this.state={...this.state,active:true,direction:'receive',target:r.peer||this.state.peer,datagrams:r.datagrams};if(started)this.schedule();}
      else if(this.state.active){this.generation++;this.queue=[];this.motion=null;this.helper.send({op:'release'});this.state={...this.state,active:false,direction:''};}
    }finally{this.busy=false;}
  }
  fail(error){this.state={...this.state,error};this.pause(true).catch(()=>{});}
  async pause(keepError=false){
    this.generation++;clearInterval(this.timer);this.routes=undefined;this.held.clear();this.queue=[];this.motion=null;this.state={...this.state,enabled:false,active:false,target:'',direction:'',error:keepError?this.state.error:''};
    const helper=this.helper;this.helper=null;let stopped;if(helper){try{helper.send({op:'release'});}catch{}stopped=helper.stop();}
    try{await this.core.call('kvm_config',{enabled:false});}finally{await stopped;}
  }
  close(){this.closed=true;clearInterval(this.monitorTimer);this.core.call('kvm_ready',{enabled:false}).catch(()=>{});this.pause().catch(()=>{});}
  async diagnostic(){const q=this.helper?await this.helper.query():{};return {enabled:this.state.enabled,active:this.state.active,direction:this.state.direction||'',error:this.state.error,native:{capturing:q.capturing===true,raw_motion_events:q.raw_motion_events||0,forwarded_motion_events:q.forwarded_motion_events||0,motion_calibrated:q.motion_calibrated===true,input_proven:q.input_proven===true,input_timeouts:q.input_timeouts||0,local_takeovers:q.local_takeovers||0,watchdog_exits:q.watchdog_exits||0,last_exit:['pointer_takeover','keyboard_takeover','watchdog'].includes(q.last_exit)?q.last_exit:''}};}
}
module.exports={Kvm,Native,Pointer,append,owns};
