'use strict'
const fs = require('node:fs')
const path = require('node:path')
const {atomic} = require('../../updater/common.cjs')
const {orderTodos} = require('../todo-order.cjs')

const invalid = () => { throw Error('invalid_request') }
const timestamp = n => Number.isSafeInteger(n) && n>=0 && n<=8640000000000000
const legacyId = id => typeof id==='string' && /^[a-z0-9-]{1,100}$/i.test(id)

function createTodoBridge({desktop,copyText}) {
  const receipt=path.join(path.dirname(desktop.todoFile),'island-import-ids-v1.json')
  let revision=0, previous, previousAdvance, current
  function snapshot() {
    if (desktop.storageInvalid) throw Error('desktop_storage_failed')
    // Acknowledging an advance reminder replaces its map without editing the task.
    if (previous!==desktop.todos || previousAdvance!==desktop.advanceSent) {
      const prompts=new Set(desktop.prompts)
      const ordered=orderTodos(desktop.todos,desktop.now(),desktop.advanceSent)
      const rows=ordered.map(({id,text,done,dueAt,nextPrompt})=>({
        id:String(id), text, done, dueAt:dueAt||0, nextPrompt:nextPrompt??dueAt??0,
        alert:prompts.has(id)
      }))
      previous=desktop.todos
      previousAdvance=desktop.advanceSent
      current={rows,revision:++revision}
    }
    return current
  }
  function migrate(rows) {
    if (!Array.isArray(rows) || rows.length>1000 || JSON.stringify(rows).length>2000000) invalid()
    if (!rows.length) return
    let saved=[]
    try {
      saved=JSON.parse(fs.readFileSync(receipt,'utf8'))
      if (!Array.isArray(saved) || !saved.every(legacyId)) throw Error()
    } catch(e) { if (e.code!=='ENOENT') throw Error('desktop_storage_failed') }
    const seen=new Set(saved), ids=new Set()
    const now=desktop.now()
    const next=[...desktop.todos]
    // If an earlier import saved the todos but could not write its receipt,
    // recover their original IDs from the same successful write.
    for (const task of next) if (legacyId(task.legacyIslandId)) seen.add(task.legacyIslandId)
    let serial=Math.max(now,...next.map(t=>t.id+1))
    for (const task of rows) {
      const {id,text,done,dueAt,nextPrompt}=task||{}
      if (!legacyId(id) || ids.has(id) || typeof text!=='string' || !text.trim() || text.length>2000 ||
          typeof done!=='boolean' || !timestamp(dueAt) || !timestamp(nextPrompt) ||
          nextPrompt<dueAt || (!dueAt && nextPrompt)) invalid()
      ids.add(id)
      if (seen.has(id)) continue
      if (!Number.isSafeInteger(serial)) invalid()
      next.push({id:serial++,legacyIslandId:id,text,done,createdAt:now,dueAt:dueAt||null,
        nextPrompt:nextPrompt>now?nextPrompt:null,subTodos:[]})
      seen.add(id)
    }
    if (next.length>1000 || JSON.stringify(next).length>2000000) invalid()
    if (next.length!==desktop.todos.length) desktop.saveTodos(next)
    if (seen.size!==saved.length) {
      try { atomic(receipt,[...seen]) } catch { throw Error('desktop_storage_failed') }
    }
  }
  async function invoke(action,a,b) {
    if (desktop.storageInvalid) throw Error('desktop_storage_failed')
    if (action==='todo-read') return snapshot()
    if (action==='todo-migrate') migrate(a)
    else if (action==='todo-add') {
      if (!timestamp(b)) invalid()
      desktop.action('todo_add',{text:a,dueAt:b})
    } else {
      if (typeof a!=='string' || !/^(0|[1-9]\d*)$/.test(a) || !Number.isSafeInteger(Number(a))) invalid()
      const id=Number(a), task=desktop.todos.find(t=>t.id===id)
      if (!task) invalid()
      if (action==='todo-copy') {
        const note=typeof task.description==='string'?task.description.trim():''
        await copyText(task.text+(note?'\n'+note:''))
        return true
      }
      if (action!=='todo-update') invalid()
      if (b==='finish'||b==='undo') desktop.action('todo_update',{id,operation:'done',done:b==='finish'})
      else if (b==='later') desktop.action('todo_update',{id,operation:'later',nextPrompt:desktop.now()+600000})
      else if (b==='remove' && task.done) desktop.action('todo_update',{id,operation:'remove'})
      else invalid()
    }
    return snapshot()
  }
  return {snapshot,invoke}
}
module.exports={createTodoBridge}
