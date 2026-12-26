'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {FocusedDesktop}=require('../ui/app/focused-desktop.cjs')
const {createTodoBridge}=require('../ui/app/island-studio/todo-bridge.cjs')

function setup(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'notch-todos-'))
  const ctx={now:1700000000000,updates:[],copies:[]}
  ctx.start=()=>{
    ctx.desktop?.close()
    ctx.desktop=new FocusedDesktop({directory,screen:new EventEmitter(),manageWindow:false,now:()=>ctx.now,
      changed:()=>ctx.updates.push(ctx.bridge.snapshot()),attention:()=>{}})
    ctx.bridge=createTodoBridge({desktop:ctx.desktop,copyText:v=>ctx.copies.push(v)})
  }
  ctx.call=(...args)=>ctx.bridge.invoke(...args)
  ctx.start()
  t.after(()=>{ctx.desktop.close();fs.rmSync(directory,{recursive:true,force:true})})
  return ctx
}
test('desktop changes push the same rows to the island without publishing notes',async t=>{
  const c=setup(t)
  const a=await c.call('todo-read')
  c.desktop.replaceTodos([{id:7,text:'A',description:'Full\nNote',priority:'P0',subTodos:[{id:8}],dueAt:c.now+5000,done:false}])
  const b=c.updates.at(-1)
  assert.ok(b.revision>a.revision)
  assert.equal(b.rows[0].id,'7')
  assert.equal('description' in b.rows[0],false)
  assert.equal(b,await c.call('todo-read'))
  assert.deepEqual(c.copies,[])
  assert.equal(await c.call('todo-copy','7'),true)
  assert.deepEqual(c.copies,['A\nFull\nNote'])
  const old=c.desktop.todos[0]
  await c.call('todo-update','7','finish')
  assert.deepEqual(c.desktop.todos[0],{...old,done:true})
  await c.call('todo-update','7','undo')
  assert.deepEqual(c.desktop.todos[0],old)
})
test('the island opens on upcoming work, with recent overdue, undated and completed rows below',async t=>{
  const c=setup(t), day=86400000
  const row=(id,dueAt,done=false)=>({id,text:String(id),done,createdAt:c.now-(400-id)*day,dueAt})
  const today=new Date(c.now)
  const date=[today.getFullYear(), String(today.getMonth()+1).padStart(2,'0'), String(today.getDate()).padStart(2,'0')].join('-')
  const rows=[...Array.from({length:365},(_,i)=>row(i,c.now-day*(365-i),true)),
    row(366,c.now+30*day),row(367,c.now-day),row(368,c.now+day),row(369,c.now-7*day),
    {...row(370,null),dueDate:date},row(399,null),row(400,null)]
  c.desktop.saveTodos(rows)
  const ids=()=>c.bridge.snapshot().rows.map(t=>Number(t.id))
  assert.deepEqual(ids().slice(0,9),[370,368,366,400,399,367,369,364,363])
  assert.deepEqual(c.desktop.todos.map(t=>t.id),rows.map(t=>t.id))
  c.start()
  assert.deepEqual(ids().slice(0,3),[370,368,366])
  await c.call('todo-update','368','finish')
  assert.deepEqual(ids().slice(0,3),[370,366,400])
})
test('advance and acknowledgement alone refresh the cached row order',async t=>{
  const c=setup(t)
  const rows=[1,2].map(id=>({id,text:String(id),createdAt:c.now,done:false,dueAt:c.now+id*60000}))
  c.desktop.saveTodos(rows)
  const first=c.bridge.snapshot()
  const entry={id:2,dueAt:rows[1].dueAt,lead:5,pending:true}
  c.desktop.saveAdvance(new Map([[2,entry]]))
  const raised=c.bridge.snapshot()
  assert.ok(raised.revision>first.revision)
  assert.equal(raised.rows[0].id,'2')
  assert.equal(c.bridge.snapshot(),raised)
  c.desktop.action('todo_advance_ack',{entries:[entry]})
  assert.equal(c.bridge.snapshot().rows[0].id,'1')
})
test('one clock, ten minute snooze, restart, complete and remove',async t=>{
  const c=setup(t)
  const due=c.now+1234
  const {rows:[item]}=await c.call('todo-add','Hello',due)
  assert.equal(c.desktop.todos[0].dueAt,due)
  c.now=due
  c.desktop.tick()
  assert.equal(c.updates.at(-1).rows[0].alert,true)
  const wait=await c.call('todo-update',item.id,'later')
  assert.equal(wait.rows[0].alert,false)
  assert.equal(c.desktop.todos[0].nextPrompt,due+600000)
  c.start()
  c.now=due+599999
  c.desktop.tick()
  assert.deepEqual(c.desktop.prompts,[])
  c.now++
  c.desktop.tick()
  assert.equal(c.updates.at(-1).rows[0].alert,true)
  await c.call('todo-update',item.id,'finish')
  assert.deepEqual(c.desktop.prompts,[])
  await c.call('todo-update',item.id,'remove')
  c.start()
  assert.deepEqual(c.desktop.todos,[])
})
test('legacy import preserves existing data, including same titles, and never resurrects deleted items',async t=>{
  const c=setup(t)
  await c.call('todo-add','Same',0)
  const orig=c.desktop.todos[0]
  const rows=[{id:'abc-1',text:'Same',dueAt:c.now-1,nextPrompt:c.now-1,done:false},
    {id:'abc-2',text:'Later',dueAt:c.now-1,nextPrompt:c.now+12345,done:true}]
  const first=await c.call('todo-migrate',rows)
  assert.deepEqual(c.desktop.todos[0],orig)
  assert.equal(first.rows.length,3)
  const id=String(c.desktop.todos.find(t=>t.legacyIslandId==='abc-1').id)
  assert.equal(first.rows.find(t=>t.id===id).alert,true)
  assert.equal((await c.call('todo-migrate',rows)).rows.length,3)
  await c.call('todo-update',id,'finish')
  await c.call('todo-update',id,'remove')
  c.start()
  assert.equal((await c.call('todo-migrate',rows)).rows.length,2)
})
test('invalid requests do not write partial tasks or copy another item',async t=>{
  const c=setup(t)
  await c.call('todo-add','Keep',0)
  const id=String(c.desktop.todos[0].id)
  const initial=await c.call('todo-read')
  const row={id:'a',text:'one',dueAt:0,nextPrompt:0,done:false}
  for (const args of [['todo-migrate',[row,{}]],['todo-migrate',[row,row]],['todo-copy','0'+id],
    ['todo-add','',0],['todo-add','no',-1],['todo-add','bad',null],['todo-update',id,'remove'],
    ['todo-update',id,'later'],['todo-update',id,'unknown'],['todo-delete',id]]) {
    await assert.rejects(c.call(...args),/invalid_request/)
  }
  assert.equal(initial,await c.call('todo-read'))
  assert.deepEqual(c.copies,[])
})
test('unreadable desktop data fails closed',async t=>{
  const c=setup(t)
  await c.call('todo-add','Keep',0)
  fs.writeFileSync(c.desktop.todoFile,'!')
  c.start()
  await assert.rejects(c.call('todo-read'),/desktop_storage_failed/)
  await assert.rejects(c.call('todo-add','new',0),/desktop_storage_failed/)
  assert.equal(fs.readFileSync(c.desktop.todoFile,'utf8'),'!')
})
test('old desktop edits neither lose new items nor undo completion, snooze or removal',async t=>{
  const c=setup(t)
  c.desktop.replaceTodos([{id:1,text:'One',done:false,dueAt:c.now-1},{id:2,text:'Two',done:true},
    {id:3,text:'Three',done:false}])
  const before=structuredClone(c.desktop.todos)
  c.desktop.tick()
  await c.call('todo-update','1','later')
  await c.call('todo-update','2','remove')
  await c.call('todo-update','3','finish')
  await c.call('todo-add','New',0)
  c.desktop.replaceTodos({kind:'todo-edit-v1',before,after:before.map(t=>({...t,description:'note'}))})
  assert.deepEqual(c.desktop.todos.map(x=>x.text),['One','Three','New'])
  assert.equal(c.desktop.todos[0].nextPrompt,c.now+600000)
  assert.equal(c.desktop.todos[1].done,true)
  assert.equal(c.desktop.todos[1].description,'note')
  c.desktop.replaceTodos({kind:'todo-edit-v1',before,after:before.slice(1)})
  assert.deepEqual(c.desktop.todos.map(x=>x.text),['Three','New'])
})
