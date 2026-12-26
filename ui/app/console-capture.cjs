'use strict';
const path=require('node:path'),{randomUUID}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const {viewport}=require('./desktop-session.cjs');

class ConsoleCapture {
  constructor({onStop,electron}){
    this.onStop=onStop;this.electron=electron||require('electron');
    this.closed=false;
    this.localPointer=process.platform==='win32'&&
      require('./island-studio/primary-frame.cjs').available();
  }
  async start(){
    if(this.closed||this.win)throw Error('remote_busy');
    const {app,screen,session,BrowserWindow,ipcMain,desktopCapturer}=this.electron;
    const display=screen.getPrimaryDisplay(),area=display.workArea;
    const size=viewport(display.size),lang=app.getLocale().startsWith('zh')?'zh':'en';
    const file=path.join(__dirname,'console.html'),url=pathToFileURL(file).href;
    const width=Math.min(area.width,lang==='zh'?298:389);
    const ses=this.ses=session.fromPartition('console-'+randomUUID(),{cache:false});
    const win=this.win=new BrowserWindow({
      title:'NotchShare',show:false,frame:false,resizable:false,minimizable:false,maximizable:false,
      fullscreenable:false,backgroundColor:'#1c2230',alwaysOnTop:true,width,height:48,
      x:Math.floor(area.x+(area.width-width)/2),y:area.y+8,
      webPreferences:{session:ses,preload:path.join(__dirname,'console-preload.cjs'),
        sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false,
        devTools:false,spellcheck:false,backgroundThrottling:false}
    });
    const wc=win.webContents,valid=frame=>!this.closed&&!win.isDestroyed()&&frame===wc.mainFrame&&frame.url===url;
    win.setMenu(null);
    win.setAlwaysOnTop(true,'floating');
    win.once('closed',()=>this.stop(''));
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    for(const name of ['will-navigate','will-frame-navigate','will-redirect','will-attach-webview'])
      wc.on(name,event=>event.preventDefault());
    wc.once('render-process-gone',()=>this.stop('remote_engine_failed'));
    ses.webRequest.onBeforeRequest((detail,reply)=>reply({cancel:detail.url!==url}));
    ses.on('will-download',event=>event.preventDefault());
    const permitted=(sender,permission)=>sender===wc&&permission==='display-capture'&&valid(wc.mainFrame);
    ses.setPermissionRequestHandler((sender,permission,reply)=>reply(permitted(sender,permission)));
    ses.setPermissionCheckHandler(permitted);
    let used=false;
    ses.setDisplayMediaRequestHandler(async(request,reply)=>{
      if(used||!valid(request.frame)||!request.videoRequested||request.audioRequested)return reply(null);
      used=true;
      try{
        const list=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:0,height:0}});
        const target=list.find(s=>s.display_id===String(display.id))||
          (list.length===1&&screen.getAllDisplays().length===1?list[0]:null);
        if(target&&valid(request.frame)&&screen.getPrimaryDisplay().id===display.id)return reply({video:target});
      }catch{}
      reply(null);
    },{useSystemPicker:false});
    this.onDisplay=()=>{
      const next=screen.getPrimaryDisplay();
      if(next.id!==display.id||next.size.width!==display.size.width||next.size.height!==display.size.height)
        this.stop('remote_host_unavailable');
    };
    for(const name of ['display-metrics-changed','display-added','display-removed'])screen.on(name,this.onDisplay);
    this.receive=(event,state,bytes)=>{
      if(event.sender!==wc||!valid(event.senderFrame))return;
      if(state==='stop')this.stop('');
      else if(state==='ready'&&used&&this.ready){this.ready.resolve();this.ready=null;}
      else if(state==='native'&&this.pending?.native&&this.localPointer&&win.isVisible()){
        const request=this.pending;
        request.native=false;
        try{
          const {PrimaryFrame}=require('./island-studio/primary-frame.cjs');
          this.primary??=new PrimaryFrame(win,size);
          this.primary.frame(request.jpeg).then(data=>{
            if(!this.closed&&this.pending===request&&win.isVisible()){
              this.pending=null;request.resolve(data);
            }else this.stop('remote_expired');
          },()=>this.stop('remote_engine_failed'));
        }catch{this.stop('remote_engine_failed');}
      }else if(state==='frame'&&this.pending&&!this.pending.native&&bytes instanceof ArrayBuffer&&bytes.byteLength<=1440*900*4){
        this.pending.resolve(Buffer.from(bytes));this.pending=null;
      }else this.stop(state==='denied'?'remote_capture_denied':state==='inactive'?'remote_local_required':'remote_engine_failed');
    };
    ipcMain.on('console:signal',this.receive);
    try{
      await win.loadFile(file);
      if(!valid(wc.mainFrame))throw Error('remote_host_unavailable');
      win.showInactive();
      // The stop button must also be available on a background launch where
      // the first Windows show request was suppressed.
      if(process.platform==='win32'&&!win.isVisible()){
        win.hide();win.showInactive();
        if(!win.isVisible())throw Error('remote_local_required');
      }
      const ready=new Promise((resolve,reject)=>{this.ready={resolve,reject};});
      this.timer=setTimeout(()=>this.stop('remote_capture_denied'),12000);
      wc.send('console:start',{...size,lang});
      await ready;clearTimeout(this.timer);
      return size;
    }catch(e){this.stop(e.message==='remote_capture_denied'?e.message:'remote_engine_failed');throw e;}
  }
  frame(jpeg,clientCursor=false){
    if(this.closed||!this.win||this.ready||this.pending)throw Error('remote_engine_failed');
    return new Promise((resolve,reject)=>{
      const native=this.localPointer&&clientCursor;
      this.pending={resolve,reject,native,jpeg};this.win.webContents.send('console:frame',jpeg,native);
    });
  }
  stop(reason=''){
    if(this.closed)return;
    this.closed=true;clearTimeout(this.timer);
    this.primary?.close();
    if(this.receive)this.electron.ipcMain.removeListener('console:signal',this.receive);
    if(this.onDisplay)for(const name of ['display-metrics-changed','display-added','display-removed'])
      this.electron.screen.removeListener(name,this.onDisplay);
    this.ready?.reject(Error(reason||'remote_expired'));this.pending?.reject(Error(reason||'remote_expired'));
    this.ready=this.pending=null;
    if(this.win&&!this.win.isDestroyed())this.win.destroy();
    this.ses?.setDisplayMediaRequestHandler(null);
    this.onStop(reason);
  }
}
module.exports={ConsoleCapture};
