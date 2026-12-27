import request from './request'

export const taskAPI = {
  getList: (params?: any, signal?: AbortSignal) => request.get('/tasks', { params, signal }),

  getById: (id: number) => request.get(`/tasks/${id}`),

  create: (data: any) => request.post('/tasks', data),

  update: (id: number, data: any) => request.put(`/tasks/${id}`, data),

  delete: (id: number) => request.delete(`/tasks/${id}`),

  updateStatus: (id: number, status: 'draft' | 'active' | 'closed') =>
    request.put(`/tasks/${id}/status`, { status }),

  addContents: (id: number, content_ids: number[]) =>
    request.post(`/tasks/${id}/contents`, { content_ids }),

  removeContent: (id: number, content_id: number) =>
    request.delete(`/tasks/${id}/contents/${content_id}`),

  updateContentsOrder: (
    id: number,
    items: { content_id: number; sort_order: number }[]
  ) => request.put(`/tasks/${id}/contents/order`, { items }),

  getMyList: (params?: any) => request.get('/tasks/my/list', { params }),

  // Backward-compatible aliases
  publish: (id: number) =>
    request.put(`/tasks/${id}/status`, { status: 'active' }),

  getProgress: (id: number, orgId?: number, signal?: AbortSignal) =>
    request.get(`/records/task/${id}/summary`, { params: { org_id: orgId }, signal }),
}
