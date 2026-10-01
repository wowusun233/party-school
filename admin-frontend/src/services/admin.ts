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

/**
 * 注意这里的类型断言。
 *
 * services/request.ts 的响应拦截器返回的是 `response.data`（已解包），
 * 但 axios 的 `AxiosInstance` 类型签名仍然标着 `AxiosResponse<T>`，
 * 所以 `await request.get(...)` 在 TS 眼里是 AxiosResponse 而非业务数据。
 *
 * 这是全项目 80+ 处同类报错的同一个根因。彻底修需要在 request.ts 重新标注
 * 实例类型（会影响所有 services）。这里先用局部断言把新代码写干净，
 * 不给已经很多的同类错误再添两笔。
 */
export const adminAPI = {
  /** 顶栏铃铛的待办汇总（后端聚合，非前端拼装） */
  getTodos: () => request.get('/admin/todos') as unknown as Promise<AdminTodos>,
}
