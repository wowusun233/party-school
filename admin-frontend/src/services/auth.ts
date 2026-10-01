import request from './request'

export const authAPI = {
  login: (data: { username: string; password: string }) =>
    request.post('/auth/login', data),

  refresh: (refreshToken: string) =>
    request.post('/auth/refresh', { refresh_token: refreshToken }),

  logout: () => request.post('/auth/logout'),

  getMe: () => request.get('/auth/me'),

  changePassword: (data: { old_password: string; new_password: string }) =>
    request.put('/auth/me/password', data),
}
