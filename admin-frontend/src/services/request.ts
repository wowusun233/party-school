import axios from 'axios'
import { useAuthStore } from '../stores/authStore'

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1'

const request = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000,
})

// Request interceptor: attach token + normalize URLs
request.interceptors.request.use((config) => {
  const token = useAuthStore.getState().accessToken
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  // Add trailing slash for single-segment resource paths to prevent 307 redirects
  // e.g. /orgs -> /orgs/, /users -> /users/, but /orgs/tree and /orgs/123 stay as-is
  if (config.url && !config.url.endsWith('/')) {
    const pathOnly = config.url.split('?')[0]
    const segments = pathOnly.split('/').filter(Boolean)
    if (segments.length === 1 && /^[a-z]/.test(segments[0])) {
      const query = config.url.includes('?') ? '?' + config.url.split('?')[1] : ''
      config.url = pathOnly + '/' + query
    }
  }
  return config
})

// Response interceptor: extract data + handle 401 with token refresh
request.interceptors.response.use(
  (response) => response.data,
  async (error) => {
    // Surface the backend's error detail so callers can show a meaningful message
    // (otherwise err.message is just "Request failed with status code 400").
    // FastAPI: {"detail": "..."} for domain errors,
    //          {"detail": [{"msg": "..."}, ...]} for 422 validation errors.
    const detail = error.response?.data?.detail
    if (typeof detail === 'string') {
      error.message = detail
    } else if (Array.isArray(detail)) {
      const msgs = detail.map((d: any) => d?.msg).filter(Boolean)
      if (msgs.length > 0) error.message = msgs.join('; ')
    }

    const originalRequest = error.config

    // 登录/注册/刷新 这些接口的 401 含义是「凭证不对」，不是「会话过期」。
    // 若也走下面的刷新逻辑：登录时本就没有 refresh token -> 刷新失败 ->
    // logout() + window.location.href='/login' 整页跳转，调用方的错误提示
    // 还没渲染就被冲掉，用户表现为「点了登录没反应」。
    const url: string = originalRequest?.url || ''
    const isAuthEndpoint =
      url.includes('/auth/login') ||
      url.includes('/auth/register') ||
      url.includes('/auth/refresh')

    if (!isAuthEndpoint && error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true
      try {
        const refreshToken = useAuthStore.getState().refreshToken
        if (!refreshToken) throw new Error('No refresh token')

        const { data } = await axios.post(`${API_BASE_URL}/auth/refresh`, {
          refresh_token: refreshToken,
        })

        useAuthStore.getState().setAccessToken(data.access_token)
        originalRequest.headers.Authorization = `Bearer ${data.access_token}`
        return request(originalRequest)
      } catch (refreshError) {
        useAuthStore.getState().logout()
        window.location.href = '/login'
        return Promise.reject(refreshError)
      }
    }
    return Promise.reject(error)
  },
)

// 响应拦截器已经解包出 response.data，这里用类型断言让调用方拿到业务数据
interface UnwrappedRequest {
  get<T = any, R = any>(url: string, config?: any): Promise<R>
  post<T = any, R = any>(url: string, data?: any, config?: any): Promise<R>
  put<T = any, R = any>(url: string, data?: any, config?: any): Promise<R>
  patch<T = any, R = any>(url: string, data?: any, config?: any): Promise<R>
  delete<T = any, R = any>(url: string, config?: any): Promise<R>
  request<T = any, R = any>(config: any): Promise<R>
  defaults: any
  interceptors: any
}

export default request as unknown as UnwrappedRequest
