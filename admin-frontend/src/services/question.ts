import request from './request'

export const questionAPI = {
  getList: (params?: any) => request.get('/questions', { params }),

  getById: (id: number) => request.get(`/questions/${id}`),

  create: (data: any) => request.post('/questions', data),

  update: (id: number, data: any) => request.put(`/questions/${id}`, data),

  delete: (id: number) => request.delete(`/questions/${id}`),

  batchImport: (formData: FormData) =>
    request.post('/questions/batch-import', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }),

  batchDelete: (ids: number[]) =>
    request.post('/questions/batch-delete', { ids }),

  downloadTemplate: () =>
    request.get('/questions/template', { responseType: 'blob' }),

  getCategories: () => request.get('/questions/categories'),
}
