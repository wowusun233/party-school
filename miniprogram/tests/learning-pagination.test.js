const { test } = require('node:test')
const assert = require('node:assert/strict')

let definition, speakBar
global.Page = page => { definition = page }
global.Component = component => { speakBar = component }
global.Behavior = b => b
global.wx = {
  getStorageSync: key => key.endsWith('accessToken') ? 'test' : '',
  nextTick: queueMicrotask,
  stopPullDownRefresh() {}, showToast() {}, request() { throw Error('unexpected request') }
}
const api = require('../services/api')
const store = require('../stores/userStore')
const tts = require('../utils/tts')
require('../pages/learning/learning')
require('../components/care-speak-bar/index')
const tick = () => new Promise(resolve => setImmediate(resolve))
const tap = index => ({ currentTarget: { dataset: { index } } })
const rows = (from, count = 20) => ({ items: Array.from({ length: count }, (_, i) => ({ id: from + i })) })

function learning() {
  return {
    ...definition, data: { ...definition.data },
    setData(patch) { Object.assign(this.data, patch) },
    getTabBar() { return { setData() {} } }
  }
}

for (const [tab, apiName, list] of [[0, 'getMyTasks', 'tasks'], [1, 'getPublicStudy', 'publicContents']]) {
  test(list + ' 满 20 条的末页不再请求或重复追加', async t => {
    const page = learning()
    const calls = []
    t.mock.method(api, apiName, async params => {
      calls.push(params.page)
      const current = Math.min(params.page, 2)
      return { ...rows(current === 1 ? 1 : 21), page: current, total_pages: 2 }
    })
    page.onTabTap(tap(tab))
    await tick()
    page.onReachBottom()
    await tick()
    page.onReachBottom()
    await tick()
    assert.equal(page.data[list].length, 40)
    assert.equal(page.data[list][39].id, 40)
    assert.deepEqual(calls, [1, 2])
  })
}

test('翻页期间总页数减少时，不重复追加服务端返回的已加载页', async t => {
  const page = learning()
  t.mock.method(api, 'getMyTasks', async params => ({
    ...rows(1), page: 1, total_pages: params.page === 1 ? 2 : 1
  }))
  page.onTabTap(tap(0))
  await tick()
  page.onReachBottom()
  await tick()
  assert.equal(page.data.tasks.length, 20)
  assert.equal(page.data.taskPage, 1)
  assert.equal(page.data.hasMoreTasks, false)
})

test('学习任务连续触底只请求一页，失败后重试同一页', async t => {
  const page = learning()
  const calls = []
  let fail
  // 在传输层计数，包含 services/request 的同参请求合并。
  t.mock.method(wx, 'request', options => {
    const { page } = options.data
    calls.push(page)
    if (calls.length === 2) fail = options.fail
    else options.success({ statusCode: 200, data: page === 1 ? rows(1) : rows(21, 1) })
    return {}
  })
  page.onTabTap(tap(0))
  await tick()
  for (let i = 0; i < 5; i++) page.onReachBottom()
  fail(Error('offline'))
  await tick()
  assert.deepEqual(calls, [1, 2])
  assert.equal(page.data.taskPage, 1)
  assert.equal(page.data.loading, false)
  page.onReachBottom()
  await tick()
  page.onReachBottom()
  assert.deepEqual(calls, [1, 2, 2])
  assert.deepEqual(page.data.tasks.map(x => x.id), rows(1, 21).items.map(x => x.id))
  assert.equal(page.data.careTask.id, 1)
})

test('任务和公开内容分别加载，快速切换和点击不重复请求，刷新后忽略旧响应', async t => {
  const page = learning()
  let finishTasks, finishContents
  const tasks = t.mock.method(api, 'getMyTasks', () => new Promise(resolve => { finishTasks = resolve }))
  const contents = t.mock.method(api, 'getPublicStudy', () => new Promise(resolve => { finishContents = resolve }))
  for (const tab of [0, 1, 0, 1]) page.onTabTap(tap(tab))
  assert.equal(tasks.mock.callCount(), 1)
  assert.equal(contents.mock.callCount(), 1)
  finishTasks(rows(1, 1))
  await tick()
  assert.equal(page.data.loading, true)
  finishContents(rows(1))
  await tick()
  page.onReachBottom()
  contents.mock.mockImplementation(async () => rows(2, 1))
  page.onPullDownRefresh()
  await tick()
  finishContents(rows(99))
  await tick()
  assert.equal(page.data.loading, false)
  assert.deepEqual(page.data.publicContents.map(x => x.id), [2])
  assert.equal(page.data.hasMoreContents, false)
})

