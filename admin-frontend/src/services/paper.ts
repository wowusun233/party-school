import request from './request'

export const paperAPI = {
  getList: (params?: any, signal?: AbortSignal) => request.get('/papers', { params, signal }),

  getById: (id: number) => request.get(`/papers/${id}`),

  create: (data: any) => request.post('/papers', data),

  update: (id: number, data: any) => request.put(`/papers/${id}`, data),

  delete: (id: number) => request.delete(`/papers/${id}`),

  addQuestion: (id: number, data: { question_id: number; score: number }) =>
    request.post(`/papers/${id}/questions`, data),

  removeQuestion: (id: number, question_id: number) =>
    request.delete(`/papers/${id}/questions/${question_id}`),

  updateStatus: (id: number, status: string) =>
    request.put(`/papers/${id}/status`, { status }),

  autoGenerate: (data: any) => request.post('/papers/auto-generate', data),

  // Backward-compatible aliases
  publish: (id: number) =>
    request.put(`/papers/${id}/status`, { status: 'published' }),

  getQuestions: (id: number) =>
    // GET /papers/{id} returns detail with questions per backend spec
    request.get(`/papers/${id}`),
}

// 试卷组(平行试卷,超星式一次生成多套)
export const paperGroupAPI = {
  getList: (params?: any, signal?: AbortSignal) => request.get('/papers/groups', { params, signal }),

  getById: (id: number) => request.get(`/papers/groups/${id}`),

  generate: (data: any) => request.post('/papers/groups/generate', data),

  delete: (id: number) => request.delete(`/papers/groups/${id}`),
}
