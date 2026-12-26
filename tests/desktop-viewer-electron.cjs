'use strict';
// Synthetic RFB 3.8 / None, only inside the fresh Electron test process.
const {app}=require('electron'),net=require('node:net'),path=require('node:path'),os=require('node:os');
const {once}=require('node:events');
const {DesktopViewer}=require('../ui/app/desktop-viewer.cjs');
const {DesktopSession,viewport}=require('../ui/app/desktop-session.cjs');
const profile=app.commandLine.getSwitchValue('user-data-dir');
if(!profile||path.dirname(profile)!==os.tmpdir()||!path.basename(profile).startsWith('notch-viewer-test-'))throw Error('isolated_profile_required');
app.setPath('userData',profile);app.on('window-all-closed',()=>{});
// Simulate a Retina screen without exposing a window or moving the OS pointer.
app.commandLine.appendSwitch('force-device-scale-factor','2');
app.commandLine.appendSwitch('touch-events','disabled');
app.on('browser-window-created',(_,win)=>{
  win.show=()=>{};
  win.webContents.setBackgroundThrottling(false);
});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function must(v,code){if(!v)throw Error(code);}
async function wait(fn,code){for(let i=0;i<150;i++){if(await fn())return;await sleep(40);}throw Error(code);}
app.whenReady().then(async()=>{
  const ticket=require('node:crypto').randomBytes(32);
  const size=viewport({width:2560,height:1440}),events=[];
  const frame=require('electron').nativeImage.createFromBitmap(
    Buffer.alloc(size.width*size.height*4,Buffer.from([80,130,170,255])),size).toJPEG(76);
  let consoleMode=false,host;
  let observed=-2;const peers=new Set();const server=net.createServer(s=>{
    peers.add(s);s.on('close',()=>peers.delete(s));s.on('error',()=>{});
    let phase=-1,buffer=Buffer.alloc(0);observed=phase;
    s.on('data',chunk=>{
      if(phase===4)return;buffer=Buffer.concat([buffer,chunk]);
      if(phase===-1){if(buffer.length<32)return;
        if(!buffer.subarray(0,32).equals(ticket)){s.destroy();return;}
        buffer=buffer.subarray(32);
        if(consoleMode){
          phase=4;
          host=new DesktopSession({socket:s,...size,capture:async()=>frame,
            apply:batch=>events.push(...batch),end(){}});
          if(buffer.length)host.feed(buffer);
          return;
        }
        phase=0;observed=0;s.write('RFB 003.008\n');}
      while(phase<3&&buffer.length>=(phase===0?12:1)){
        buffer=buffer.subarray(phase===0?12:1);
        if(phase===0)s.write(Buffer.from([1,1]));
        if(phase===1)s.write(Buffer.alloc(4));
        if(phase===2){
          // 4 x 3 pixels, true colour. Remote label must never replace local chrome.
          const name=Buffer.from('fixture'),init=Buffer.alloc(24);
          init.writeUInt16BE(4);init.writeUInt16BE(3,2);init.set([32,24,0,1,0,255,0,255,0,255,0,8,16],4);init.writeUInt32BE(name.length,20);
          s.write(Buffer.concat([init,name]));
        }
        phase++;observed=phase;
      }
      // RFB servers deliver the first frame in response to the client's update request.
      while(phase===3&&buffer.length>=4){
        const type=buffer[0],len=type===0?20:type===2?4+buffer.readUInt16BE(2)*4:type===3?10:0;
        if(!len||buffer.length<len)return;
        buffer=buffer.subarray(len);
        if(type===3){
          const frame=Buffer.alloc(16+48);frame[3]=1;frame.writeUInt16BE(4,8);frame.writeUInt16BE(3,10);
          for(let i=16;i<frame.length;i+=4)frame.set([17,93,201,0],i);
          s.write(frame);observed=phase=4;
        }
      }
    });
  });
  const exits=[],viewer=new DesktopViewer({onExit:r=>exits.push(r)});
  let code=1,step='startup';
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    await viewer.start({engine:'desktop-v1',port:server.address().port,local_ticket:ticket.toString('hex')});const w=viewer.child,wc=w.webContents,js=s=>wc.executeJavaScript(s);
    step='rfb_canvas';await wait(()=>js('(()=>{const c=document.querySelector("#screen canvas");return c?.width===4 && [...c.getContext("2d").getImageData(0,0,1,1).data].join()==="17,93,201,255"})()'),step);
    must(await js('!location.hash && typeof require==="undefined" && document.getElementById("status").textContent==="已连接"'),'private_page');
    step='scaling';const width=()=>js('document.querySelector("#screen canvas").getBoundingClientRect().width');
    const before=await width();w.setContentSize(500,360);await wait(async()=>await width()<before-10,step);
    step='file_drop';must(await js(`(()=>{const d=new DataTransfer();d.items.add(new File(["qa"],"qa.txt"));const c=document.querySelector("canvas");let delivered=0;
      for(const type of ["dragenter","dragover","drop"]){c.addEventListener(type,()=>delivered++,{once:true});const e=new DragEvent(type,{dataTransfer:d,bubbles:true,cancelable:true});
      if(c.dispatchEvent(e)||!e.defaultPrevented)return false;}return delivered===0 && location.pathname==="/"})()`),'file_drop');
    step='close';await js('setTimeout(()=>document.getElementById("close").click(),0);true');await wait(()=>viewer.child===null,step);
    await Promise.all([viewer.stop(),viewer.stop()]);await wait(()=>peers.size===0,'upstream_closed');
    must(exits.length===1&&exits[0]==='','exit_count');
    consoleMode=true;step='cursor_connect';
    // Some Windows test hosts report a touchscreen. Reproduce an ordinary
    // Mac trackpad in this private fixture, before noVNC selects its cursor.
    const capabilities=path.join(profile,'trackpad.cjs');
    require('node:fs').writeFileSync(capabilities,`
      require('electron').contextBridge.executeInMainWorld({func:()=>{
        Object.defineProperty(navigator,'maxTouchPoints',{value:0});
      }});
    `,{flag:'wx'});
    app.once('browser-window-created',(_,win)=>{
      win.webContents.session.registerPreloadScript({type:'frame',filePath:capabilities});
    });
    await viewer.start({engine:'desktop-v1',port:server.address().port,local_ticket:ticket.toString('hex')});
    const remote=viewer.child,run=code=>remote.webContents.executeJavaScript(code);
    must(!remote.isVisible(),'fixture_visible');
    step='local_cursor';
    // noVNC uses an OS cursor URI on Mac.
    const localCursor=()=>run(`(()=>{
      const c=document.querySelector('#screen canvas');
      return c?.width===1440&&c.height===810&&getComputedStyle(c).cursor.includes('data:image/png')&&
        Math.abs(c.getContext('2d').getImageData(2,2,1,1).data[1]-130)<8;
    })()`);
    await wait(()=>host?.rendered&&host.jpeg&&host.sentCursor&&localCursor(),step);
    must(await run(`(async()=>{
      const css=getComputedStyle(document.querySelector('#screen canvas')).cursor;
      const image=new Image();image.src=css.split('"')[1];await image.decode();
      return image.width===16&&image.height===20;
    })()`),'cursor_decode');
    for(const [width,height] of [[820,600],[440,530],[900,350]]){
      step='cursor_resize';
      remote.setContentSize(width,height);
      await wait(()=>run(`(()=>{
        const bounds=document.querySelector('#screen').getBoundingClientRect();
        const r=document.querySelector('#screen canvas').getBoundingClientRect();
        return window.devicePixelRatio===2&&Math.abs(innerWidth-${width})<=2&&Math.abs(innerHeight-${height})<=2&&
          Math.abs(r.width-Math.min(bounds.width,bounds.height*16/9))<=2;
      })()`),step);
      for(const fraction of [0,.25,.5,.75,1]){
        step='pointer_mapping';
        const n=events.length;
        const [x,y,w,h]=await run(`(()=>{
          const c=document.querySelector('#screen canvas'),r=c.getBoundingClientRect();
          const x=Math.round(r.x+(r.width-1)*${fraction}),y=Math.round(r.y+(r.height-1)*${1-fraction});
          c.dispatchEvent(new MouseEvent('mousemove',{clientX:x,clientY:y,bubbles:true}));
          return [x-r.x,y-r.y,r.width,r.height];
        })()`);
        await wait(()=>events.length>n,step);
        const e=events.at(-1);
        must(e.type==='move'&&Math.abs(e.x/65535*(w-1)-x)<1.5&&
          Math.abs(e.y/65535*(h-1)-y)<1.5,'pointer_mapping');
      }
    }
    must(await localCursor(),'cursor_after_resize');
    await viewer.stop();
    code=0;console.log('VIEWER_PASS');
  }catch(e){
    const state=await viewer.child?.webContents.executeJavaScript('({pixels:[...document.querySelectorAll("canvas")].map(c=>[c.width,c.height,[...c.getContext("2d").getImageData(0,0,1,1).data]]),tokenCleared:!location.hash,status:document.getElementById("status")?.textContent==="已连接"})').catch(()=>null);
    console.log('VIEWER_FAIL '+(/^[a-z_]+$/.test(e.message)?e.message:step)+' phase='+observed+' '+JSON.stringify(state));
  }
  finally{await viewer.stop();host?.stop();for(const p of peers)p.destroy();server.close();app.exit(code);}
});
