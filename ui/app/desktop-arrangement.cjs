'use strict';
const {createHash}=require('node:crypto');
const {valid,complete,normalize,LIMIT}=require('./screen-layout.mjs');

// Only opaque layout keys leave the local profile. A received arrangement must
// resolve exclusively to this computer and its own already paired peers.
const token=id=>createHash('sha256').update('notchshare-screen-v1/'+id).digest('hex');
const priority=p=>({win32:0,linux:1,darwin:2})[p]??3;
function ordered(status,settings,platform){
  const computers=[{id:status.id,system:{platform}},...status.peers].sort((a,b)=>
    priority(a.system?.platform)-priority(b.system?.platform)||a.id.localeCompare(b.id));
  const ids=computers.map(t=>t.id);
  const home=ids.indexOf(status.id),other=ids.indexOf(settings.peer);
  const legacy=platform!=='darwin'&&computers.find(v=>v.id===settings.peer)?.system?.platform!=='darwin'&&
    (settings.participants===undefined||settings.participants.includes(settings.peer));
  if(legacy&&other>=0 && (settings.side==='left'?other>home:other<home)){
    [ids[other],ids[home]]=[ids[home],ids[other]];
  }
  return ids.slice(0,LIMIT-1).includes(status.id)?ids.slice(0,LIMIT):
    [status.id,...ids.filter(id=>id!==status.id).slice(0,LIMIT-1)];
}
function serialize(board) {
  if(!board||!valid(board.screens)||board.screens.length<2)return;
  return {clock:board.clock,origin:token(board.origin),screens:board.screens.map(({id,x,y})=>({id:token(id),x,y}))};
}
function incoming(board,ids) {
  if(!board||!Number.isSafeInteger(board.clock)||board.clock<1||!valid(board.screens))return;
  const lookup=new Map(ids.map(id=>[token(id),id]));
  const origin=lookup.get(board.origin);
  const screens=board.screens.map(({id,x,y})=>({id:lookup.get(id),x,y}));
  if(origin&&valid(screens,ids))return {clock:board.clock,origin,screens:normalize(screens)};
}
function newer(candidate,current){
  return !!candidate&&(!current||candidate.clock>current.clock||
    candidate.clock===current.clock&&candidate.origin>current.origin);
}
function draft(status,settings,platform) {
  const ids=ordered(status,settings,platform);
  const current=status.peers.find(p=>p.id===settings.peer);
  const initial=platform!=='darwin'&&current&&current.system?.platform!=='darwin'?[current.id]:[];
  const participants=(settings.participants??initial).filter(id=>ids.includes(id)&&id!==status.id);
  let board=settings.board;
  if(settings.keyboard)for(const p of status.peers) {
    if(!p.online||p.path!=='direct'||!participants.includes(p.id)||!p.input?.enabled)continue;
    const other=incoming(p.input.board,ids);
    if(newer(other,board))board=other;
  }
  const screens=complete(board?.screens,ids);
  return {ids,participants,screens,board};
}
function arranged(status,settings,platform,{screens,participants}) {
  const current=draft(status,settings,platform);
  if(!valid(screens,current.ids)||screens.length<2||!Array.isArray(participants)||
    participants.length>LIMIT-1||new Set(participants).size!==participants.length||
    !participants.every(id=>current.ids.includes(id)&&id!==status.id))throw Error('invalid_request');
  // Merely adding a participant must not replace the layout it already
  // shares. An actual drag, on the other hand, supersedes that layout.
  const joined=draft(status,{...settings,participants},platform);
  const prior=newer(joined.board,current.board)?joined.board:current.board;
  const same=JSON.stringify(normalize(current.screens))===JSON.stringify(normalize(screens));
  const clock=Math.min(Number.MAX_SAFE_INTEGER,Math.max(Date.now(),(prior?.clock||0)+1));
  const board=same&&prior&&valid(prior.screens,current.ids)?prior:{clock,origin:status.id,screens:normalize(screens)};
  return {...settings,board,participants:[...participants]};
}
module.exports={draft,arranged,serialize,incoming,newer};
