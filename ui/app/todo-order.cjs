'use strict'

// A date-only task remains upcoming through the end of its local day.
function deadline(todo) {
  if (Number.isFinite(todo.dueAt)) return todo.dueAt
  if (typeof todo.dueDate!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(todo.dueDate)) return
  const [year,month,day]=todo.dueDate.split('-').map(Number)
  const end=new Date(year,month-1,day,23,59,59,999)
  if (end.getFullYear()===year && end.getMonth()===month-1 && end.getDate()===day &&
      end.getTime()>=(todo.createdAt??todo.id)) return end.getTime()
}

// Both views sort a projection. Never reorder the shared storage snapshot.
function orderTodos(todos,now,reminders) {
  if (todos.length<2) return todos
  const rows=todos.map(todo=>{
    const created=todo.createdAt??todo.id
    if (todo.done) return {todo,group:3,time:-created,created}
    const due=deadline(todo)
    if (due!==undefined && due>now) {
      const reminder=reminders?.get(todo.id)
      const pending=reminder && reminder.pending!==false && reminder.dueAt===todo.dueAt
      return {todo,group:pending?0:1,time:due,created}
    }
    return {todo,group:2,time:-(due??created),created}
  })
  rows.sort((a,b)=>a.group-b.group || a.time-b.time || b.created-a.created || b.todo.id-a.todo.id)
  return rows.map(row=>row.todo)
}
module.exports={orderTodos}
