'use strict';
const {randomUUID}=require('node:crypto');
const {assetsAvailable,makeBridge}=require('./desktop-viewer/bridge.cjs');
class DesktopViewer{
  constructor({onExit=()=>{},electron}={}){
    this.onExit=onExit;this.electron=electron;this.child=null;this.active=null;this.closing=Promise.resolve();
  }
  runtime(){return this.electron||require('electron');}
  available(){try{return typeof this.runtime().BrowserWindow==='function'&&assetsAvailable();}catch{return false;}}
  async start(tunnel){
    if(this.active)throw Error('remote_busy');
    if(tunnel?.engine!=='desktop-v1'||!Number.isInteger(tunnel.port)||tunnel.port<1||tunnel.port>65535||
      typeof tunnel.local_ticket!=='string'||tunnel.local_ticket.length!==64||!/^[a-f0-9]{64}$/.test(tunnel.local_ticket))
      throw Error('remote_engine_failed');
    if(!this.available())throw Error('remote_engine_unavailable');
    // The core ticket stays in main. BrowserWindow only receives an independent bridge capability.
    const port=tunnel.port,localTicket=Buffer.from(tunnel.local_ticket,'hex'),slot={};this.active=slot;
    tunnel=null;
    try{
      const {BrowserWindow,session}=this.runtime();
      const ses=session.fromPartition('desktop-viewer-'+randomUUID(),{cache:false});
      ses.setPermissionRequestHandler((_wc,_p,reply)=>reply(false));
      ses.setPermissionCheckHandler(()=>false);
      ses.on('will-download',event=>event.preventDefault());
      const win=new BrowserWindow({title:'远程桌面',width:1000,height:720,minWidth:380,minHeight:240,
        show:false,autoHideMenuBar:true,backgroundColor:'#101318',webPreferences:{session:ses,sandbox:true,
          contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false,devTools:false,spellcheck:false}});
      slot.win=this.child=win;
      win.setMenu(null);
      win.once('closed',()=>this.finish(slot,''));
      const wc=win.webContents;
      wc.setWindowOpenHandler(()=>({action:'deny'}));
      for(const name of ['will-navigate','will-frame-navigate','will-redirect','will-attach-webview'])
        wc.on(name,event=>event.preventDefault());
      wc.once('render-process-gone',()=>this.finish(slot,'remote_engine_failed'));
      slot.bridge=makeBridge(port,localTicket,reason=>this.finish(slot,reason));
      const [url]=await Promise.all([slot.bridge.bootstrap(),ses.setProxy({mode:'direct'})]),origin=new URL(url).origin;
      if(this.active!==slot)throw Error('remote_engine_failed');
      const allowed=new Set([origin+'/',origin+'/viewer.css',origin+'/viewer.js',origin.replace('http:','ws:')+'/stream']);
      ses.webRequest.onBeforeRequest((details,reply)=>{
        const uri=details.url.split('#')[0];
        reply({cancel:!allowed.has(uri)&&!(details.resourceType==='image'&&/^(data:image\/|blob:)/.test(uri))});
      });
      await win.loadURL(url);
      if(this.active!==slot)throw Error('remote_engine_failed');
      win.show();
      return true;
    }catch{
      localTicket.fill(0);
      if(this.active===slot)await this.finish(slot,'remote_engine_failed');
      throw Error('remote_engine_failed');
    }
  }
  finish(slot,reason){
    if(this.active!==slot)return this.closing;
    this.active=null;this.child=null;
    const closing=slot.bridge?.close()||Promise.resolve();
    this.closing=closing;
    if(slot.win&&!slot.win.isDestroyed())slot.win.destroy();
    this.onExit(reason);
    return closing;
  }
  stop(){return this.active?this.finish(this.active,''):this.closing;}
}
module.exports={DesktopViewer};
