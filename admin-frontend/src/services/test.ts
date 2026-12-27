import request from './request'

export const testAPI = {
  // Test CRUD
  getList: (params?: any, signal?: AbortSignal) => request.get('/tests', { params, signal }),

  getById: (id: number) => request.get(`/tests/${id}`),

  create: (data: any) => request.post('/tests', data),

  update: (id: number, data: any) => request.put(`/tests/${id}`, data),

  delete: (id: number, draftOnly = false) =>
    request.delete(`/tests/${id}`, { params: draftOnly ? { draft_only: true } : undefined }),

  updateStatus: (id: number, status: string) =>
    request.put(`/tests/${id}/status`, { status }),

  // Assignments
  addAssignments: (id: number, data: { assignee_type: string; assignee_ids: number[] }) =>
    request.post(`/tests/${id}/assignments`, data),

  removeAssignment: (id: number, assignment_id: number) =>
    request.delete(`/tests/${id}/assignments/${assignment_id}`),

  // User test list
  getMyList: (params?: any) => request.get('/tests/my/list', { params }),

  // Attempt lifecycle
  start: (test_id: number) => request.post(`/tests/${test_id}/start`),

  getAttempts: (test_id: number) =>
    request.get(`/tests/${test_id}/attempts`),

  submitAnswer: (
    test_id: number,
    attempt_id: number,
    data: { question_id: number; user_answer: string }
  ) => request.post(`/tests/${test_id}/attempts/${attempt_id}/answers`, data),

  submitAttempt: (test_id: number, attempt_id: number) =>
    request.post(`/tests/${test_id}/attempts/${attempt_id}/submit`),

  getAttemptResult: (test_id: number, attempt_id: number) =>
    request.get(`/tests/${test_id}/attempts/${attempt_id}/result`),

  // Results (admin view)
  getResults: (test_id: number, params?: any) =>
    request.get(`/tests/${test_id}/results`, { params }),

  exportResults: (testId: number, orgId?: number) =>
    request.get(`/tests/${testId}/results/export`, { params: { org_id: orgId }, responseType: 'blob' }),

  // Backward-compatible aliases
  end: (id: number) =>
    request.put(`/tests/${id}/status`, { status: 'ended' }),
}

export const resultAPI = {
  getMy: (params?: any) => request.get('/tests/results/my', { params }),
}
