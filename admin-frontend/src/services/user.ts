import request from './request'

export const userAPI = {
  getList: (params?: any) => request.get('/users', { params }),

  getById: (id: number) => request.get(`/users/${id}`),

  create: (data: any) => request.post('/users', data),

  update: (id: number, data: any) => request.put(`/users/${id}`, data),

  delete: (id: number) => request.delete(`/users/${id}`),

  batchImport: (formData: FormData) =>
    request.post('/users/batch-import', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }),

  changeRole: (id: number, role: string) =>
    request.put(`/users/${id}/role`, { role }),

  resetPassword: (id: number) => request.post(`/users/${id}/reset-password`),
}