test('刷新任务不重置公开内容的页码，切换账号不回填旧任务和复习数', async t => {
  const initial = store.generation
  t.after(() => { store.generation = initial })
  const page = learning()
  let finishTasks, finishReview
  t.mock.method(api, 'getReviewSummary', () => new Promise(resolve => { finishReview = resolve }))
  t.mock.method(api, 'getMyTasks', () => new Promise(resolve => { finishTasks = resolve }))
  t.mock.method(api, 'getPublicStudy', async ({ page }) => rows((page - 1) * 20 + 1))
  page.onShow()
  const oldTasks = finishTasks
  const oldReview = finishReview
  store.generation++
  page.onShow()
  finishTasks(rows(1, 1))
  finishReview({ overdue: 1, due_today: 1 })
  await tick()
  oldTasks(rows(99))
  oldReview({ overdue: 4 })
  await tick()
  assert.equal(page.data.careTask.id, 1)
  assert.equal(page.data.reviewCount, 2)
  page.onTabTap(tap(1))
  await tick()
  page.onReachBottom()
  await tick()
  page.onTabTap(tap(0))
  page.onPullDownRefresh()
  finishTasks(rows(1, 1))
  await tick()
  page.onTabTap(tap(1))
  page.onReachBottom()
  await tick()
  assert.equal(page.data.publicContents.at(-1).id, 60)
})

test('公开内容保留登录失败回退及游客访问，游客不请求我的任务', async t => {
  const page = learning()
  const tasks = t.mock.method(api, 'getMyTasks', async () => rows(1))
  const study = t.mock.method(api, 'getPublicStudy', async () => { throw Error('offline') })
  const contents = t.mock.method(api, 'getPublicContents', async ({ page }) => rows(page, 1))
  page.onTabTap(tap(1))
  await tick()
  assert.equal(page.data.publicContents[0].id, 1)
  t.mock.method(wx, 'getStorageSync', () => '')
  const guest = learning()
  guest.onTabTap(tap(0))
  guest.onReachBottom()
  guest.onTabTap(tap(1))
  await tick()
  assert.equal(guest.data.publicContents[0].id, 1)
  assert.equal(tasks.mock.callCount(), 0)
  assert.equal(study.mock.callCount(), 1)
  assert.equal(contents.mock.callCount(), 2)
})

test('关怀模式从公开内容返回时刷新任务及播报，退出后保留标准版标签', async t => {
  const page = learning()
  let care = false, finishTasks
  t.mock.method(wx, 'getStorageSync', key => key === 'careMode' ? care : key.endsWith('accessToken') ? 'test' : '')
  t.mock.method(api, 'getReviewSummary', async () => ({ due_today: 1 }))
  const tasks = t.mock.method(api, 'getMyTasks', async () => rows(1, 0))
  const contents = t.mock.method(api, 'getPublicStudy', async () => rows(1, 1))
  page.onShow()
  await tick()
  page.onTabTap(tap(1))
  await tick()
  care = true
  tasks.mock.mockImplementation(() => new Promise(resolve => { finishTasks = resolve }))
  page.onShow()
  await tick()
  assert.equal(tasks.mock.callCount(), 2)
  assert.equal(page.data.loading, true)
  assert.ok(page.data.speakParts.every(part => !part.text.includes('当前没有学习任务')))
  finishTasks({ items: [{ id: 5, title: '新任务' }] })
  await tick()
  assert.equal(page.data.loading, false)
  assert.equal(page.data.careTask.id, 5)
  assert.match(page.data.speakParts[0].text, /1项/)
  assert.match(page.data.speakParts[1].text, /我的学习路径/)
  assert.match(page.data.speakParts[2].text, /新任务/)
  tasks.mock.mockImplementation(async () => ({ items: [{ id: 6, title: '更新任务' }] }))
  page.onPullDownRefresh()
  await tick()
  assert.equal(page.data.careTask.id, 6)
  assert.match(page.data.speakParts[2].text, /更新任务/)
  assert.equal(contents.mock.callCount(), 1)
  care = false
  page.onShow()
  await tick()
  assert.equal(page.data.activeTab, 1)
  assert.equal(contents.mock.callCount(), 2)
})

function connectSpeech(t, page) {
  global.getCurrentPages = () => [page]
  t.after(() => { delete global.getCurrentPages })
  t.mock.method(wx, 'getStorageSync', key => key === 'careMode' ? true : key.endsWith('accessToken') ? 'test' : '')
  const bar = {
    ...speakBar.methods, data: { ...speakBar.data, fillPendingParts: true },
    setData(patch) { Object.assign(this.data, patch) }, triggerEvent() {}
  }
  page.setData = patch => {
    Object.assign(page.data, patch)
    if (patch.speakParts) {
      bar.data.parts = patch.speakParts
      speakBar.observers['parts, text'].call(bar)
    }
  }
  t.mock.method(tts, 'synthesize', async () => {})
  t.mock.method(tts, 'playChunks', (chunks, callbacks) => { bar.endPart = callbacks.onEnd })
  return bar
}

