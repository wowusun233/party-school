const { apiBase } = require('../config/index')

// The simulator and online environment can share the same app ID.
// Keep their login credentials and account-specific cache keys separate.
const isLocalTest = /^http:\/\/(127\.0\.0\.1|localhost):8001\/api\/v1$/.test(apiBase)
const storageKey = key => isLocalTest ? 'local-eval:' + key : key
const accessKey = storageKey('accessToken')
const refreshKey = storageKey('refreshToken')

const getAccess = () => wx.getStorageSync(accessKey)
const getRefresh = () => wx.getStorageSync(refreshKey)
function save(access, refresh) {
  wx.setStorageSync(accessKey, access)
  if (refresh) wx.setStorageSync(refreshKey, refresh)
}
function clear() {
  wx.removeStorageSync(accessKey)
  wx.removeStorageSync(refreshKey)
}

module.exports = { storageKey, getAccess, getRefresh, save, clear }
