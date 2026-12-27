import request from './request'

export interface Member { id: number; username: string; real_name: string; role: string; status: string }

export const orgAPI = {
  members: (id: number, params: { page: number; page_size: number; keyword: string }) =>
    request.get<unknown, { items: Member[]; total: number; page: number }>(`/orgs/${id}/members`, { params }),

  transfer: (id: number, user: number, target: number) =>
    request.put(`/orgs/${id}/members/${user}`, { target_org_id: target }),

  getList: (params?: any) => request.get('/orgs', { params }),

  getTree: (signal?: AbortSignal) => request.get('/orgs/tree', { signal }),

  getById: (id: number) => request.get(`/orgs/${id}`),

  create: (data: any) => request.post('/orgs', data),

  update: (id: number, data: any) => request.put(`/orgs/${id}`, data),

  delete: (id: number) => request.delete(`/orgs/${id}`),

  getStatistics: (id: number) => request.get(`/orgs/${id}/statistics`),
}
