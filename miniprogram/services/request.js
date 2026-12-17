const credentials = require('./session-credentials')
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

const { authorized } = require('./session')
const userStore = require('../stores/userStore')
const inFlight = new Map()

function request(options) {
  const isPublic = PUBLIC_ENDPOINTS.some(e => options.url.startsWith(e))
  if (!isPublic && !credentials.getAccess()) return Promise.reject(new Error('未登录'))
  const key = options.method === 'GET' && JSON.stringify([userStore.generation, options.scope, options.url, options.data])
  if (key && inFlight.has(key)) return inFlight.get(key)
  const pending = new Promise((resolve, reject) => {
    const args = {
      url: config.apiBase + options.url,
      method: options.method || 'GET', data: options.data,
      header: { 'Content-Type': 'application/json', ...options.header },
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(res.data)
        const detail = res.data && (res.data.detail || res.data.message)
        const msg = typeof detail === 'string' ? detail : '请求失败，请重试'
        if (!isPublic && !options.quiet) wx.showToast({ title: msg, icon: 'none' })
        reject(Object.assign(new Error(msg), { statusCode: res.statusCode }))
      },
      fail(err) {
        if (!options.quiet && err.message !== '账号已切换') {
          wx.showToast({ title: err.message || '网络错误，请稍后重试', icon: 'none' })
        }
        reject(err)
      }
    }
    if (isPublic) wx.request(args)
    else authorized(args)
  })
  if (!key) return pending
  const shared = pending.finally(() => inFlight.delete(key))
  inFlight.set(key, shared)
  return shared
}

// Convenience methods
const get = (url, data, options) => request({ url, method: 'GET', data, quiet: !!(options && options.quiet) })
const post = (url, data) => request({ url, method: 'POST', data })
const put = (url, data) => request({ url, method: 'PUT', data })
const del = (url, data) => request({ url, method: 'DELETE', data })

module.exports = { request, get, post, put, del }
