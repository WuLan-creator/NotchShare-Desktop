'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const {Island,geometry}=require('../ui/app/island.cjs'),{Receive}=require('../ui/app/receive.cjs');
const {EventEmitter}=require('node:events');
const pages=['home','files','devices','server','settings'];
test('a double click while the offer is being checked opens one directory picker',async()=>{
  let unblock,dialogs=0;const gate=new Promise(resolve=>{unblock=resolve;});
  const receive=new Receive({
    core:{async call(){await gate;return {transfers:[{id:'offer',direction:'receive',state:'offered'}]};}},
    dialog:{async showOpenDialog(){dialogs++;return {canceled:true};}},
    window:()=>null,
  });
  const first=receive.accept('offer');
  await assert.rejects(receive.accept('offer'),/receive_choosing/);
  unblock();await first;assert.equal(dialogs,1);
});
const heights={home:244,files:380,devices:380,server:420,settings:380};

function harness(display={bounds:{x:0,y:0,width:1920,height:1080},workArea:{x:0,y:24,width:1920,height:1016}}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'notch-island-')),screen=new EventEmitter(),changed=[];
  let bounds,cursor={x:960,y:30},writes=0;
  screen.getPrimaryDisplay=()=>display;screen.getDisplayNearestPoint=()=>display;screen.getCursorScreenPoint=()=>cursor;
  const window={setBounds:value=>{bounds=value;writes++;},getBounds:()=>bounds,focus:()=>assert.fail('sizing must not activate the window'),show:()=>assert.fail('sizing must not show the window')};
  const island=new Island({window,screen,file:path.join(directory,'position.json'),changed:value=>changed.push(value),passive:true});
  return {island,screen,changed,get bounds(){return bounds;},get writes(){return writes;},cursor:value=>{cursor=value;},display:value=>{display=value;},close(){island.close();fs.rmSync(directory,{recursive:true,force:true});}};
}

test('all five pages and the compact pill fit scaled work areas and rotated negative origins',()=>{
  for(const [pixelsW,pixelsH] of [[1280,720],[1366,768],[1920,1080],[2560,1440],[3840,2160]])for(const scaleFactor of [1,1.25,1.5,1.75,2])for(const rotated of [false,true]){
    const width=Math.floor((rotated?pixelsH:pixelsW)/scaleFactor),height=Math.floor((rotated?pixelsW:pixelsH)/scaleFactor),bounds={x:-width,y:-height,width,height};
    const workArea={x:bounds.x+16,y:bounds.y+24,width:width-32,height:height-64},display={bounds,workArea,scaleFactor};
    for(const anchor of [{x:bounds.x+width/2,y:bounds.y},{x:bounds.x,y:bounds.y+height-45},{x:100000,y:100000}]){
      for(const page of pages)for(const expanded of [false,true]){
        const r=geometry(display,anchor,expanded,page);assert.ok(r.x>=workArea.x&&r.y>=workArea.y);assert.ok(r.x+r.width<=workArea.x+workArea.width&&r.y+r.height<=workArea.y+workArea.height);
        assert.equal(r.height,expanded?Math.min(heights[page],Math.floor(workArea.height*.7)):40,`${page}: ${pixelsW}x${pixelsH} at ${scaleFactor}`);assert.ok(r.width<=(expanded?440:210));
      }
    }
  }
});

test('panel size is independent of anchor height and DIP metrics are not scaled a second time',()=>{
  const display={bounds:{x:0,y:0,width:1024,height:640},workArea:{x:0,y:0,width:1024,height:592},scaleFactor:1};
  const top=geometry(display,{x:512,y:0},true),bottom=geometry(display,{x:512,y:580},true);assert.equal(top.height,bottom.height);assert.equal(top.width,bottom.width);assert.deepEqual(geometry({...display,scaleFactor:2},{x:512,y:0},true),top);
});

test('home defaults to 244 high with fixed 360 laptop and 440 desktop widths',()=>{
  const laptop={bounds:{x:0,y:0,width:1280,height:800},workArea:{x:0,y:0,width:1280,height:766},scaleFactor:2};
  const desktop={bounds:{x:0,y:0,width:2560,height:1440},workArea:{x:0,y:0,width:2560,height:1392},scaleFactor:1};
  const small=geometry(laptop,{x:640,y:0},true),large=geometry(desktop,{x:1280,y:0},true);
  assert.equal(large.width,440);assert.equal(small.width,360);assert.equal(small.height,244);assert.equal(large.height,244);
  for(const page of pages){assert.equal(geometry(desktop,{x:1280,y:0},true,page).height,heights[page]);assert.equal(geometry(laptop,{x:640,y:0},true,page).height,heights[page]);}
  assert.deepEqual(geometry(desktop,{x:1280,y:0},true),geometry(desktop,{x:1280,y:0},true,'home'));
});

