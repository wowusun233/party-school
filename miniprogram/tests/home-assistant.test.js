const { test } = require('node:test')
const assert = require('node:assert/strict')
let home, assistant, route, token
const app = { globalData: {} }
global.Behavior = b => b
global.Page = p => { home = p }
global.Component = c => { assistant = c }
global.getApp = () => app
global.getCurrentPages = () => [{ route }]
global.wx = {
  getStorageSync: k => k === 'accessToken' ? token : '',
  getWindowInfo: () => ({windowWidth: 375, windowHeight: 800})
}
require('../pages/index/index')
require('../components/ai-float/index')
const api = require('../services/api')
const ai = require('../utils/ai-float')
const store = require('../stores/userStore')
const setData = function (patch) { Object.assign(this.data, patch) }
const tap = tab => ({currentTarget:{dataset:{tab}}})
const tick = () => new Promise(resolve => setImmediate(resolve))

test('articles load for guests, switching to video resets category and refilters', async () => {
  const page = { ...home, data: {...home.data}, setData }
  api.getPublicContents = async () => ({ items: [
    ...[1,2,3,4].map(id => ({id, category_name:'reading', content_type:'article'})),
    {id:5, content_type:'video'}
  ] })
  await page.loadPublicContents()
  assert.equal(page.data.pubList.length, 3)
  await page.onLoadMore()
  assert.equal(page.data.pubList.length, 4)
  page.data.pubCat = 'reading'
  page.onPublicTab(tap('video'))
  assert.deepEqual(page.data.pubList.map(x=>x.id), [5])
  page.onFeedTab(tap('recs'))
  assert.equal(page.data.publicTab, 'video')
  page.onPublicTab(tap('article'))
  assert.equal(page.data.pubList.length, 3)
})

test('public list retries and permits paging when first page has no articles', async () => {
  const page = { ...home, data: {...home.data}, setData }
  api.getPublicContents = async () => { throw Error('network') }
  await page.loadPublicContents()
  assert.equal(page.data.pubError, true)
  api.getPublicContents = async ({page}) => ({page, total_pages:2, items:[{id:page,content_type:page===1?'video':'article'}]})
  await page.loadPublicContents()
  assert.equal(page.data.pubList.length,0)
  assert.equal(page.data.pubHasMore,true)
  await page.onLoadMore()
  assert.equal(page.data.pubList[0].id,2)
})

test('首页只发送可见卡片，展开后仍能按完整分类筛选和切换首图', async t => {
  const patches = []
  const page = { ...home, data: { ...home.data }, setData(patch) {
    patches.push(patch)
    Object.assign(this.data, patch)
  } }
  t.mock.method(api, 'getPublicContents', async () => ({
    items: Array.from({ length: 20 }, (_, i) => ({
      id: i, title: '文章' + i, category_name: i < 10 ? '甲' : '乙',
      cover_url: i >= 3 ? '/cover.png' : ''
    }))
  }))
  await page.loadPublicContents()
  const sent = patches.flatMap(patch => Object.values(patch).filter(Array.isArray).flat())
  assert.equal(sent.filter(item => item && item.id != null).length, 3)
  assert.deepEqual(page.data.pubCats, ['甲', '乙'])
  assert.equal(page.data.pubList.some(item => item._big), false)
  await page.onLoadMore()
  assert.equal(page.data.pubList.length, 20)
  assert.equal(page.data.pubList[3]._big, true)
  page.onPubCat({ currentTarget: { dataset: { c: '乙' } } })
  assert.deepEqual(page.data.pubList.map(item => item.id), [10, 11, 12])
  assert.equal(page.data.pubList.some(item => item._big), false)
})

test('学习页悬浮球默认避开学习入口，不改变其他页默认位置，拖动后仍沿用用户的位置', () => {
  route = 'pages/learning/learning'
  app.globalData.aiFloat = ai.defaultState()
  const c = { ...assistant.methods, data: { ...assistant.data, startAtBottom: true }, setData }
  c.syncFromGlobal()
  assert.equal(c.data.ballX, 375 - ai.BALL_SIZE - ai.MARGIN)
  assert.equal(c.data.ballY, 800 - 90 - ai.BALL_SIZE - ai.MARGIN)
  assert.equal(app.globalData.aiFloat.pos.y, ai.DEFAULT_Y)
  c.onBallMove({ detail: { source: 'touch', x: 28, y: 410 } })
  c.onBallEnd()
  c.syncFromGlobal()
  assert.equal(c.data.ballX, ai.MARGIN)
  assert.equal(c.data.ballY, 410)
})

