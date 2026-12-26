/* Adapted from Quick Pill Island.jsx, MIT, Copyright (c) 2025 Piko Can Fly.
 * Upstream 0200e4924eae6bacdbcf4eed1d4a51bc7c1029af, lines 4160-4378.
 * Retains its spring and clipped single-surface model. The native rectangle
 * interpolation below is NotchShare's Windows/UOS adaptation. See LICENSE. */
'use strict';
const spring=Object.freeze({type:'spring',stiffness:380,damping:35,mass:.6});
const duration=480;
function progress(ms){
  if(ms<=0)return 0;if(ms>=duration)return 1;
  const {stiffness:k,damping:c,mass:m}=spring,t=ms/1000,d=Math.sqrt(c*c-4*m*k);
  const a=(-c+d)/(2*m),b=(-c-d)/(2*m);
  return Math.max(0,Math.min(1,1+(b*Math.exp(a*t)-a*Math.exp(b*t))/(a-b)));
}
function rectangle(from,to,p){return Object.fromEntries(['x','y','width','height'].map(k=>[k,Math.round(from[k]+(to[k]-from[k])*p)]));}
module.exports={spring,duration,progress,rectangle};
