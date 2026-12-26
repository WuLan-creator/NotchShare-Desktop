'use strict';
const {BrowserWindow,screen,ipcMain,app}=require('electron');
const path=require('node:path'),{spawn}=require('node:child_process');
const {dropped,frame,received,compactHidden}=require('./island-geometry.cjs');
const dictionary={
  zh:{drop:'松开发送文件',incoming:'有文件待接收',received:'已收到文件',remote:'正在共享桌面',direct:'局域网直连',relay:'中继连接',offline:'设备离线',empty:'尚未配对',multiple:'请选择设备',error:'连接中断',idle:'暂无任务',busy:'个传输',attention:'项待处理',active:'键鼠接管中',update:'新版已就绪',keyboard:'键鼠',clip:'剪贴板',ready:'就绪',paused:'暂停',name:'打开 NotchShare'},
  en:{drop:'Drop files to send',incoming:'Incoming files',received:'Files received',remote:'Sharing desktop',direct:'Direct',relay:'Relay',offline:'Offline',empty:'Not paired',multiple:'Select device',error:'Disconnected',idle:'No tasks',busy:' transfers',attention:' pending',active:'Sharing input',update:'Update ready',keyboard:'Input',clip:'Clipboard',ready:'on',paused:'off',name:'Open NotchShare'},
};
function display(state,locale,area){
  const t=/^zh/i.test(locale)?dictionary.zh:dictionary.en;
  const link=t[state.link]+(state.delay===null?'':' · '+state.delay+' ms');
  const activity=state.active?t.active:state.live?state.live+t.busy:state.count?state.count+t.attention:state.update?t.update:'';
  const text=activity||(state.metric==='link'?link:t.idle);
  const line=state.offering?t.drop:state.remoteActive?t.remote:state.incoming?t.incoming:state.done?t.received:
    state.metric==='reminders'&&state.count?state.count+t.attention:text;
  return {text:line,sub:line===link?t.keyboard+' '+(state.keyboard?t.ready:t.paused)+'   ·   '+t.clip+' '+(state.clip?t.ready:t.paused):link,
    color:state.count?'#ffbd60':state.link==='direct'||state.link==='relay'?'#56e8bc':'#a3b3cd',dock:state.dock,
    hover:state.hover,area:{x:area.x,y:area.y,width:area.width,height:area.height},name:t.name};
}
class Island{
  constructor({open,drop,move}){
    this.open=()=>{this.preview=false;this.redraw();open(this.state?.remoteActive?'remote':this.state?.incoming||this.done?'files':'');};
    this.drop=files=>{this.offer(false);drop(files);};this.move=move;this.error='';this.last='';this.child=null;this.win=null;
    this.reposition=()=>{this.last='';this.redraw();};
    for(const name of ['display-added','display-removed','display-metrics-changed'])screen.on(name,this.reposition);
  }
  area(){
    const pinned=screen.getAllDisplays().find(d=>d.id===this.state?.placement?.display);
    if(pinned&&['top','floating'].includes(this.dock))return pinned.workArea;
    if(this.monitor==='current')return screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    return screen.getPrimaryDisplay().workArea;
  }
  peek(duration=8000,done=false){
    if(this.dock==='off')return;
    this.preview=true;this.done=done;clearTimeout(this.peekTimer);this.redraw();
    this.peekTimer=setTimeout(()=>{this.preview=false;this.done=false;this.redraw();},duration);
    this.peekTimer.unref?.();
  }
  offer(inside){
    if(inside&&this.moving)return;
    clearTimeout(this.offerTimer);
    if(inside&&!this.offering){this.offering=true;this.redraw();}
    this.offerTimer=setTimeout(()=>{this.offering=false;this.redraw();},inside?15000:430);
    this.offerTimer.unref?.();
  }
  moved(position){
    this.moving=null;this.expanded=false;
    if(!position||!Number.isFinite(position.x)||!Number.isFinite(position.y)){this.reposition();return;}
    const x=Math.round(position.x),y=Math.round(position.y);
    const target=screen.getDisplayNearestPoint({x:x+106,y:y+18});
    const next=dropped({x,y},target);
    this.preview=false;this.done=false;
    clearTimeout(this.peekTimer);
    try{this.move(next);}
    catch{this.error='storage_error';this.reposition();}
  }
  watchDrag(enabled){
    if(!enabled){
      if(this.sensor){const child=this.sensor;this.sensor=null;child.stdin.end();}
      return;
    }
    if(this.sensor||process.platform!=='win32')return;
    const child=spawn(path.join(__dirname,'island-drag.exe'),[],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    this.sensor=child;
    const failed=()=>{if(this.sensor===child){this.sensor=null;this.error='island_drag_unavailable';}};
    child.on('exit',failed);child.on('error',failed);child.stdin.on('error',()=>{});
    let line='';child.stdout.setEncoding('utf8');child.stdout.on('data',v=>{
      if(this.sensor!==child)return;
      line+=v;const lines=line.split('\n');line=lines.pop();
      for(const part of lines)if(['enter','leave'].includes(part.trim()))this.offer(part.trim()==='enter');
    });
  }
  configure({dock,monitor,autoHide}){
    this.monitor=monitor;this.dock=dock;this.last='';
    if(dock==='off'){this.stop();return;}
    this.watchDrag(dock==='top'&&autoHide!==false);
    if(!this.child&&!this.win){
      if(process.platform==='win32')this.browser();
      else this.native();
    }
  }
  native(){
    const mac=process.platform==='darwin';
    const p=spawn(mac?path.join(__dirname,'notch-mac'):'python3',mac?['island']:[path.join(__dirname,'workspace-island.py')],
      {stdio:['pipe','pipe','ignore'],windowsHide:true,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
    this.child=p;
    const failed=()=>{
      if(this.child!==p)return;
      this.child=null;this.error='island_native_unavailable';this.browser();
    };
    p.once('error',failed);p.once('exit',failed);p.stdin.on('error',()=>{});
    let lines='';p.stdout.setEncoding('utf8');
    p.stdout.on('data',chunk=>{
      if(p!==this.child)return;
      lines+=chunk;if(lines.length>262144){p.kill();return;}
      for(let i;(i=lines.indexOf('\n'))>=0;){
        const part=lines.slice(0,i);lines=lines.slice(i+1);
        try{
          const msg=JSON.parse(part);
          if(msg.open===true)this.open();
          else if(Array.isArray(msg.files))this.drop(msg.files);
          else if(msg.moved)this.moved(msg.moved);
          else if(typeof msg.moving==='boolean'){this.moving=msg.moving||null;this.redraw();}
          else if(typeof msg.offer==='boolean')this.offer(msg.offer);
        }catch{/* Ignore malformed signals. */}
      }
    });
  }
  browser(){
    const win=new BrowserWindow({title:'NotchShare',show:false,width:212,height:36,transparent:true,frame:false,resizable:false,
      hasShadow:false,alwaysOnTop:true,skipTaskbar:true,focusable:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,
        preload:path.join(__dirname,'workspace-island-preload.cjs'),devTools:false}});
    this.win=win;
    const valid=e=>!win.isDestroyed()&&win.webContents===e.sender&&e.senderFrame===e.sender.mainFrame;
    const listener=(e,event,files)=>{
      if(!valid(e))return;
      if(event==='show')this.open();
      if(event==='offer'||event==='leave')this.offer(event==='offer');
      if(event==='grab'&&files&&Number.isFinite(files.x)&&Number.isFinite(files.y)){
        const b=win.getBounds();this.moving={dx:files.x-b.x,dy:files.y-b.y};
      }
      if(event==='cancel'){this.moving=null;this.reposition();}
      if(this.moving&&(event==='move'||event==='place')&&files&&Number.isFinite(files.x)&&Number.isFinite(files.y)){
        const x=Math.round(files.x-this.moving.dx),y=Math.round(files.y-this.moving.dy);
        if(event==='place')this.moved({x,y});else win.setPosition(x,y,false);
      }
      if(event==='drop')this.drop(files);
      if(event==='expand'||event==='shrink'){this.expanded=event==='expand';this.bounds();}
    };
    ipcMain.on('workspace:island',listener);
    win.on('closed',()=>{ipcMain.removeListener('workspace:island',listener);if(this.win===win)this.win=null;});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',e=>e.preventDefault());
    win.loadFile(path.join(__dirname,'workspace-island.html')).then(()=>{
      if(win.isDestroyed())return;
      this.loaded=true;this.reposition();
    }).catch(()=>{this.error='island_load_failed';});
  }
  bounds(){
    if(!this.win||!this.content||!this.loaded||this.moving)return;
    if(this.content.hidden){this.expanded=false;this.win.hide();return;}
    this.win.setBounds(frame(this.content.area,this.state,this.expanded));
    if(!this.win.isVisible())this.win.showInactive();
  }
  update(state){
    const before=this.state;this.state=state;
    if(state.dock==='off')return;
    if(received(before,state))this.peek(6500,!state.incoming);
    else this.redraw();
  }
  redraw(){
    const state=this.state;
    if(!state||this.dock==='off'||state.dock==='off')return;
    const area=this.area(),value=display({...state,offering:this.offering,done:this.done},app.getLocale(),area);
    value.hidden=compactHidden(state,this);
    value.offering=!!this.offering;
    value.autoHide=state.dock==='top'&&state.autoHide!==false;
    value.position=frame(area,state,false);
    const message=JSON.stringify(value);
    if(this.last===message)return;
    this.last=message;this.content=value;
    if(this.child?.stdin.writable)this.child.stdin.write(message+'\n');
    if(this.win&&!this.win.isDestroyed()){
      this.bounds();this.win.webContents.send('workspace:summary',value);
    }
  }
  stop(){
    this.watchDrag(false);
    clearTimeout(this.offerTimer);clearTimeout(this.peekTimer);
    this.loaded=this.preview=this.offering=this.expanded=this.done=false;
    this.moving=null;this.last='';
    if(this.child){const p=this.child;this.child=null;p.stdin.end();setTimeout(()=>{if(p.exitCode===null)p.kill();},1500).unref();}
    if(this.win&&!this.win.isDestroyed())this.win.destroy();
  }
  close(){
    for(const name of ['display-added','display-removed','display-metrics-changed'])screen.removeListener(name,this.reposition);
    this.stop();
  }
}
module.exports={Island,display};