test('narrow work areas shrink both presets, keep the 70 percent cap and fall back to valid display bounds',()=>{
  for(const width of [1,17,180,210,300,340])for(const height of [40,180,300,420]){
    const workArea={x:-400,y:-20,width,height},display={bounds:{x:-800,y:-100,width:800,height:600},workArea};
    for(const page of pages){const r=geometry(display,{x:10000,y:-10000},true,page);assert.ok(r.width>0&&r.width<=width);assert.ok(r.height>0&&r.height<=Math.floor(height*.7));assert.ok(r.height<=420);assert.equal(r.y,workArea.y);assert.ok(r.x>=workArea.x&&r.x+r.width<=workArea.x+width);}
    const compact=geometry(display,{x:0,y:0},false,'server');assert.equal(compact.width,Math.min(210,width));assert.equal(compact.height,40);
  }
  const bounds={x:-1920,y:-100,width:1920,height:1080},anchor={x:-1910,y:-100};
  for(const workArea of [undefined,{x:0,y:0,width:0,height:0},{x:0,y:0,width:300,height:0}])assert.deepEqual(geometry({bounds,workArea},anchor,true,'server'),geometry({bounds},anchor,true,'server'));
});

test('a top system bar never moves the expanded pill away from the hovering pointer',()=>{
  const display={bounds:{x:0,y:0,width:1366,height:768},workArea:{x:0,y:32,width:1366,height:688}};
  const compact=geometry(display,{x:683,y:0},false),expanded=geometry(display,{x:683,y:0},true);assert.equal(compact.y,32);assert.equal(expanded.y,compact.y);assert.ok(compact.y+10<expanded.y+expanded.height);
});

test('display metric and removal events refit a visible panel and listeners are removed on close',()=>{
  const h=harness();
  try{
    h.island.set(true);h.island.page('server');assert.equal(h.bounds.height,420);
    h.display({bounds:{x:0,y:0,width:960,height:600},workArea:{x:0,y:0,width:960,height:552}});h.screen.emit('display-metrics-changed');assert.equal(h.bounds.width,360);assert.equal(h.bounds.height,386);
    h.display({bounds:{x:-640,y:0,width:640,height:480},workArea:{x:-640,y:0,width:640,height:432}});h.screen.emit('display-removed');assert.ok(h.bounds.x>=-640&&h.bounds.x+h.bounds.width<=0);assert.equal(h.bounds.height,302);
    h.display({bounds:{x:0,y:0,width:2560,height:1440}});h.screen.emit('display-added');assert.equal(h.bounds.width,440);assert.equal(h.bounds.height,420);assert.deepEqual(h.changed,[true]);
    h.island.close();for(const event of ['display-metrics-changed','display-added','display-removed'])assert.equal(h.screen.listenerCount(event),0);
  }finally{h.close();}
});
test('island starts at actual display top and remains visible on another monitor',()=>{
  const d={bounds:{x:0,y:0,width:2560,height:1440}};assert.deepEqual(geometry(d,{x:1280,y:0},false),{x:1175,y:0,width:210,height:40});
  const r=geometry({bounds:{x:-1920,y:-100,width:1920,height:1080}},{x:-1910,y:-100},true);assert.equal(r.x,-1912);assert.equal(r.y,-100);assert.equal(r.width,440);assert.equal(r.height,244);
});

test('page whitelist rejects untrusted values without resizing, activating or changing state',()=>{
  const h=harness();
  try{
    h.island.set(true,true);assert.equal(h.island.page('server'),true);h.island.hold(true);
    const before={bounds:h.bounds,anchor:{...h.island.anchor},writes:h.writes};
    for(const page of [undefined,null,'','Home',' files','files ','constructor','toString','__proto__',{},['home'],new String('home'),244,NaN,true,Symbol('home')]){
      assert.equal(h.island.page(page),false);assert.deepEqual(h.bounds,before.bounds);assert.deepEqual(h.island.anchor,before.anchor);assert.equal(h.writes,before.writes);
      assert.equal(h.island.expanded,true);assert.equal(h.island.sticky,true);assert.equal(h.island.holds,1);assert.deepEqual(h.changed,[true]);
    }
    assert.equal(h.island.page('server'),true);assert.equal(h.writes,before.writes);
  }finally{h.close();}
});

test('selecting a page only changes size and never expands a compact pill or releases a hold',()=>{
  const h=harness();
  try{
    const compact={...h.bounds};assert.equal(h.island.page('files'),true);assert.deepEqual(h.bounds,compact);assert.equal(h.island.expanded,false);assert.deepEqual(h.changed,[]);
    h.island.set(true,true);assert.equal(h.bounds.height,380);h.island.hold(true);
    const anchor={...h.island.anchor};
    for(const page of pages){assert.equal(h.island.page(page),true);assert.equal(h.bounds.height,heights[page]);assert.equal(h.island.expanded,true);assert.equal(h.island.sticky,true);assert.equal(h.island.holds,1);assert.deepEqual(h.island.anchor,anchor);}
    h.cursor({x:0,y:900});h.island.hover();h.island.leaveAt-=300;h.island.hover();assert.equal(h.island.expanded,true);
    h.island.hold(false);h.island.set(false);assert.equal(h.bounds.height,40);h.island.set(true);assert.equal(h.bounds.height,244);assert.deepEqual(h.changed,[true,false,true]);
    h.island.set(false);h.island.page('server');h.island.set(false);h.island.set(true);assert.equal(h.bounds.height,244,'an explicit collapse resets even an already compact pill');
  }finally{h.close();}
});

