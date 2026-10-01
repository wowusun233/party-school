import request from './request'

export const aiAPI = {
  nlQuery: (data: { query_text: string }) =>
    request.post('/ai/nl-query', data),

  getRecommendations: () => request.get('/ai/recommendations'),

  triggerEvaluation: (user_id: number) =>
    request.post(`/ai/evaluation/${user_id}`),

  getMyEvaluationReport: () => request.get('/ai/evaluation/my-report'),

  getEvaluationHistory: () => request.get('/ai/evaluation/history'),

  // Backward-compatible aliases
  query: (data: { question: string; context?: string }) =>
    request.post('/ai/nl-query', { query_text: data.question }),

  getHistory: () =>
    request.get('/ai/nl-query/history'),

  getSuggestions: () => request.get('/ai/recommendations'),

  // Deprecated — no equivalent in current backend spec; kept for existing page compatibility
  deleteConversation: (id: number) => request.delete(`/ai/nl-query/${id}`),
}
