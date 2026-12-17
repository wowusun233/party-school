const credentials = require('./session-credentials')
const config = require('../config/index')
const userStore = require('../stores/userStore')

// 业务登录与微信登录是两套凭证。只在服务端拒绝业务凭证时续期。
let refreshing = null

function expire() {
  const app = getApp()
  const state = app.globalData.aiFloat
  const owner = userStore.data.userInfo
  const pending = state && state.sending && state.messages[state.messages.length - 2]
  userStore.clearUser()
  if (owner && owner.id && pending && pending.role === 'user') {
    app.globalData.pendingQuestion = { owner: owner.id, text: pending.content }
  }
  app.globalData.sessionExpired = true
  wx.reLaunch({ url: '/pages/index/index' })
}

function refresh(token, generation) {
  if (generation !== userStore.generation) return Promise.reject(new Error('账号已切换'))
  if (credentials.getAccess() !== token) return Promise.resolve()
  if (refreshing && refreshing.generation === generation) return refreshing.promise
  const key = credentials.getRefresh()
  const entry = { generation }
  entry.promise = new Promise((resolve, reject) => {
    if (!key) {
      expire()
      reject(new Error('请重新登录'))
      return
    }
    wx.request({
      url: config.apiBase + '/auth/refresh', method: 'POST', data: { refresh_token: key },
      success(res) {
        if (generation !== userStore.generation || key !== credentials.getRefresh()) {
          reject(new Error('账号已切换'))
          return
        }
        const data = res.data || {}
        if (res.statusCode === 200 && data.access_token) {
          credentials.save(data.access_token, data.refresh_token)
          resolve()
        } else {
          if ([401, 403].includes(res.statusCode)) expire()
          reject(new Error('登录续期失败，请重试'))
        }
      },
      fail: () => reject(new Error('网络连接失败，请重试'))
    })
  }).finally(() => { if (refreshing === entry) refreshing = null })
  refreshing = entry
  return entry.promise
}

// 普通请求、分块对话和语音上传共用一次续期。重放时保留监听器及取消能力。
function authorized(options, upload = false) {
  const generation = userStore.generation
  let task, listener, stopped = false
  const current = () => !stopped && generation === userStore.generation
  const fail = err => {
    if (!stopped && options.fail) options.fail(current() ? err : new Error('账号已切换'))
  }
  const chunk = res => { if (current() && listener) listener(res) }
  function run(retry) {
    const token = credentials.getAccess()
    const args = {
      ...options,
      header: { ...options.header, Authorization: 'Bearer ' + token },
      success(res) {
        if (!current()) return fail()
        if (res.statusCode === 401 && token && retry && token === credentials.getAccess()) {
          expire()
          return fail()
        }
        if (res.statusCode === 401 && token && !retry) {
          refresh(token, generation).then(() => {
            if (current()) run(true)
            else fail()
          }, fail)
          return
        }
        options.success(res)
      },
      fail
    }
    task = upload ? wx.uploadFile(args) : wx.request(args)
    if (listener && task && task.onChunkReceived) task.onChunkReceived(chunk)
  }
  run(false)
  return {
    abort() {
      stopped = true
      if (task && task.abort) task.abort()
    },
    onChunkReceived: task && task.onChunkReceived ? fn => {
      listener = fn
      task.onChunkReceived(chunk)
    } : undefined
  }
}

module.exports = { authorized }
