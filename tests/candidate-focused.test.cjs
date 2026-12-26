'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { FocusedDesktop } = require('../ui/app/focused-desktop.cjs');
function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'notch-focused-'));
  const area = {x:-1200,y:0,width:1200,height:800};
  let bounds = {x:-600,y:10,width:570,height:64}, cursor={x:-400,y:20}, clock=2000000000000, notices=0;
  const win={isDestroyed:()=>false,getBounds:()=>bounds,setBounds:b=>{bounds=b;},setPosition:(x,y)=>{bounds={...bounds,x,y};},setShape:()=>{},setIgnoreMouseEvents:()=>{},webContents:{setZoomFactor:()=>{}}};
  const screen={getPrimaryDisplay:()=>({workArea:area}),getDisplayNearestPoint:()=>({workArea:area}),getDisplayMatching:()=>({workArea:area}),getCursorScreenPoint:()=>cursor,on:()=>{},removeListener:()=>{}};
  const options={directory,window:win,screen,changed:()=>{},attention:()=>notices++,now:()=>clock};
  return {directory,options,advance:n=>clock+=n,notices:()=>notices,bounds:()=>bounds,position:b=>bounds={...bounds,...b},cleanup:()=>fs.rmSync(directory,{recursive:true,force:true})};
}
test('fired reminders await a user-selected time, survive restart, and stop when done',()=>{
  const f=fixture();let desktop=new FocusedDesktop(f.options);
  try {
    const dueAt=f.options.now()+1000;
    desktop.action('todo_add',{text:'check',dueAt});
    const id=desktop.todos[0].id;
    desktop.action('desktop_expand',{expanded:false});f.advance(1000);desktop.tick();
    assert.equal(f.notices(),1);assert.deepEqual(desktop.prompts,[id]);
    desktop.close();desktop=new FocusedDesktop(f.options);
    assert.deepEqual(desktop.prompts,[id]);
    f.advance(600000);desktop.tick();assert.equal(f.notices(),1);
    assert.throws(()=>desktop.action('todo_update',{id,operation:'later'}),/invalid_request/);
    assert.throws(()=>desktop.action('todo_update',{id,operation:'later',nextPrompt:f.options.now()-1}),/invalid_request/);
    const delay=17*60000;
    desktop.action('todo_update',{id,operation:'later',nextPrompt:f.options.now()+delay});
    assert.deepEqual(desktop.prompts,[]);assert.equal(desktop.todos[0].dueAt,dueAt);
    desktop.close();desktop=new FocusedDesktop(f.options);
    f.advance(delay-1);desktop.tick();assert.equal(f.notices(),1);
    f.advance(1);desktop.tick();assert.equal(f.notices(),2);
    desktop.action('todo_update',{id,operation:'done',done:true});
    f.advance(delay);desktop.tick();assert.equal(f.notices(),2);
    assert.deepEqual(desktop.prompts,[]);
  } finally {desktop.close();f.cleanup();}
});
test('existing task fields survive, corruption is not overwritten, docking stays on a negative-origin display',()=>{
  const f=fixture();fs.mkdirSync(path.join(f.directory,'eIsland_store'));
  const file=path.join(f.directory,'eIsland_store/todos.json');
  fs.writeFileSync(file,JSON.stringify([{id:1,text:'existing',done:false,priority:'P0',description:'detail',subTodos:[{id:2,text:'child',done:false}]}]));
  let desktop=new FocusedDesktop(f.options);
  try {
    desktop.action('todo_update',{id:1,operation:'schedule',dueAt:f.options.now()+1000});
    assert.equal(desktop.todos[0].description,'detail');assert.equal(desktop.todos[0].subTodos.length,1);
    desktop.action('desktop_drag',{active:true});f.position({x:-1190,y:700});desktop.action('desktop_drag',{active:false});
    assert.equal(desktop.position.side,'left');desktop.action('desktop_expand',{expanded:true});
    assert.equal(f.bounds().x,-1200);assert.ok(f.bounds().y+f.bounds().height<=800);
    desktop.close();desktop=new FocusedDesktop(f.options);assert.equal(desktop.position.side,'left');
    desktop.close();fs.writeFileSync(file,'bad');desktop=new FocusedDesktop(f.options);
    assert.throws(()=>desktop.action('todo_add',{text:'new'}));assert.equal(fs.readFileSync(file,'utf8'),'bad');
  } finally {desktop.close();f.cleanup();}
});