test('page changes during a drag preserve cursor offsets, collapse guard and saved placement',()=>{
  const h=harness();
  try{
    h.island.set(true);h.island.drag(true);const dragAnchor={...h.island.dragAnchor},dragCursor={...h.island.dragCursor};
    h.island.page('server');h.island.set(false);assert.equal(h.island.dragging,true);assert.equal(h.island.expanded,true);assert.deepEqual(h.island.dragAnchor,dragAnchor);assert.deepEqual(h.island.dragCursor,dragCursor);
    h.cursor({x:1060,y:100});h.island.hover();assert.deepEqual(h.island.anchor,{x:dragAnchor.x+100,y:dragAnchor.y+70});assert.equal(h.bounds.height,420);
    h.island.page('home');assert.equal(h.bounds.height,244);h.cursor({x:1080,y:110});h.island.hover();assert.deepEqual(h.island.anchor,{x:dragAnchor.x+120,y:dragAnchor.y+80});
    h.island.drag(false);const saved=JSON.parse(fs.readFileSync(h.island.file,'utf8'));assert.deepEqual(saved,{x:h.bounds.x+h.bounds.width/2,y:h.bounds.y});assert.equal(h.island.dragging,false);assert.deepEqual(h.changed,[true]);
  }finally{h.close();}
});

test('ordinary hover after leaving a functional page reopens the short home panel',()=>{
  const h=harness();
  try{
    h.island.hover();h.island.enterAt-=100;h.island.hover();h.island.page('server');assert.equal(h.bounds.height,420);
    h.cursor({x:0,y:900});h.island.hover();h.island.leaveAt-=300;h.island.hover();assert.equal(h.island.expanded,false);assert.equal(h.bounds.height,40);
    h.cursor({x:h.bounds.x+10,y:h.bounds.y+10});h.island.hover();h.island.enterAt-=100;h.island.hover();assert.equal(h.bounds.height,244);assert.deepEqual(h.changed,[true,false,true]);
  }finally{h.close();}
});
test('hover opens without click, leaves collapse, drag stores new anchor',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'notch-island-'));const display={bounds:{x:0,y:0,width:1920,height:1080}};let pos={x:960,y:10},r;const changed=[];
  const i=new Island({window:{setBounds:v=>{r=v;},getBounds:()=>r},screen:{getPrimaryDisplay:()=>display,getDisplayNearestPoint:()=>display,getCursorScreenPoint:()=>pos},file:path.join(dir,'position.json'),changed:v=>changed.push(v),passive:true});
  try{i.hover();i.enterAt-=100;i.hover();assert.equal(i.expanded,true);pos={x:0,y:900};i.hover();i.leaveAt-=300;i.hover();assert.equal(i.expanded,false);i.drag(true);pos={x:200,y:850};i.hover();i.drag(false);const saved=JSON.parse(fs.readFileSync(i.file));assert.equal(saved.x,1160);assert.ok(saved.y>=0);assert.deepEqual(changed,[true,false]);}finally{i.close();fs.rmSync(dir,{recursive:true});}
});
test('receiver cancel leaves offer pending; acceptance passes chosen directory and opens only new completion',async()=>{
  const calls=[],opened=[],holds=[];let canceled=true;
  const transfer={id:'generated',direction:'receive',state:'offered'};
  const r=new Receive({core:{async call(a,f){calls.push([a,f]);return a==='status'?{transfers:[transfer]}:{};}},dialog:{async showOpenDialog(){return {canceled,filePaths:['D:/selected-by-user']};}},shell:{async openPath(p){opened.push(p);return '';}},window:()=>null,hold:v=>holds.push(v)});
  assert.deepEqual(await r.accept('generated'),{cancelled:true});assert.equal(calls.some(c=>c[0]==='decide'),false);
  canceled=false;await r.accept('generated');assert.deepEqual(calls.find(c=>c[0]==='decide')[1],{id:'generated',accept:true,destination:'D:/selected-by-user'});assert.deepEqual(holds,[true,false,true,false]);
  transfer.state='completed';transfer.destination='D:/selected-by-user';await r.opened([transfer]);await r.opened([transfer]);assert.deepEqual(opened,['D:/selected-by-user']);
  const historical={...transfer,id:'historical'};r.seed([historical]);await r.opened([historical]);assert.equal(opened.length,1);
});
