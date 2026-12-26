'use strict';
const W=212,H=36;
const clamp=(v,end)=>Math.max(0,Math.min(Math.max(0,end),v));
const fraction=(v,d)=>d>0?clamp(v,d)/d:0;
function validPlace(p){
  return p===null||!!p&&typeof p==='object'&&!Array.isArray(p)&&
    Object.keys(p).length===3&&Number.isSafeInteger(p.display)&&
    [p.x,p.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1);
}
function dropped({x,y},display){
  const a=display.workArea;
  const top=y-a.y<=22;
  return {dock:top?'top':'floating',placement:{display:display.id,
    x:fraction(x-a.x,a.width-W),y:top?0:fraction(y-a.y,a.height-H)}};
}
function frame(area,{placement:p,dock,hover},expanded=false){
  const {x,y,width:w,height:h}=area;
  const width=Math.min(W,w),height=Math.min(hover&&expanded?66:H,h);
  const dx=w-width,dy=h-height;
  const left=dock==='left'?8:dock==='right'?dx-8:dx*(p?.x??.5);
  const top=dock==='top'?0:dock==='floating'?(h-H)*(p?.y??.22):dy/2;
  return {x:Math.round(x+clamp(left,dx)),y:Math.round(y+clamp(top,dy)),width,height};
}
function compactHidden({dock,autoHide,remoteActive},{moving,preview,offering}){
  return dock==='top'&&autoHide!==false&&!moving&&!preview&&!offering&&!remoteActive;
}
function received(before,after){
  return after.incoming>0&&after.incoming>(before?.incoming||0)||
    !!before&&after.received>0&&after.received>before.received;
}
module.exports={frame,dropped,validPlace,compactHidden,received};
