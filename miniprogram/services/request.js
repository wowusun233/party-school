const config = require('../config/index')

// Endpoints that don't require authentication
const PUBLIC_ENDPOINTS = [
  '/auth/login',
  '/auth/register',
  '/auth/wechat/login',
  // 这两个必须在白名单里，否则「未登录」状态会被本地拦截、请求根本发不出去：
  //   status —— 登录页据此决定是否显示「微信一键登录」按钮
  //   bind   —— 首次微信登录后认领账号，此时用户本来就没有 token
  '/auth/wechat/status',
  '/auth/wechat/bind',
  '/auth/refresh',
  '/contents/public/',
  '/orgs/public-list',
  '/system/contact',
]

const request = (options) => {
  return new Promise((resolve, reject) => {
    const token = wx.getStorageSync('accessToken')

    // Skip network call for authenticated endpoints when not logged in
    if (!token && !PUBLIC_ENDPOINTS.some(e => options.url.startsWith(e))) {
      reject(new Error('未登录'))
      return
    }

    const header = {
      'Content-Type': 'application/json',
      ...options.header
    }
    if (token) {
      header['Authorization'] = `Bearer ${token}`
    }

    wx.request({
      url: `${config.apiBase}${options.url}`,
      method: options.method || 'GET',
      data: options.data,
      header,
      success: async (res) => {
        if (res.statusCode === 401) {
          // For login/register endpoints, 401 = wrong credentials — don't redirect
          const isLoginRequest = options.url.startsWith('/auth/login') ||
                                 options.url.startsWith('/auth/register') ||
                                 options.url.startsWith('/auth/wechat/login')
          if (!isLoginRequest) {
            // Try refresh token
            const refreshToken = wx.getStorageSync('refreshToken')
            if (refreshToken) {
              try {
                const refreshRes = await new Promise((r, rj) => {
                  wx.request({
                    url: `${config.apiBase}/auth/refresh`,
                    method: 'POST',
                    data: { refresh_token: refreshToken },
                    success: (res) => r(res),
                    fail: (err) => rj(err)
                  })
                })
                if (refreshRes.data.access_token) {
                  wx.setStorageSync('accessToken', refreshRes.data.access_token)
                  // Retry original request
                  options.header = options.header || {}
                  options.header['Authorization'] = `Bearer ${refreshRes.data.access_token}`
                  const retryRes = await new Promise((r, rj) => {
                    wx.request({
                      url: `${config.apiBase}${options.url}`,
                      method: options.method || 'GET',
                      data: options.data,
                      header: options.header,
                      success: (res) => r(res),
                      fail: (err) => rj(err)
                    })
                  })
                  // 重试后仍失败必须 reject:401 未必是登录过期,也可能是业务校验失败
                  // (例如改密码时旧密码错误),否则调用方会误判为成功
                  if (retryRes.statusCode >= 200 && retryRes.statusCode < 300) {
                    resolve(retryRes.data)
                  } else {
                    const retryMsg =
                      (retryRes.data && (retryRes.data.detail || retryRes.data.message)) ||
                      '请求失败'
                    wx.showToast({ title: retryMsg, icon: 'none' })
                    reject(new Error(retryMsg))
                  }
                  return
                }
              } catch (e) {
                // Refresh failed
              }
            }
            // Redirect to home (session expired)
            wx.removeStorageSync('accessToken')
            wx.removeStorageSync('refreshToken')
            wx.reLaunch({ url: '/pages/index/index' })
            reject(new Error('请重新登录'))
            return
          }
          // For login endpoints, fall through to error handling below
        }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data)
        } else {
          // Silently reject when not logged in (no token) to avoid noisy toast errors
          const hasToken = !!wx.getStorageSync('accessToken')
          const msg = res.data?.detail || res.data?.message || '请求失败'
          if (hasToken) {
            wx.showToast({ title: msg, icon: 'none' })
          }
          reject(new Error(msg))
        }
      },
      fail: (err) => {
        wx.showToast({ title: '网络错误', icon: 'none' })
        reject(err)
      }
    })
  })
}

// Convenience methods
const get = (url, data) => request({ url, method: 'GET', data })
const post = (url, data) => request({ url, method: 'POST', data })
const put = (url, data) => request({ url, method: 'PUT', data })
const del = (url, data) => request({ url, method: 'DELETE', data })

module.exports = { request, get, post, put, del }
