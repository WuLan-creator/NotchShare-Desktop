import RFB from '@novnc/novnc';
import {initLogging} from 'novnc-logging';

initLogging('none');
// A dropped file must never become a Chromium navigation or reach the remote screen.
for(const type of ['dragenter','dragover','drop']){
  window.addEventListener(type,event=>{
    event.preventDefault();event.stopImmediatePropagation();
    if(event.dataTransfer)event.dataTransfer.dropEffect='none';
  },{capture:true,passive:false});
}
window.addEventListener('beforeinput',event=>{
  if(event.inputType==='insertFromDrop'){event.preventDefault();event.stopImmediatePropagation();}
},{capture:true});
const target=document.getElementById('screen'),status=document.getElementById('status');
document.getElementById('close').addEventListener('click',()=>window.close());
function connect(){
  const key=location.hash.slice(1);
  history.replaceState(null,'','/');
  if(!/^[0-9a-f]{64}$/.test(key)){status.textContent='此会话已失效';return;}
  const rfb=new RFB(target,'ws://'+location.host+'/stream',{wsProtocols:['binary','session.'+key]});
  rfb.scaleViewport=true;
  rfb.resizeSession=false;
  // Only in-window noVNC input. No clipboard integration, credential prompt or OS shortcuts.
  rfb.addEventListener('connect',()=>{status.textContent='已连接';});
  rfb.addEventListener('credentialsrequired',()=>{status.textContent='此会话不接受凭据';rfb.disconnect();});
  rfb.addEventListener('disconnect',()=>{status.textContent='会话已结束';});
  window.addEventListener('pagehide',()=>rfb.disconnect(),{once:true});
}
try{connect();}catch{status.textContent='无法打开桌面会话';}
