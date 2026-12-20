import request from './request'

export interface AdminTodoItem {
  type: string
  title: string
  hint: string
  count: number
  route: string
}

export interface AdminTodos {
  total: number
  items: AdminTodoItem[]
}

export const adminAPI = {
  // 由服务端按当前身份限定范围，不传入组织筛选。
  getTodos: (_scope?: unknown, signal?: AbortSignal): Promise<AdminTodos> => request.get('/admin/todos', { signal }),
}
