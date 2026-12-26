export function orderTodos<T extends {
  id: number
  createdAt: number
  done: boolean
  dueAt?: number | null
  dueDate?: string
}>(todos: T[], now: number, reminders: ReadonlyMap<number, { dueAt: number; pending?: boolean }>): T[]