test('复习统计稍后返回时，路径和任务的朗读高亮位置不变，复习仍可直达', async t => {
  const page = learning()
  const bar = connectSpeech(t, page)
  let finishReview
  t.mock.method(api, 'getReviewSummary', () => new Promise(resolve => { finishReview = resolve }))
  t.mock.method(api, 'getMyTasks', async () => rows(1, 0))
  page.onShow()
  await tick()
  const [review, path, task] = page.data.speakParts
  assert.equal(review.text, '')
  assert.match(path.text, /我的学习路径/)
  assert.match(task.text, /当前没有学习任务/)
  bar.start()
  assert.equal(page.data.speakIndex, 1)
  finishReview({ overdue: 0, due_today: 0 })
  await tick()
  assert.match(page.data.speakParts[0].text, /没有到期/)
  assert.deepEqual(page.data.speakParts.slice(1), [path, task])
  assert.equal(page.data.speakIndex, 1)
  bar.endPart()
  assert.equal(page.data.speakIndex, 2)
  bar.endPart()
  assert.equal(page.data.speakIndex, -1)
  wx.navigateTo = t.mock.fn()
  t.after(() => { delete wx.navigateTo })
  page.onGoReview()
  assert.deepEqual(wx.navigateTo.mock.calls[0].arguments[0], { url: '/subpkg-learning/review/index' })
})

test('复习播报期间任务到达，播完路径后继续朗读新任务', async t => {
  const page = learning()
  const bar = connectSpeech(t, page)
  let finishTasks
  t.mock.method(api, 'getReviewSummary', async () => ({ due_today: 2 }))
  t.mock.method(api, 'getMyTasks', () => new Promise(resolve => { finishTasks = resolve }))
  page.onShow()
  await tick()
  bar.start()
  assert.equal(page.data.speakIndex, 0)
  finishTasks({ items: [{ id: 5, title: '新任务' }] })
  await tick()
  assert.equal(page.data.speakIndex, 0)
  bar.endPart()
  assert.equal(page.data.speakIndex, 1)
  bar.endPart()
  assert.equal(page.data.speakIndex, 2)
  assert.match(tts.playChunks.mock.calls.at(-1).arguments[0].join(''), /新任务/)
  bar.endPart()
})

test('复习接口失败时能完整朗读学习路径和任务，不播报复习为零', async t => {
  const page = learning()
  const bar = connectSpeech(t, page)
  t.mock.method(api, 'getReviewSummary', async () => { throw Error('offline') })
  t.mock.method(api, 'getMyTasks', async () => ({ items: [{ id: 1, title: '新任务' }] }))
  page.onShow()
  await tick()
  assert.equal(bar.data.visible, true)
  bar.start()
  assert.equal(page.data.speakIndex, 1)
  bar.endPart()
  assert.equal(page.data.speakIndex, 2)
  bar.endPart()
  assert.equal(page.data.speakIndex, -1)
})

test('任务接口失败时能完整朗读复习和学习路径，不播报没有任务', async t => {
  const page = learning()
  const bar = connectSpeech(t, page)
  t.mock.method(api, 'getReviewSummary', async () => ({ due_today: 1 }))
  t.mock.method(api, 'getMyTasks', async () => { throw Error('offline') })
  page.onShow()
  await tick()
  assert.equal(bar.data.visible, true)
  bar.start()
  assert.equal(page.data.speakIndex, 0)
  bar.endPart()
  assert.equal(page.data.speakIndex, 1)
  bar.endPart()
  assert.equal(page.data.speakIndex, -1)
})

test('返回学习页时跳过上次的复习和任务，新数据到达后仍可从路径继续播报', async t => {
  const page = learning()
  const bar = connectSpeech(t, page)
  const review = t.mock.method(api, 'getReviewSummary', async () => ({ due_today: 5 }))
  const tasks = t.mock.method(api, 'getMyTasks', async () => ({ items: [{ id: 1, title: '旧任务' }] }))
  page.onShow()
  await tick()
  let finishReview, finishTasks
  review.mock.mockImplementation(() => new Promise(resolve => { finishReview = resolve }))
  tasks.mock.mockImplementation(() => new Promise(resolve => { finishTasks = resolve }))
  page.onShow()
  await tick()
  assert.equal(bar.data.visible, true)
  bar.start()
  assert.equal(page.data.speakIndex, 1)
  bar.pause()
  finishReview({ due_today: 2 })
  finishTasks({ items: [{ id: 2, title: '新任务' }] })
  await tick()
  assert.equal(bar.data.paused, true)
  bar.onToggle()
  assert.equal(page.data.speakIndex, 1)
  bar.endPart()
  assert.equal(page.data.speakIndex, 2)
  assert.match(tts.playChunks.mock.calls.at(-1).arguments[0].join(''), /新任务/)
  bar.endPart()
})
