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
  // 顶栏显示授权范围内全部待办，仪表盘可按所选组织筛选。
  getTodos: (params?: { org_id?: number }, signal?: AbortSignal): Promise<AdminTodos> => request.get('/admin/todos', { params, signal }),
}
