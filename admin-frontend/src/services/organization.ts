import request from './request'

export const orgAPI = {
  getList: (params?: any) => request.get('/orgs', { params }),

  getTree: () => request.get('/orgs/tree'),

  getById: (id: number) => request.get(`/orgs/${id}`),

  create: (data: any) => request.post('/orgs', data),

  update: (id: number, data: any) => request.put(`/orgs/${id}`, data),

  delete: (id: number) => request.delete(`/orgs/${id}`),

  getStatistics: (id: number) => request.get(`/orgs/${id}/statistics`),
}
