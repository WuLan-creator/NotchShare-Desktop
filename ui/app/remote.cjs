'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
const execute=promisify(execFile),{Credentials,validate}=require('./rdp-credentials.cjs'),{RdpEngine}=require('./rdp-engine.cjs');
const {HostInstaller}=require('./host-installer.cjs');
const {DesktopHost}=require('./desktop-host.cjs');
const {DesktopViewer}=require('./desktop-viewer.cjs');
const {ConsoleHost}=require('./console-host.cjs');
class Remote {
  constructor({core,directory,storage,attention,hold,suspend,display,platform=process.platform,engine,credentials,hostInstaller,desktopHost,viewer,consoleHost,permissions,consoleGrants,trial=require('./island-studio/mode.cjs').isStudio()}){
    Object.assign(this,{core,directory,attention,hold,suspend,platform});this.credentials=credentials||new Credentials(storage,directory,platform);
    const onExit=error=>{
      if(error==='remote_login_failed'&&this.loginPeer)this.retryLogins.add(this.loginPeer);
      this.loginPeer=null;this.blockLaunch=true;this.error=error;this.core.call('remote_stop').catch(()=>{});
    };
    this.retryLogins=new Set();
    this.macRdp=trial&&platform==='darwin';
    this.engine=engine||new RdpEngine({directory,display,onExit,platform,trial});
    this.desktopHost=desktopHost||new DesktopHost({directory,core});
    this.consoleHost=consoleHost||new ConsoleHost({core,directory,permissions,platform,onError:code=>{this.error=code;}});
    if(platform==='win32'&&this.consoleHost.available)this.access=consoleGrants;
    this.viewer=viewer||new DesktopViewer({onExit});
    this.windowsMode=trial&&(this.macRdp||platform==='linux')&&this.engines().length===2?'rdp':undefined;
    this.hostInstaller=hostInstaller||new HostInstaller();
    this.state={platform,engine_ready:this.engines().length>0,host_ready:false,incoming:[],grants:[],controller:null,credential:false,error:''};this.noticed=new Set();this.error='';this.closed=false;
  }
  engines(){
    const available=[];
    if((this.platform==='linux'||this.macRdp)&&this.engine.available())available.push('rdp-v1');
    if(this.viewer.available())available.push('desktop-v1');
    return available;
  }
  hostFields(h){return {certificate:h.ready?h.certificate:'',username:h.ready?[process.env.USERDOMAIN,process.env.USERNAME].filter(Boolean).join('\\'):''};}
  async lock(value){if(value&&this.access)this.access.epoch++;await this.consoleHost.lock(value);}
  async refreshPermissions(){await this.consoleHost.sync();if(this.consoleHost.ready&&this.error==='remote_mac_access')this.error='';}
  async initialize(){
    try{await this.consoleHost.initialize();}catch(e){this.error=e.message==='remote_settings_failed'?e.message:'remote_host_unavailable';}
    if(this.platform==='linux'){
      try{await this.desktopHost.initialize();}catch{this.error='remote_host_unavailable';}
      return;
    }
    if(this.platform!=='win32')return;
    try{const {stdout}=await execute('powershell.exe',['-NoProfile','-File',path.join(__dirname,'rdp-host.ps1'),'-Mode','Inspect'],{windowsHide:true,timeout:20000});const h=JSON.parse(stdout.replace(/^\uFEFF/,''));if(h.ready)await this.core.call('remote_host',this.hostFields(h));else if(h.error&&h.error!=='remote_host_unavailable')this.error=h.error;}catch{this.error='remote_host_unavailable';}
  }
  async setup(enable=true){
    if(!enable&&this.hostInstaller.installed())return this.setupBoot('Disable',true);
    if(this.platform!=='win32'||this.setting)throw new Error('remote_busy');this.setting=true;this.error='';this.attention();
    const result=path.join(this.directory,'rdp-setup-'+crypto.randomUUID()+'.json'),script=path.join(__dirname,'rdp-host.ps1');
    // Elevate the fixed installed helper. Script paths are PowerShell literals,
    // never caller-provided commands; no credential crosses this boundary.
    const quote=s=>"'"+s.replaceAll("'","''")+"'";
    const args=['-NoProfile','-File',script,'-Mode',enable?'Enable':'Disable','-Result',result].map(s=>'"'+s.replaceAll('"','')+'"').join(' ');
    const command='$p=Start-Process -FilePath powershell.exe -ArgumentList '+quote(args)+' -Verb RunAs -WindowStyle Hidden -PassThru; $p.WaitForExit()';
    (async()=>{try{await execute('powershell.exe',['-NoProfile','-Command',command],{windowsHide:true});const h=JSON.parse(fs.readFileSync(result,'utf8').replace(/^\uFEFF/,''));if(h.error)throw new Error(h.error);await this.core.call('remote_host',this.hostFields(h));}catch(e){this.error=/^remote_[a-z_]+$/.test(e.message)?e.message:'remote_setup_failed';}finally{this.setting=false;if(fs.existsSync(result))fs.unlinkSync(result);}})();
    return true;
  }
  async revokeConsole(peer){
    const active=this.consoleHost.active;
    try{this.access?.remove(peer);}
    finally{if(active&&(peer===undefined||active.peer===peer))await this.consoleHost.stop();}
  }
  async configureConsole({peer,enabled}){
    if(!this.access||typeof enabled!=='boolean'||typeof peer!=='string'||!/^[0-9a-f]{64}$/.test(peer))throw Error('remote_not_allowed');
    if(!enabled){await this.revokeConsole(peer);return true;}
    if(this.enrolling||this.setting||this.suspended)throw Error('remote_busy');
    const epoch=this.access.epoch;
    const verify=async()=>{
      const status=await this.core.call('status'),r=await this.core.call('remote_status');
      const device=status.peers.find(p=>p.id===peer);
      if(!device||status.id!==this.access.host)throw Error('peer_missing');
      if(this.closed||this.access.epoch!==epoch||!this.consoleHost.ready||!this.consoleHost.allowed||
        this.consoleHost.setting||this.consoleHost.active||r.incoming.length||r.host?.pending?.length||
        (r.controller&&r.controller.state!=='ended'))throw Error('remote_busy');
      return device;
    };
    this.enrolling=true;
    try{
      await this.suspend(true);this.suspended=true;
      const device=await verify();
      if(!await this.access.confirm(device))return false;
      await verify();
      this.access.add(peer);
      return true;
    }finally{this.enrolling=false;}
  }
  async update(status){
    if(this.polling||this.closed)return;this.polling=true;
    try{
      const r=await this.core.call('remote_status'),c=r.controller;
      const access=this.access;
      const current=access?.observe(status,this.consoleHost.enabled);
      if(this.autoSession&&(!current||!access.has(this.autoSession.peer))&&this.consoleHost.active?.id===this.autoSession.id)
        await this.consoleHost.stop();
      if(!this.consoleHost.active)this.autoSession=null;
      const bindings=r.host?.pending||[];
      const now=this.consoleHost.active;
      if(now&&!r.incoming.some(s=>s.id===now.id&&s.interactive))await this.consoleHost.stop();
      const active=!!this.enrolling||!!(c&&c.state!=='ended')||r.incoming.some(s=>['waiting','approved'].includes(s.state))||bindings.length>0||this.setting===true;
      if(active!==this.suspended){await this.suspend(active);this.suspended=active;}
      for(const request of r.incoming)if(request.state==='waiting'&&!this.noticed.has(request.id)){
        this.noticed.add(request.id);
        const {id,peer}=request;
        if(current&&access.has(peer)&&!this.enrolling&&!this.setting&&this.consoleHost.ready&&
           request.interactive===true&&request.engine==='desktop-v1'&&r.incoming.length===1&&!bindings.length&&
           (!c||c.state==='ended')&&!this.consoleHost.active){
          try{
            this.error='';
            await this.consoleHost.accept(id,peer,()=>!this.closed&&access.has(peer));
            this.autoSession={id,peer};
            request.state='approved';
          }catch(e){
            this.error=e.message==='remote_expired'?'remote_expired':'remote_host_unavailable';
            await this.core.call('remote_end_desktop',{id}).catch(()=>{});
          }
        }else this.attention();
      }
      for(const binding of bindings)if(!this.noticed.has('host:'+binding.id)){this.noticed.add('host:'+binding.id);this.attention();}
      if((bindings.length>0)!==!!this.hostPrompt){this.hostPrompt=bindings.length>0;this.hold(this.hostPrompt);}
      if(c?.state==='ready'&&!this.engine.child&&!this.viewer.child&&!this.prompt&&!this.launching&&!this.blockLaunch){
        if(c.engine==='desktop-v1'){
          try{await this.viewer.start(c);}catch{
            this.error='remote_engine_failed';
            this.blockLaunch=true;
            await this.core.call('remote_stop').catch(()=>{});
          }
        }else{
          let saved=null;
          if(!this.retryLogins.has(c.peer)){
            try{saved=this.credentials.read(c.peer);}catch(e){this.error=e.message;}
          }
          if(saved){try{await this.launch(c,saved,false);}finally{saved.password='';}}
          else{this.prompt=true;this.hold(true);this.attention();}
        }
      }
      if(!c||c.state==='ended'){
        if(this.engine.child||this.viewer.child||this.prompt){await this.engine.stop();await this.viewer.stop();this.setPrompt(false);}
      }
      this.state={...r,console_available:this.consoleHost.available,console_enabled:this.consoleHost.enabled,username_hint:this.prompt?c?.username||'':'',platform:this.platform,engine_ready:this.engines().length>0,setting:this.setting===true||!!this.consoleHost.setting,credential:this.prompt===true,key_store:this.credentials.available(),error:this.error||r.host?.error||c?.error||'',controller:c?{peer:c.peer,state:this.engine.child||this.viewer.child?'active':c.state}:null};
      if(access)Object.assign(this.state,access.view());
      if(this.windowsMode)this.state.windows_modes=this.windowsMode;
    }finally{this.polling=false;}
  }
  setPrompt(value){if(this.prompt&&!value)this.hold(false);this.prompt=value;}
  async setupBoot(mode='Install',restoreRdp=false){
    if(this.platform!=='win32'||this.setting||(this.state.controller&&this.state.controller.state!=='ended')||this.state.incoming.some(s=>['waiting','approved'].includes(s.state)))throw new Error('remote_busy');
    this.setting=true;this.error='';try{await this.suspend(true);}catch(e){this.setting=false;throw e;}this.suspended=true;this.attention();
    (async()=>{try{await this.hostInstaller.apply(mode,restoreRdp);if(restoreRdp)await this.core.call('remote_host',{certificate:'',username:''});}catch(e){this.error=/^host_[a-z_]+$/.test(e.message)?e.message:'host_install_failed';}finally{this.setting=false;}})();return true;
  }
  async launch(tunnel,value,remember){
    this.launching=true;
    try{
      const v=validate(value);
      if(remember&&!this.credentials.available())throw new Error('key_store_unavailable');
      this.engine.start(tunnel,v);
      this.loginPeer=tunnel.peer;
      try{
        if(remember){
          this.credentials.save(tunnel.peer,v);
          this.retryLogins.delete(tunnel.peer);
        }
      }catch(e){await this.engine.stop();throw e;}
      this.setPrompt(false);
    }finally{this.launching=false;}
  }
  async action(action,fields){
    if(action==='remote_console_grant')return this.configureConsole(fields);
    if(action==='host_install')return this.setupBoot();
    if(action==='host_disable')return this.setupBoot('Disable');
    if(['host_bind','host_bind_confirm','host_bind_reject'].includes(action)){
      await this.suspend(true);this.suspended=true;this.error='';return this.core.call(action,{peer:fields.peer,id:fields.id});
    }

    if(action==='remote_desktop_setup'){
      this.error='';
      if(this.setting)throw Error('remote_busy');
      if(fields.enabled===false&&this.access)await this.revokeConsole();
      return this.consoleHost.set(fields.enabled);
    }
    if(action==='remote_end_desktop'){
      if(!this.consoleHost.active||this.consoleHost.active.id!==fields.id)throw Error('remote_expired');
      await this.consoleHost.stop();return true;
    }
    if(action==='remote_setup')return this.setup(fields.enabled!==false);
    if(action==='remote_connect'){
      const engines=this.engines();
      if(!engines.length)throw new Error('remote_engine_missing');
      if(fields.mode!==undefined){
        if(!this.windowsMode||!['rdp','desktop'].includes(fields.mode))throw Error('remote_not_allowed');
        const explicit=fields.mode+'-v1';
        if(!engines.includes(explicit))throw Error('remote_engine_missing');
        // An explicit choice must not silently switch to a different desktop.
        engines.splice(0,engines.length,explicit);
      }
      this.error='';this.blockLaunch=false;
      return this.core.call(action,{peer:fields.peer,engines});
    }
    if(action==='remote_login'){const r=await this.core.call('remote_status');if(!this.prompt||r.controller?.state!=='ready'||r.controller.engine==='desktop-v1')throw new Error('remote_expired');try{return await this.launch(r.controller,fields,fields.remember===true);}finally{fields.password='';}}
    if(action==='remote_stop'){this.blockLaunch=true;await this.engine.stop();await this.viewer.stop();this.setPrompt(false);return this.core.call(action);}
    if(action==='remote_forget'){this.credentials.forget(fields.peer);return true;}
    if(action==='remote_decide'){
      if(fields.accept===true){
        const request=this.state.incoming.find(s=>s.id===fields.id&&s.state==='waiting');
        if(request?.interactive){
          if(fields.remember===true)throw Error('remote_not_allowed');
          this.error='';
          await this.suspend(true);this.suspended=true;
          return this.consoleHost.accept(request.id,request.peer);
        }
        if(this.platform==='win32'){
          try{await execute('powershell.exe',['-NoProfile','-Command',"$session=(Get-Process -Id $PID).SessionId; $q=& quser.exe $session 2>$null; if(($q | Out-String) -match '\\bconsole\\b'){exit 0}else{exit 1}"],{windowsHide:true,timeout:10000});}catch{throw new Error('remote_local_required');}
        }else if(this.platform!=='linux'||!this.state.host_ready){
          throw new Error('remote_local_required');
        }
      }
      return this.core.call(action,{id:fields.id,accept:fields.accept===true,remember:fields.remember===true});
    }
    if(action==='remote_revoke')return this.core.call(action,{peer:fields.peer});
    throw new Error('unknown_action');
  }
  async close(){this.closed=true;await this.consoleHost.close();await this.engine.stop();await this.viewer.stop();await this.desktopHost.close();this.setPrompt(false);if(this.hostPrompt){this.hostPrompt=false;this.hold(false);}await this.core.call('remote_stop').catch(()=>{});}
}
module.exports={Remote};
