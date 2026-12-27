import request from './request'

export const contentAPI = {
  // Content
  getList: (params?: any, signal?: AbortSignal) => request.get('/contents', { params, signal }),

  getById: (id: number) => request.get(`/contents/${id}`),

  create: (data: any) => request.post('/contents', data),

  update: (id: number, data: any) => request.put(`/contents/${id}`, data),

  delete: (id: number) => request.delete(`/contents/${id}`),

  updateStatus: (id: number, status: 'draft' | 'published' | 'archived') =>
    request.put(`/contents/${id}/status`, { status }),

  getPublicList: (params?: any) =>
    request.get('/contents/public/list', { params }),

  // Backward-compatible aliases
  publish: (id: number) =>
    request.put(`/contents/${id}/status`, { status: 'published' }),

  unpublish: (id: number) =>
    request.put(`/contents/${id}/status`, { status: 'archived' }),
}

export const uploadAPI = {
  /**
   * 生成视频发布信息:标题/摘要/分类/标签(标签不存在会自动创建)。
   * filename + hint(可选)是最低依据;传 url 且后端装了 Whisper 时,
   * 会先做语音识别,让 AI 按视频实际讲的内容成文。
   * 超时放宽到 120s —— 首次语音识别含模型加载,全局的 30s 会提前掐断。
   */
  videoMeta: (data: { filename: string; hint: string; url?: string; use_asr?: boolean }) =>
    request.post('/upload/video/meta', data, { timeout: 120000 }),

  uploadVideo: (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return request.post('/upload/video', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
  },

  uploadImage: (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return request.post('/upload/image', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
  },
}

export const categoryAPI = {
  getList: () => request.get('/categories'),

  create: (data: any) => request.post('/categories', data),

  update: (id: number, data: any) => request.put(`/categories/${id}`, data),

  delete: (id: number) => request.delete(`/categories/${id}`),
}

export const tagAPI = {
  getList: () => request.get('/tags'),

  create: (data: any) => request.post('/tags', data),

  update: (id: number, data: any) => request.put(`/tags/${id}`, data),

  delete: (id: number) => request.delete(`/tags/${id}`),
}