test('assistant adapts to the page, toggles size and renders actionable tasks', async () => {
  token = 'session'
  route = 'pages/exams/exams'
  store.setUser({real_name:'小王'})
  app.globalData.aiFloat = ai.defaultState()
  const c = {...assistant.methods, data:{...assistant.data}, setData, abortRecording(){}}
  const unsub = ai.subscribe(() => c.syncFromGlobal())
  try {
    c.onOpen()
    assert.match(c.data.welcome,/小王/)
    assert.match(c.data.suggestions[0],/考前/)
    c.onResize()
    assert.equal(c.data.expanded,true)
    c.onClose()
    route = 'pages/index/index'
    c.onOpen()
    assert.equal(c.data.suggestions[0],'我的学习计划')
    api.getMyTasks = async () => ({items:[{id:8,title:'课程',my_progress_percent:25}]})
    c.data.draft = '我的学习任务'
    c.onSend()
    await tick()
    assert.equal(c.data.messages[1].tasks[0].progress,25)
    assert.equal(c.data.sending,false)
    api.getMyTasks = async () => { throw Error('network') }
    c.data.draft = '我的学习任务'
    c.onSend()
    await tick()
    assert.ok(c.data.messages[3].error)
    assert.equal(c.data.messages[3].content,'')
    api.getMyTasks = async () => ({items:[]})
    c.onRetry({currentTarget:{dataset:{index:3}}})
    await tick()
    assert.match(c.data.messages[5].content,/暂无符合条件/)
    const oldChat = api.chatWithAgent, oldRequest = wx.request
    const oldRecords = api.getMyRecords, oldEvaluation = api.getMyEvaluation
    let calls = 0
    try {
      wx.request = () => { calls++; throw Error('旧聊天流不应处理学习计划') }
      api.chatWithAgent = async () => { calls++; throw Error('不得回退旧聊天') }
      api.getMyRecords = async () => ({items:[{content_id:9,content_title:'未完成材料',status:'in_progress',duration_seconds:10}]})
      api.getMyEvaluation = async () => ({})
      c.data.draft = '我的学习计划'
      await c.onSend()
      assert.match(c.data.messages.at(-1).content,/今日学习计划/)
      assert.match(c.data.messages.at(-1).content,/未完成材料/)
      assert.equal(c.data.taskContext,false)
      api.getMyTasks = api.getMyRecords = api.getMyEvaluation = async () => { throw Error('offline') }
      c.data.draft = '我的学习计划'
      await c.onSend()
      assert.match(c.data.messages.at(-1).error,/学习计划暂时无法整理/)
      assert.equal(calls,0)
    } finally {
      api.chatWithAgent = oldChat; wx.request = oldRequest
      api.getMyRecords = oldRecords; api.getMyEvaluation = oldEvaluation
    }
  } finally { unsub() }
})

test('ranking precedes learning tasks and AI recommendations, followed by public media', () => {
  const xml = require('node:fs').readFileSync(require.resolve('../pages/index/index.wxml'), 'utf8')
  const rank = xml.indexOf('class="rank-card"')
  const tasks = xml.indexOf('data-tab="tasks"')
  const recs = xml.indexOf('data-tab="recs"')
  const article = xml.indexOf('data-tab="article"')
  assert.ok(rank >= 0 && rank < tasks && tasks < recs && recs < article)
  assert.match(xml.slice(tasks, recs), /学习任务/)
  assert.doesNotMatch(xml.slice(tasks, article), /学习计划|收起计划|项计划/)
  assert.ok(xml.includes('data-tab="video"'))
  assert.ok(!xml.includes('home-links'))
})

test('task card puts the same progress note as the copied text after the last task', async t => {
  token = 'session'
  route = 'pages/index/index'
  app.globalData.aiFloat = ai.defaultState()
  t.mock.method(api, 'getMyTasks', async () => ({items:[
    {id:1, title:'未获取进度'}, {id:2, title:'已知零进度', my_progress_percent:0}
  ]}))
  const c = {...assistant.methods, data:{...assistant.data}, setData, abortRecording(){}}
  const unsub = ai.subscribe(() => c.syncFromGlobal())
  try {
    c.onOpen()
    c.data.draft = '我的学习任务'
    await c.onSend()
    const answer = c.data.messages.at(-1)
    assert.equal(answer.taskNote, '温馨提示\n1 项任务的进度暂缺。')
    assert.ok(answer.content.endsWith('\n\n' + answer.taskNote))
    assert.doesNotMatch(answer.taskSummary, /温馨提示/)
    assert.deepEqual(answer.tasks.map(row => row.progress), [null, 0])
    const xml = require('node:fs').readFileSync(require.resolve('../components/ai-float/index.wxml'),'utf8')
    assert.match(xml,/class="af-task-link"[\s\S]*?\{\{item\.taskNote\}\}/)
    assert.doesNotMatch(xml,/task\.progressText\s*\|\|/)
  } finally { unsub() }
})

test('reference cards match pending citations, retain original numbers and toggle in place', () => {
  const c = { ...assistant.methods, data: {}, setData, _generation: store.generation, _pending: '][3]' }
  const sources = [1, 2, 3].map(content_id => ({ content_id, heading: '同名章节' }))
  app.globalData.aiFloat = { ...ai.defaultState(), messages: [
    { role: 'assistant', content: '答案[1', sourcesOpen: false }
  ] }
  c.attachSources(sources)
  const event = { currentTarget: { dataset: { index: 0 } } }
  c.onToggleSources(event)
  assert.deepEqual(c.data.messages[0].sources.map(s => [s.number, s.content_id]), [[1, 1], [3, 3]])
  assert.equal(c.data.messages[0].sourcesOpen, true)
  c.onToggleSources(event)
  assert.equal(app.globalData.aiFloat.messages[0].sourcesOpen, false)
  assert.equal(c.data.messages[0].sourcesOpen, false)
  c._pending = ''
  c.attachSources(sources)
  assert.equal(app.globalData.aiFloat.messages[0].sources.length, 0)
})
