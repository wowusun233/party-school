const { test } = require('node:test')
const assert = require('node:assert/strict')
const storage = { accessToken: 'test' }
const app = { globalData: {} }
let component
global.Component = c => { component = c }
global.Behavior = b => b
global.getApp = () => app
global.getCurrentPages = () => [{ route: 'pages/index/index' }]
global.wx = {
  getStorageSync: key => storage[key], setStorageSync: (k, v) => { storage[k] = v },
  getWindowInfo: () => ({ windowWidth: 375, windowHeight: 800 }), showToast() {}
}
require('../components/ai-float/index')
const standard = component
require('../components/care-ai-sheet/index')
const care = component
const api = require('../services/api')
const feed = require('../services/recommendation-view')
const prefs = require('../services/recommendations')
const store = require('../stores/userStore')
const ai = require('../utils/ai-float')
const ok = (o, data) => o.success({statusCode: 200, data})
const tick = () => new Promise(resolve => setImmediate(resolve))
const ids = p => p.data.recommendations.map(r => r.content_id)
const tap = id => ({currentTarget: {dataset: {id}}})
function setData(patch) { Object.assign(this.data, patch) }
function page(home = true) {
  const p = { ...feed.methods, setData, data: { ...feed.data(home), feedTab: 'recs', speakParts: [] } }
  p.watchRecommendations()
  return p
}
function row(id) {
  return { content_id: id, title: '资料' + id, kind: 'continue', content_type: 'article',
    progress_percent: 37, required_seconds: 240, studied_seconds: 111, remaining_seconds: 129, evidence: ['上次学到37%，还需2分9秒。'] }
}

test('首页与独立页共用排序，换批不重复，切换账号不会复用隐藏或过期响应', async () => {
  store.setUser({id: 10})
  let count = 0
  wx.request = o => {
    count++
    if (o.method === 'POST') { ok(o, {}); return {} }
    ok(o, Array.from({length: 15}, (_, i) => i + 1)
      .filter(id => !o.data.exclude.split(',').includes(String(id))).slice(0, 5).map(row))
    return {}
  }
  const home = page(), full = page(false)
  await Promise.all([home.loadRecommendations(), full.loadRecommendations()])
  assert.equal(count, 1)
  assert.deepEqual(ids(home), [1, 2, 3])
  await home.onNext()
  assert.deepEqual(ids(home), [4, 5, 6])
  await full.loadRecommendations()
  assert.deepEqual(ids(full).slice(0, 3), ids(home))
  await home.onReplace(tap(4))
  assert.deepEqual(ids(home), [7, 5, 6])
  await full.loadRecommendations()
  assert.deepEqual(ids(full).slice(0, 3), ids(home))
  await home.onHideItem(tap(1))
  await full.loadRecommendations()
  assert.ok(!ids(full).includes(1))
  assert.equal(full.data.hiddenId, 1)
  await full.onUndo()
  await home.loadRecommendations()
  assert.equal(ids(home)[0], 1)
  const before = count
  await api.generateEvaluation({})
  await tick()
  assert.equal(count, before + 2)
  home.stopRecommendations()
  full.stopRecommendations()
  prefs.hide(2)
  let finish
  wx.request = o => { finish = () => ok(o, [row(5)]); return {} }
  const old = prefs.load()
  store.setUser({id:11})
  finish()
  await assert.rejects(old)
  assert.equal(prefs.session().hiddenId, 0)
  store.setUser({id:10})
  assert.equal(prefs.session().hiddenId, 2)
})

test('点击直接发起半屏问答，题目与编号分开，关怀版也不需要手动点发送', async () => {
  store.setUser({id: 12, real_name: '学员'})
  const p = page()
  const calls = []
  wx.request = o => {
    calls.push(o.data)
    return {onChunkReceived() {}, abort() {}}
  }
  p.showItems([row(7), row(8), row(9)])
  const c = {...standard.methods, setData, data: {...standard.data, expanded:true}, _alive:true}
  app.globalData.aiFloat = ai.defaultState()
  const unsub = ai.subscribe(() => c.syncFromGlobal())
  p.selectComponent = id => { assert.equal(id, '#aiFloat'); return c }
  try {
    p.onReason(tap(7))
    assert.equal(c.data.open, true)
    assert.equal(c.data.expanded, false)
    assert.equal(c.data.draft, '')
    assert.deepEqual(calls[0].recommendation_ids, [7])
    assert.equal(calls[0].messages.at(-1).content, '为什么推荐我学习《资料7》？')
    c.finishAssistant()
    p.onAskRec()
    assert.deepEqual(calls[1].recommendation_ids, [7,8,9])
    assert.match(calls[1].messages.at(-1).content, /安排今天/)
    assert.equal(c.data.draft, '')
    c.finishAssistant()
    const sheet = {...care.methods, setData, data:{...care.data}, _alive:true}
    p.data.careMode = true
    p.selectComponent = id => { assert.equal(id, '#careAiSheet'); return sheet }
    p.onReason(tap(8))
    assert.deepEqual(calls[2].recommendation_ids, [8])
    assert.equal(sheet.data.draft, '')
    assert.ok(sheet.data.sending && sheet.data.open)
    sheet.finish()
    p.onAskRec()
    assert.deepEqual(calls[3].recommendation_ids, [7, 8, 9])
    assert.equal(calls[3].source, 'care')
    assert.match(calls[3].messages.at(-1).content, /安排今天/)
  } finally { unsub(); p.stopRecommendations() }
})

test('旧接口包装、真实进度回填、已完成过滤、异常重试', async () => {
  store.setUser({id:13})
  const p = page()
  wx.request = o => {
    if (o.url.includes('/records/my')) ok(o, {items: [{content_id: 1, status:'completed'}, {content_id: 2, progress_percent: 37}]})
    else if (o.url.includes('/contents/')) ok(o, {items: [{id:2,title:'文章2',body_text:'学'.repeat(850)}]})
    else ok(o, {data:{items:[1,2].map(id => ({id, title:'文章'+id, reason:'进度为0%，助你备考结业考试'}))}})
    return {}
  }
  await p.loadRecommendations()
  assert.deepEqual(ids(p), [2])
  assert.match(p.data.recommendations[0].reason, /37%/)
  assert.equal(p.data.recommendations[0].durationText, '暂无时长信息')
  let sent
  wx.request = o => {
    sent = o.data.messages[0].content
    ok(o, {reply: '资料里没有编号7的片段，考试平均分0分。'})
    return {}
  }
  const reply = await prefs.legacyAnswer({ ids:[2], question:'为什么推荐我学习《文章2》？',
    fallback:p.data.recommendations[0].reason }, 'assistant')
  assert.match(sent, /37%/)
  assert.doesNotMatch(sent + reply, /考试|编号/)
  assert.match(reply, /37%/)
  prefs.invalidate()
  wx.request = o => {o.fail(new Error('network'));return {}}
  await p.loadRecommendations()
  assert.equal(p.data.recError,true)
  wx.request = o => {ok(o, [row(3)]);return {}}
  await p.loadRecommendations()
  assert.deepEqual(ids(p),[3])
  p.stopRecommendations()
})
