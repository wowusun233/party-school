const { test } = require('node:test')
const assert = require('node:assert/strict')
const store = require('../stores/userStore')
const { authorized } = require('../services/session')
const { loadPlan, describePlan } = require('../services/plan')
const { get } = require('../services/request')
const { streamNdjson } = require('../utils/stream')

let calls, keys, launches
const app = { globalData: {} }
global.getApp = () => app
function send(opts) {
  calls.push(opts)
  return { abort() {}, onChunkReceived(fn) { opts.chunk = fn } }
}
global.wx = {
  request: send, uploadFile: send,
  getStorageSync: k => keys[k],
  setStorageSync: (k, v) => { keys[k] = v },
  removeStorageSync: k => { delete keys[k] },
  reLaunch: () => launches++,
  showToast() {}
}
test.beforeEach(() => {
  calls = []
  launches = 0
  keys = { accessToken: 'old', refreshToken: 'key' }
})
const tick = () => new Promise(resolve => setImmediate(resolve))
const respond = (index, statusCode, data) => calls[index].success({ statusCode, data })

test('concurrent GET, upload and stream share one refresh and replay', async () => {
  const p = get('/auth/me')
  assert.equal(p, get('/auth/me'))
  let uploaded, done
  authorized({ filePath: 'voice', success: () => { uploaded = true } }, true)
  streamNdjson({ url: '/ai/chat/stream', onDone: () => { done = true } })
  for (let i = 0; i < 3; i++) respond(i, 401)
  assert.equal(calls.length, 4)
  respond(3, 200, { access_token: 'new', refresh_token: 'rotated' })
  await tick()
  assert.equal(calls.length, 7)
  for (const c of calls.slice(4)) assert.equal(c.header.Authorization, 'Bearer new')
  calls[6].chunk({ data: Buffer.from('{"type":"done"}\n') })
  for (let i = 4; i < 7; i++) respond(i, 200, 'ok')
  assert.equal(await p, 'ok')
  assert.ok(uploaded && done)
  assert.equal(keys.refreshToken, 'rotated')
})

test('account switch discards pending refresh and late responses', async () => {
  const p = get('/auth/me')
  const q = get('/tasks')
  respond(0, 401)
  store.clearUser()
  keys = { accessToken: 'other', refreshToken: 'otherKey' }
  respond(2, 200, { access_token: 'invalid' })
  respond(1, 200, 'old data')
  await Promise.all([assert.rejects(p, /账号已切换/), assert.rejects(q, /账号已切换/)])
  assert.equal(keys.accessToken, 'other')
})

test('cancelled stream stays cancelled after refresh', async () => {
  const conn = streamNdjson({ url: '/ai/chat/stream', onError: assert.fail })
  respond(0, 401)
  conn.abort()
  respond(1, 200, { access_token: 'fresh' })
  await tick()
  assert.equal(calls.length, 2)
})

test('expired refresh redirects once and retains owner of draft', async () => {
  store.setUser({ id: 7 })
  app.globalData.aiFloat = { sending: true, messages: [{role:'user', content:'question'}, {}] }
  const p = get('/auth/me')
  const q = get('/tasks')
  respond(0, 401)
  respond(1, 401)
  respond(2, 401)
  await Promise.all([assert.rejects(p), assert.rejects(q)])
  assert.equal(launches, 1)
  assert.deepEqual(app.globalData.pendingQuestion, { owner: 7, text: 'question' })
  assert.equal(keys.accessToken, undefined)
})

test('plan orders all pages, omits finished tasks and places undated last', async () => {
  const p = loadPlan()
  assert.equal(p, loadPlan())
  respond(0, 200, { total_pages: 2, items: [
    {id:1, title:'later', end_date:'2026-10-02'},
    {id:2, title:'finished', my_progress_percent:100},
    {id:3, title:'undated'}
  ] })
  await tick()
  respond(1, 200, { total_pages: 2, items: [{id:4, title:'first', end_date:'2026-10-01'}] })
  const tasks = await p
  assert.deepEqual(tasks.map(t => t.id), [4,1,3])
  assert.match(describePlan(tasks), /1\. first/)
})
