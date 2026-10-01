import request from './request'

export const recordAPI = {
  createOrUpdate: (data: {
    content_id: number
    task_id?: number
    duration_seconds: number
    progress_percent: number
  }) => request.post('/records', data),

  getMy: (params?: any) => request.get('/records/my', { params }),

  getTaskSummary: (task_id: number) =>
    request.get(`/records/task/${task_id}/summary`),
}
