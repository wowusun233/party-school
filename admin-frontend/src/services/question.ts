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

  /** AI 智能识别 Word/文本题库（只解析，不落库；返回逐题列表） */
  aiParse: (formData: FormData) =>
    request.post('/questions/ai-parse', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 300000,
    }),

  /** 导入经确认的 AI 识别题目 */
  aiImport: (questions: any[]) =>
    request.post('/questions/ai-import', { questions }),

  downloadTemplate: () =>
    request.get('/questions/template', { responseType: 'blob' }),

  getCategories: () => request.get('/questions/categories'),
}
