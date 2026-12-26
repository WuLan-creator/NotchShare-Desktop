// One logical desktop per computer. Points inside it use the existing 16-bit
// normalized KVM coordinates, so mixed DPI and Retina do not distort an edge.
export const WIDTH=160, HEIGHT=100, LIMIT=9, SIDES=['left','right','top','bottom'];
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const idOk=id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,96}$/.test(id);
const overlap=(a,b)=>Math.abs(a.x-b.x)<WIDTH && Math.abs(a.y-b.y)<HEIGHT;
function adjacent(a,b) {
  const dx=Math.abs(a.x-b.x),dy=Math.abs(a.y-b.y);
  return dx===WIDTH && dy<=HEIGHT-20 || dy===HEIGHT && dx<=WIDTH-20;
}

export function valid(screens, ids) {
  if(!Array.isArray(screens) || !screens.length || screens.length>LIMIT ||
     ids && (ids.length!==screens.length || new Set(ids).size!==ids.length))return false;
  for(const [index,tile] of screens.entries()){
    if(!tile||!idOk(tile.id)||ids&&!ids.includes(tile.id)||
       !Number.isSafeInteger(tile.x)||Math.abs(tile.x)>1600||
       !Number.isSafeInteger(tile.y)||Math.abs(tile.y)>1000||
       screens.slice(0,index).some(a=>a.id===tile.id||overlap(a,tile)))return false;
  }
  const seen=new Set([screens[0]]);
  for(const tile of seen)for(const other of screens)if(adjacent(tile,other))seen.add(other);
  return seen.size===screens.length;
}

export function row(ids) {
  return ids.map((id,i)=>({id,x:i*WIDTH,y:0}));
}

export function bounds(screens) {
  if(!screens.length)return {x:0,y:0,width:WIDTH,height:HEIGHT};
  const xs=screens.map(t=>t.x),ys=screens.map(t=>t.y),x=Math.min(...xs),y=Math.min(...ys);
  return {x,y,width:Math.max(...xs)-x+WIDTH,height:Math.max(...ys)-y+HEIGHT};
}

export function normalize(screens) {
  const {x,y}=bounds(screens);
  return screens.map(t=>({id:t.id,x:t.x-x,y:t.y-y}));
}

// Preserve all existing positions when a computer is added. Removing the link
// in a chain should leave a visible gap in availability until the user arranges
// the remaining screens, never silently move a different peer into its place.
export function complete(screens,ids) {
  if(!valid(screens))return row(ids);
  const present=screens.filter(t=>ids.includes(t.id));
  if(!valid(present))return row(ids);
  const result=normalize(present);
  for(const id of ids){
    if(result.some(t=>t.id===id))continue;
    const right=result.reduce((a,b)=>a.x>b.x?a:b);
    result.push({id,x:right.x+WIDTH,y:right.y});
  }
  return result;
}

export function snap(screens,id,x,y) {
  const start=screens.find(t=>t.id===id);
  if(!start||screens.length<2||!Number.isFinite(x)||!Number.isFinite(y))return screens;
  const others=screens.filter(t=>t!==start);
  // Drop a monitor on the middle of another to swap their places, including
  // the middle of a chain. No need to dismantle a connected layout first.
  const target=others.find(t=>Math.abs(t.x-x)<WIDTH*.38&&Math.abs(t.y-y)<HEIGHT*.38);
  if(target)return screens.map(t=>t===start?{...target,id}:t===target?{...start,id:target.id}:t);
  let nearest=screens, distance=Infinity;
  const tryAt=(left,top)=>{
    // Compare physical distances in the same logical units on both axes.
    const d=(x-left)**2+(y-top)**2;
    if(d>=distance)return;
    const candidate=screens.map(t=>t===start?{id,x:left,y:top}:t);
    if(valid(candidate)){nearest=candidate;distance=d;}
  };
  const offsets=(p,size)=>{
    const q=clamp(Math.round(p/10)*10,20-size,size-20);
    return [...new Set([Math.abs(q)<=10?0:q,0,20-size,size-20])];
  };
  for(const a of others){
    for(const dx of offsets(x-a.x,WIDTH)){
      tryAt(a.x+dx,a.y-HEIGHT);tryAt(a.x+dx,a.y+HEIGHT);
    }
    for(const dy of offsets(y-a.y,HEIGHT)){
      tryAt(a.x-WIDTH,a.y+dy);tryAt(a.x+WIDTH,a.y+dy);
    }
    // Resolves collisions against a third monitor at irregular offsets.
    for(const b of others)if(b!==a){
      for(const sx of [-1,1])for(const sy of [-1,1])tryAt(a.x+sx*WIDTH,b.y+sy*HEIGHT);
    }
  }
  return nearest;
}

export function step(screens,id,side) {
  const a=screens.find(t=>t.id===id);
  if(!a||!SIDES.includes(side))return screens;
  const dx=side==='left'?-1:side==='right'?1:0,dy=side==='top'?-1:side==='bottom'?1:0;
  const x=a.x+dx*WIDTH,y=a.y+dy*HEIGHT;
  const hit=screens.find(t=>t.id!==id&&Math.abs(t.x-x)<WIDTH*.5&&Math.abs(t.y-y)<HEIGHT*.5);
  if(hit)return snap(screens,id,hit.x,hit.y);
  const anchor=screens.filter(t=>t!==a).sort((u,v)=>
    (u.x-a.x)**2+(u.y-a.y)**2-((v.x-a.x)**2+(v.y-a.y)**2))[0];
  return anchor?snap(screens,id,anchor.x+dx*WIDTH,anchor.y+dy*HEIGHT):screens;
}

export function edges(screens,from,available) {
  const here=screens.find(t=>t.id===from);
  if(!here)return [];
  const result=[];
  for(const b of screens) {
    if(b===here||!available.includes(b.id)||!adjacent(here,b))continue;
    const dx=b.x-here.x, dy=b.y-here.y, horizontal=Math.abs(dx)===WIDTH;
    const side=horizontal?(dx>0?'right':'left'):(dy>0?'bottom':'top');
    const offset=horizontal?dy:dx,size=horizontal?HEIGHT:WIDTH;
    result.push({id:b.id,side,start:Math.max(0,offset/size),end:Math.min(1,1+offset/size),offset:offset/size});
  }
  return result;
}

export function cross(screens,from,available,side,point) {
  if(!SIDES.includes(side))return;
  const horizontal=side==='left'||side==='right';
  const at=(horizontal?point?.y:point?.x)??32768;
  if(!Number.isFinite(at)||at<0||at>65535)return;
  const t=at/65535;
  const dest=edges(screens,from,available).find(e=>e.side===side&&t>=e.start&&(t<e.end||t===1&&e.end===1));
  if(!dest)return;
  const along=clamp(Math.round((t-dest.offset)*65535),0,65535);
  const inward=side==='right'||side==='bottom'?0:65535;
  return {id:dest.id,side,point:horizontal?{x:inward,y:along}:{x:along,y:inward}};
}
