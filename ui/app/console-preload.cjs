'use strict';
// This isolated world has no IPC bridge to page scripts. Only the local
// one-session banner receives a video stream, never audio or credentials.
const {ipcRenderer}=require('electron');
const tell=(state,pixels)=>ipcRenderer.send('console:signal',state,pixels);
let video,stream,canvas,ctx,closed=false,working=false;
function stop(reason){
  if(closed)return;
  closed=true;
  stream?.getTracks().forEach(track=>track.stop());
  if(video)video.srcObject=null;
  if(canvas)canvas.width=canvas.height=0;
  tell(reason);
}
window.addEventListener('beforeunload',()=>stop('stop'));
ipcRenderer.once('console:start',async(_event,{width,height,lang})=>{
  if(closed||video)return;
  const labels=lang==='zh'?['NotchShare 正在共享主屏','停止共享']:['NotchShare is sharing this screen','Stop sharing'];
  document.documentElement.lang=lang;
  document.querySelector('span').textContent=labels[0];
  const button=document.querySelector('button');
  button.textContent=labels[1];
  button.addEventListener('click',()=>stop('stop'));
  try{
    video=document.createElement('video');
    video.muted=true;
    stream=await navigator.mediaDevices.getDisplayMedia({audio:false,
      video:{frameRate:{ideal:12,max:15},width:{max:1440},height:{max:900}}});
    if(closed){stream.getTracks().forEach(t=>t.stop());return;}
    const [track]=stream.getVideoTracks();
    track.addEventListener('ended',()=>stop('stop'));
    video.srcObject=stream;
    await video.play();
    if(closed)return;
    canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
    if(!ctx||!video.videoWidth||!video.videoHeight)throw Error();
    tell('ready');
  }catch(e){stop(e.name==='InvalidStateError'?'inactive':'denied');}
});
let localCursor=false;
ipcRenderer.on('console:frame',async(_event,jpeg,clientCursor=false)=>{
  if(closed||working||!ctx)return;
  working=true;
  try{
    // Keep the original display grant and its live stop control. When the
    // Windows source supplies cursor-free pixels, throttle the preview track.
    const track=stream.getVideoTracks()[0];
    if(!track||track.readyState!=='live'||!track.enabled||track.muted)return stop('inactive');
    if(localCursor!==clientCursor){
      localCursor=clientCursor;
      try{
        await track.applyConstraints({frameRate:clientCursor?{max:1}:{ideal:12,max:15},
          width:{max:clientCursor?320:1440},height:{max:clientCursor?200:900}});
      }catch{/* Older engines may retain the original track constraints. */}
      if(closed)return;
    }
    if(clientCursor){
      if(track.readyState!=='live'||!track.enabled||track.muted)return stop('inactive');
      tell('native');return;
    }
    ctx.drawImage(video,0,0,canvas.width,canvas.height);
    const data=jpeg?await new Promise((resolve,reject)=>{
      canvas.toBlob(blob=>blob?resolve(blob.arrayBuffer()):reject(Error()),'image/jpeg',0.76);
    }):ctx.getImageData(0,0,canvas.width,canvas.height).data.buffer;
    if(!closed)tell('frame',data);
  }catch{stop('failed');}finally{working=false;}
});
