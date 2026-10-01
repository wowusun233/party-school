import request from './request'

export const contentAPI = {
  // Content
  getList: (params?: any) => request.get('/contents', { params }),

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
