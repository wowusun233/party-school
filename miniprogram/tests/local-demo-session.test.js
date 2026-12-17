const test = require('node:test')
const assert = require('node:assert/strict')

const config = require('../config/index')
test('local DevTools tokens and feedback keys never replace online credentials', () => {
  const stash = new Map()
  global.wx = {
    getStorageSync: key => stash.get(key),
    setStorageSync: (key, value) => stash.set(key, value),
    removeStorageSync: key => stash.delete(key)
  }
  const online = config.apiBase
  const key = require.resolve('../services/session-credentials')
  function mode(apiBase) {
    config.apiBase = apiBase
    delete require.cache[key]
    return require(key)
  }
  try {
    const production = mode('https://shuzhi-dx.cn/api/v1')
    production.save('on-access', 'on-refresh')
    assert.equal(production.storageKey('prefs:1'), 'prefs:1')
    const local = mode('http://127.0.0.1:8001/api/v1')
    assert.equal(local.getAccess(), undefined)
    assert.equal(local.getRefresh(), undefined)
    assert.equal(local.storageKey('prefs:1'), 'local-eval:prefs:1')
    local.save('local-access', 'local-refresh')
    assert.equal(local.getAccess(), 'local-access')
    assert.equal(local.getRefresh(), 'local-refresh')
    assert.equal(production.getAccess(), 'on-access')
    assert.equal(production.getRefresh(), 'on-refresh')
    local.clear()
    assert.equal(local.getAccess(), undefined)
    assert.equal(production.getAccess(), 'on-access')
  } finally {
    config.apiBase = online
    delete require.cache[key]
    delete global.wx
  }
})