test('original todo editor preserves the main-process reminder deadline and existing details',()=>{
  const f=fixture();const desktop=new FocusedDesktop({...f.options,manageWindow:false});
  try {
    desktop.replaceTodos([{id:1,text:'original UI task',done:false,dueAt:f.options.now(),priority:'P1',subTodos:[{id:2,text:'child',done:false}]}]);
    const stale=JSON.parse(JSON.stringify(desktop.todos));desktop.tick();
    const delay=19*60000;
    desktop.action('todo_update',{id:1,operation:'later',nextPrompt:f.options.now()+delay});const wake=desktop.todos[0].nextPrompt;
    desktop.replaceTodos(stale.map(t=>({...t,description:'edited after notification'})));
    assert.equal(desktop.todos[0].nextPrompt,wake);assert.equal(desktop.todos[0].subTodos[0].text,'child');
    f.advance(delay-1);desktop.tick();assert.equal(f.notices(),1);
    f.advance(1);desktop.tick();assert.equal(f.notices(),2);
    assert.throws(()=>desktop.replaceTodos([{id:1,text:'invalid',done:false,dueAt:-1}]));
  } finally {desktop.close();f.cleanup();}
});

test('all five advance reminders fire once and leave the main todo and due reminder untouched', () => {
  const f = fixture();
  let desktop = new FocusedDesktop(f.options);
  const minute = 60_000;
  try {
    const dueAt = f.options.now() + 7 * 60 * minute;
    desktop.action('todo_add', {text:'planned', dueAt});
    const todoId = desktop.todos[0].id;
    const before = fs.readFileSync(desktop.todoFile,'utf8');
    for (const lead of [360,180,60,30,15]) {
      f.advance(dueAt - lead * minute - f.options.now() - 1);
      desktop.tick();
      assert.deepEqual(desktop.state().advanceReminders, []);
      f.advance(1);
      desktop.tick();
      const reminder = {id:todoId,dueAt,lead,text:'planned'};
      assert.deepEqual(desktop.state().advanceReminders, [reminder]);
      desktop.close();
      desktop = new FocusedDesktop(f.options);
      desktop.tick();
      assert.deepEqual(desktop.state().advanceReminders, [reminder]);
      desktop.action('todo_advance_ack', { entries: [{ ...reminder, lead: lead + 1 }] });
      assert.deepEqual(desktop.state().advanceReminders, [reminder]);
      desktop.action('todo_advance_ack', { entries: [reminder] });
      desktop.close();
      desktop = new FocusedDesktop(f.options);
      desktop.tick();
      assert.deepEqual(desktop.state().advanceReminders, []);
    }
    assert.equal(fs.readFileSync(desktop.todoFile,'utf8'),before);
    assert.equal(desktop.expanded,false);
    assert.equal(f.notices(),0);
    f.advance(15*minute);
    desktop.tick();
    assert.deepEqual(desktop.prompts,[todoId]);
    assert.equal(f.notices(),1);
    assert.deepEqual(desktop.state().advanceReminders, []);
  } finally { desktop.close(); f.cleanup(); }
});

test('advance reminders follow edited dates and skip completed, deleted and stale milestones', () => {
  const f = fixture();
  const desktop = new FocusedDesktop(f.options);
  const minute = 60_000;
  try {
    const dueAt = f.options.now()+30*minute+1000;
    for (const text of ['first','second','done','removed']) desktop.action('todo_add',{text,dueAt});
    const [first,second,done,removed] = desktop.todos;
    desktop.action('todo_update',{id:done.id,operation:'done',done:true});
    desktop.action('todo_update',{id:removed.id,operation:'remove'});
    f.advance(1000);
    desktop.tick();
    assert.deepEqual(desktop.state().advanceReminders.map(entry=>entry.id),[first.id,second.id]);
    const revised = f.options.now()+180*minute+2000;
    desktop.action('todo_update',{id:first.id,operation:'schedule',dueAt:revised});
    assert.deepEqual(desktop.state().advanceReminders.map(entry=>entry.id),[second.id]);
    f.advance(2000);
    desktop.tick();
    const revisedReminder = {id:first.id,dueAt:revised,lead:180,text:'first'};
    assert.deepEqual(desktop.state().advanceReminders.at(-1),revisedReminder);
    f.advance(revised-60*minute-f.options.now()+minute);
    desktop.tick();
    assert.deepEqual(desktop.state().advanceReminders.at(-1),revisedReminder);
  } finally { desktop.close(); f.cleanup(); }
});
