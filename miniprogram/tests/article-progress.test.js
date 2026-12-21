const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
let definition, bar, rect, toast
const pagePath = '../subpkg-learning/content-detail/index'
global.Behavior = b => b
global.Page = page => { definition = page }
global.Component = component => { bar = component }
global.wx = {
  getStorageSync: () => '',
  showToast: o => { toast = o.title },
  getWindowInfo: () => ({ windowHeight: 800, screenHeight: 800, safeArea: { bottom: 780 } }),
  createSelectorQuery: () => ({
    in() { return this },
    select(s) { assert.equal(s, '.article-body'); return this },
    boundingClientRect() { return this },
    exec(cb) { cb([rect]) }
  })
}
require(pagePath)
require('../components/care-speak-bar/index')
const api = require('../services/api')
function article() {
  toast = ''
  return {
    ...definition,
    data: { ...definition.data, contentId: '2', taskId: '5', contentType: 'article' },
    setData(patch, cb) { Object.assign(this.data, patch); if (cb) cb() },
    lastHeartbeatTime: Date.now() - 15000, lastScrollAt: Date.now()
  }
}
function record(ratio, seconds, completed) {
  return { read_ratio: ratio, progress_percent: Math.min(ratio * 100, seconds * 10),
    duration_seconds: seconds, target_seconds: 10, status: completed ? 'completed' : 'in_progress' }
}

test('截图场景：短文没有滚动事件，已学 15 秒，点击完成仍能上报全文', async () => {
  const p = article()
  rect = { top: 215, height: 350 }
  let sent
  api.heartbeat = async payload => { sent = payload; return record(payload.read_ratio, 15, true) }
  await p.onMarkComplete()
  assert.equal(sent.read_ratio, 1)
  assert.equal(sent.task_id, 5)
  assert.equal(p.data.readPercent, 100)
  assert.equal(p.data.completed, true)
  assert.equal(toast, '已完成学习')
  const xml = fs.readFileSync(require.resolve(pagePath + '.wxml'), 'utf8')
  assert.doesNotMatch(xml, /<scroll-view/)
  assert.match(xml, /正文已读 {{readPercent}}%/)
})

test('长文按正文而非页脚计算，回滚不减，关怀模式扣除朗读栏', async () => {
  const p = article()
  rect = { top: 380, height: 1000 }
  await p.measureArticle()
  assert.equal(p.data.readPercent, 40)
  rect.top = 600
  await p.measureArticle()
  assert.equal(p.data.readPercent, 40)
  p.data.careMode = true
  rect.top = -180
  await p.measureArticle()
  assert.equal(p.data.readPercent, 90)
  rect.top = -300
  p.onReachBottom()
  assert.equal(p.data.readPercent, 100)
})

test('阅读与计时分开，时长不足不提前完成，保留服务端历史阅读进度', async () => {
  const p = article()
  rect = { top: 580, height: 1000 }
  api.heartbeat = async () => record(1, 5, false)
  await p.onMarkComplete()
  assert.equal(p.data.readPercent, 100)
  assert.equal(p.data.completed, false)
  assert.equal(toast, '还需学习约 3 秒')
})

test('未读完、节点未就绪和网络失败分别提示，不冒充完成', async () => {
  const p = article()
  rect = null
  await p.onMarkComplete()
  assert.match(toast, /加载/)
  rect = { top: 180, height: 1000 }
  api.heartbeat = async () => record(0.6, 15, false)
  await p.onMarkComplete()
  assert.match(toast, /还没读完/)
  api.heartbeat = async () => { throw new Error('offline') }
  await p.onMarkComplete()
  assert.match(toast, /同步失败/)
  assert.equal(p.data.submitting, false)
  assert.equal(p.data.completed, false)
})

test('定时心跳未返回时点击完成，串行提交最新比例并防止重复点击', async () => {
  const p = article()
  rect = { top: 200, height: 400 }
  const sent = []
  let release
  api.heartbeat = payload => {
    sent.push(payload)
    if (sent.length === 1) return new Promise(resolve => { release = resolve })
    return Promise.resolve(record(payload.read_ratio, 15, true))
  }
  const pending = p.sendHeartbeat()
  const click = p.onMarkComplete()
  await p.onMarkComplete()
  assert.equal(sent.length, 1)
  release(record(0, 15, false))
  await Promise.all([pending, click])
  assert.deepEqual(sent.map(x => x.read_ratio), [0, 1])
  assert.equal(sent[1].elapsed_seconds, 0)
  assert.equal(p.data.completed, true)
})

test('未到三分钟、已读满90%或正在朗读时，保留正常阅读时长', async t => {
  const now = 1000000
  t.mock.method(Date, 'now', () => now)
  for (const [delay, ratio, reading] of [[120000, 0, false], [179999, 0.89, false],
    [200000, 0.9, false], [200000, 0.5, true]]) {
    const p = article()
    p.lastScrollAt = now - delay
    Object.assign(p.data, { readRatio: ratio, reading })
    let payload
    api.heartbeat = async data => { payload = data; return record(data.read_ratio, 15, false) }
    await p.sendHeartbeat()
    assert.equal(payload.elapsed_seconds, 15)
    assert.equal(p.data.pausedTip, false)
  }
})

test('三分钟暂停后点击完成，只同步最新比例，不补记挂机时长', async t => {
  let now = 1000000
  t.mock.method(Date, 'now', () => now)
  const p = article()
  p.lastScrollAt = now - 180000
  p.data.readRatio = 0.89
  const sent = []
  api.heartbeat = async data => { sent.push(data); return record(data.read_ratio, 5, false) }
  await p.sendHeartbeat()
  assert.equal(p.data.pausedTip, true)
  assert.equal(sent.length, 0)
  now += 12000
  rect = { top: 200, height: 400 }
  await p.onMarkComplete()
  assert.equal(sent[0].elapsed_seconds, 0)
  assert.equal(sent[0].read_ratio, 1)
  assert.equal(p.data.pausedTip, false)
  now += 3000
  await p.sendHeartbeat()
  assert.equal(sent[1].elapsed_seconds, 3)
})

test('翻页恢复计时只上报恢复后经过的秒数', async t => {
  let now = 1000000
  t.mock.method(Date, 'now', () => now)
  const p = article()
  p.lastScrollAt = now - 190000
  p.scheduleMeasurement = () => {}
  p.onPageScroll()
  now += 4000
  let payload
  api.heartbeat = async data => { payload = data; return record(data.read_ratio, 4, false) }
  await p.sendHeartbeat()
  assert.equal(payload.elapsed_seconds, 4)
})

test('朗读组件接收新内容不在观察器里同步写回页面', () => {
  const callbacks = []
  wx.nextTick = fn => callbacks.push(fn)
  const page = { data: { speakIndex: 1 }, setData(patch) { Object.assign(this.data, patch) } }
  global.getCurrentPages = () => [page]
  const c = { ...bar.methods, data: { ...bar.data, index: 1, parts: [] },
    setData(patch) { Object.assign(this.data, patch) }, triggerEvent() {} }
  bar.observers['parts, text'].call(c)
  assert.equal(page.data.speakIndex, 1)
  callbacks[0]()
  assert.equal(page.data.speakIndex, -1)
})
