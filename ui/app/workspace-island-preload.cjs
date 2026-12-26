'use strict';
const {ipcRenderer,webUtils}=require('electron');
let current;
const draw=()=>{
  const button=document.getElementById('show');
  if(!current||!button)return;
  document.getElementById('title').textContent=current.text;
  document.getElementById('sub').textContent=current.sub;
  button.setAttribute('aria-label',current.name);
  button.classList.toggle('offering',!!current.offering);
  document.body.style.setProperty('--led',current.color);
};
ipcRenderer.on('workspace:summary',(_e,value)=>{current=value;draw();});
window.addEventListener('DOMContentLoaded',()=>{
  draw();
  const send=(event,data)=>ipcRenderer.send('workspace:island',event,data);
  const button=document.getElementById('show');
  const point=e=>({x:e.screenX,y:e.screenY});
  let grab=null;
  button.addEventListener('pointerdown',e=>{
    if(!e.isPrimary||e.button!==0)return;
    e.preventDefault();button.setPointerCapture(e.pointerId);
    grab={...point(e),moving:false,id:e.pointerId};send('grab',point(e));
  });
  button.addEventListener('pointermove',e=>{
    if(!grab||grab.id!==e.pointerId)return;
    if(Math.hypot(e.screenX-grab.x,e.screenY-grab.y)>4)grab.moving=true;
    if(grab.moving)send('move',point(e));
  });
  const cancel=()=>{if(grab)send('cancel');grab=null;};
  button.addEventListener('lostpointercapture',cancel);
  button.addEventListener('pointercancel',cancel);
  button.addEventListener('pointerup',e=>{
    if(!grab||grab.id!==e.pointerId)return;
    const moved=grab.moving;grab=null;
    if(moved)send('place',point(e));
    else{send('cancel');send('show');}
  });
  button.onclick=e=>{if(e.detail===0)send('show');};
  document.body.onmouseenter=()=>{if(!grab)send('expand');};
  document.body.onmouseleave=()=>{if(!grab)send('shrink');};
  window.addEventListener('dragenter',e=>{if(e.dataTransfer.types.includes('Files'))send('offer');});
  window.addEventListener('dragleave',e=>{if(!e.relatedTarget)send('leave');});
  window.addEventListener('dragover',e=>{e.preventDefault();e.dataTransfer.dropEffect='copy';});
  window.addEventListener('drop',e=>{
    e.preventDefault();send('leave');
    const files=Array.from(e.dataTransfer.files);
    if(files.length&&files.length<=64)send('drop',files.map(f=>webUtils.getPathForFile(f)));
  });
});
