import request from './request'

export interface QueryHistory {
  root_id?: number
  turn?: number
  id: number
  query_text: string
  created_at: string
  available: boolean
  favorite: boolean
}

export interface QuerySelection { user_id?: number; org_id?: number }
export interface QueryResult {
  root_id?: number
  parent_id?: number
  parent_question?: string
  turn?: number
  basis?: string
  id?: number
  answer_text: string
  data: Record<string, string | number | null>[]
  choices: (QuerySelection & {label: string})[]
  filters: string[]
  stats?: Record<string, number>
  analysis: string
  advice: string
  source: string
  chart_config?: {
    type: string; key: string; x_field?: string; title?: string; max?: number
    reason?: string
    allowed?: string[]
    profile?: boolean
    temporal?: boolean
    board?: 'org' | 'personal'
    period?: 'day' | 'week' | 'month' | 'all'
    limit?: number
    scoped?: boolean
    org_by_rank?: Record<string, number>
  }
  suggested_questions: string[]
}

export const aiAPI = {
  nlQuery: (data: QuerySelection & { query_text: string; indices?: number[]; parent_id?: number; replay_id?: number }) =>
    request.post<unknown, QueryResult>('/ai/nl-query', data),

  getRecommendations: () => request.get('/ai/recommendations'),

  triggerEvaluation: (user_id: number) =>
    request.post(`/ai/evaluation/${user_id}`),

  getMyEvaluationReport: () => request.get('/ai/evaluation/my-report'),

  getEvaluationHistory: () => request.get('/ai/evaluation/history'),

  // Backward-compatible aliases
  query: (data: { question: string; context?: string }) =>
    request.post('/ai/nl-query', { query_text: data.question }),

  getHistory: () =>
    request.get<unknown, QueryHistory[]>('/ai/nl-query/history'),
  snapshot: (id: number) => request.get<unknown, QueryResult>(`/ai/nl-query/history/${id}`),
  favorite: (id: number) => request.put(`/ai/nl-query/history/${id}/favorite`),

  getSuggestions: () => request.get('/ai/recommendations'),

  deleteConversation: (id: number) => request.delete(`/ai/nl-query/${id}`),
}

export async function download(path: string, name: string, body?: { indices?: number[]; png?: string }) {
  const blob = body ? await request.post<unknown, Blob>(path,body,{responseType:'blob'}) : await request.get<unknown, Blob>(path,{responseType:'blob'})
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(()=> URL.revokeObjectURL(a.href),10000)
}
