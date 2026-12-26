const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const storage = new Map()
let definition
global.Behavior = b => b
global.Page = p => { definition = p }
global.wx = {
  getStorageSync: key => structuredClone(storage.get(key)),
  setStorageSync: (key, data) => storage.set(key, structuredClone(data)),
  removeStorageSync: key => storage.delete(key),
  showModal: opts => opts.success({ confirm: true }),
  showToast() {}, pageScrollTo() {}, stopPullDownRefresh() {}
}
const credentials = require('../services/session-credentials')
const store = require('../stores/userStore')
const { observeReview, latestReview } = require('../services/review-signal')
const model = require('../subpkg-learning/adaptive/model')
require('../subpkg-learning/adaptive/index')
const tap = dataset => ({ currentTarget: { dataset } })
const pick = value => ({ detail: { value: String(value) }, ...tap({}) })
const step = index => tap({ index: String(index) })
const exercise = mode => tap({ mode })
const key = credentials.storageKey('adaptive:9:15')
function page(assignment) {
  const p = {
    ...definition, data: structuredClone(definition.data),
    setData(patch) {
      for (const [key, value] of Object.entries(patch)) {
        const parts = key.split('.')
        const last = parts.pop()
        parts.reduce((obj, prop) => obj[prop], this.data)[last] = value
      }
    }
  }
  p.onLoad({ assignment })
  return p
}
function topic(id, name, params) {
  return {
    id, name, kind: 'manual', version: 0, prerequisites: [], articles: [], rules: [],
    question_count: 1, mastery: null, previous_mastery: null, samples: 0, due: 0, interval_days: null,
    due_at: null, recall: null, stability: null, mean_difficulty: 0, calibrated_items: 0, advice: '', ...params
  }
}
function profile() {
  return {
    ability: null, ability_samples: 2, calibrated: false, due: 1, available: 3, active_session_id: null,
    topics: [topic('point:1', '请假程序'), topic('point:2', '申请时限', {
      prerequisites: ['point:1'], mastery: .42, previous_mastery: .73, samples: 2, due: 1, version: 31,
      interval_days: 3, stability: 2.5, recall: .9, due_at: '2026-11-30T17:30:00Z',
      articles: [{ id: 5, title: '时限说明', task_id: 8 }],
      rules: [
        { study_id: 7, study_status: 'due', title: '校规', old_label: '第一条', new_label: '第二条',
          effective_date: '2026-12-01', completed: 1, passed: 1, analysis: '内部备注' },
        { study_id: null, title: '未授权标题', study_status: null, assigned: 0 }
      ]
    }), topic('point:3', '时限豁免', { prerequisites: ['point:2'] })]
  }
}

function session() {
  return {
    id: 15, user_id: 9, mode: 'topic', completed: false,
    items: ['single_choice', 'multi_choice', 'true_false'].map((question_type, i) => ({
      question_type, id: i + 1, stem: '练习题' + i,
      calibrated: i === 1, difficulty: .42, revised: i === 2,
      options: i === 2 ? [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }]
        : ['甲', '乙', '丙'].map((text, n) => ({ key: 'ABC'[n], text })),
      // 接口异常多给的反馈也不能交给展示层或语音。
      answer: ['B', 'A,C', 'A'][i], correct_answer: ['A', 'AC', '正确'][i],
      is_correct: i > 0, analysis: '仅限结算后', rating: i === 0 ? 1 : 3
    })),
    plan: { generations: 14, coverage: .75, mean_difficulty: -1.32, revised_count: 1, repeated_count: 2 },
    updates: [{ id: 'point:2', name: '申请时限', mastery: .89, interval_days: 6, due_at: '2026-12-11T21:00:00Z' }]
  }
}
function complete(s) { Object.assign(s, { completed: true, correct: 2 }) }
function mock(handler) {
  wx.request = req => {
    const url = req.url.split('/api/v1')[1]
    assert.equal(req.header.Authorization, 'Bearer user')
    assert.ok(url.startsWith('/adaptive/'), url)
    const data = handler(req.method + ' ' + url, req.data, req)
    if (data !== undefined) req.success({ statusCode: 200, data: structuredClone(data) })
  }
}
beforeEach(() => {
  storage.clear()
  credentials.save('user')
  wx.setStorageSync('careMode', true)
  wx.setStorageSync('careFontScale', 5)
  wx.showModal = opts => opts.success({ confirm: true })
})

test('图谱先修、后续和可见资料可达，旧版掌握与当前估计分开', async () => {
  mock(route => { assert.equal(route, 'GET /adaptive/me'); return profile() })
  const p = page()
  await p.onShow()
  assert.equal(p.data.careRootClass, 'care care-fs-5')
  const { topic } = p.data.view
  assert.equal(topic.mastery, '42%')
  assert.equal(topic.prior, '73%')
  assert.equal(topic.recall, '90%')
  assert.match(topic.schedule, /2026-12-01 01:30/)
  assert.equal(topic.prerequisites[0].name, '请假程序')
  assert.equal(topic.next[0].name, '时限豁免')
  assert.equal(topic.revised, true)
  assert.ok(!('rules' in topic))
  assert.equal(topic.articles[0].url, '/subpkg-learning/content-detail/index?content_id=5&task_id=8')
  assert.doesNotMatch(JSON.stringify(p.data), /校规|未授权标题|内部备注/)
  p.onTopic(tap({ id: 'point:1' }))
  assert.equal(p.data.view.topic.id, 'point:1')
  p.onTopic(pick(2))
  assert.equal(p.data.view.topic.id, 'point:3')
})

test('忽略旧补学参数和提示，优先展示到期知识点，并正常朗读其他学习建议', async () => {
  const me = profile()
  Object.assign(me.topics[0], { due: 1, advice: '可先复习请假程序。' })
  Object.assign(me.topics[1], { due: 0, advice: '先做已到期的七日复测。' })
  me.topics[2].advice = '先对照新旧条款，再完成修订补学。'
  delete me.topics[2].rules
  mock(() => me)
  const p = page('7')
  await p.onShow()
  assert.equal(p.data.view.topic.id, 'point:1')
  assert.match(JSON.stringify(p.data.speakParts), /可先复习请假程序/)
  for (const id of ['point:2', 'point:3']) {
    p.onTopic(tap({ id }))
    assert.ok(p.data.view.topic.advice)
    assert.doesNotMatch(JSON.stringify(p.data), /补学|复测|校规|revisions/)
  }
})

test('稀疏样本不展示假精度，区分未评估、零值、空题库和不同量尺', () => {
  const s = profile()
  s.ability = 2.1
  assert.match(model.pathView(s).ability, /5 道不同题目.*答对和答错/)
  assert.doesNotMatch(model.pathView(s).ability, /2\.10/)
  s.calibrated = true
  assert.match(model.pathView(s).ability, /2.10/)
  s.topics[0].mastery = .25
  assert.equal(model.pathView(s, 'point:1').topic.mastery, '待练习')
  Object.assign(s.topics[0], { samples: 2, mastery: 0 })
  assert.equal(model.pathView(s, 'point:1').topic.mastery, '0%')
  const empty = model.pathView({ ...s, due: 0, available: 0, topics: [] })
  assert.equal(empty.topic, null)
  assert.match(empty.summary, /暂无/)
  assert.doesNotMatch(JSON.stringify(empty), /NaN|undefined/)
})

test('专项练习、断点恢复、多选与提交确认，结算前无答案，交卷后可查看更新', async () => {
  await observeReview(Promise.resolve({ due_today: 1, overdue: 0 }))
  const me = profile(), s = session()
  let starts = 0, submissions = 0
  mock((route, body) => {
    if (route === 'GET /adaptive/me') return me
    if (route === 'POST /adaptive/practice') {
      assert.deepEqual(body, { mode: 'topic', topic_id: 'point:2', count: 3 })
      starts++
      me.active_session_id = s.id
      return s
    }
    if (route === 'GET /adaptive/practice/15') return s
    assert.equal(route, 'POST /adaptive/practice/15/submit')
    submissions++
    assert.deepEqual(body, { answers: { 1: 'B', 2: 'A,C', 3: 'A' }, ratings: { 1: 2, 2: 3 } })
    complete(s)
    me.active_session_id = null
    me.topics[1].mastery = .89
    return s
  })
  const p = page()
  await p.onShow()
  p.onCount(pick(1))
  await Promise.all([p.onPractice(exercise('topic')), p.onPractice(exercise('topic'))])
  assert.equal(starts, 1)
  assert.doesNotMatch(JSON.stringify(p.data), /练习题1|仅限结算后|correct_answer|is_correct|旧版/)
  assert.throws(() => model.resultView(s))
  p.onPick(step(1))
  p.onRate(tap({ rating: 2 }))
  await p.onSubmit()
  assert.equal(submissions, 0)
  assert.deepEqual(storage.get(key), { answers: { 1: 'B' }, ratings: { 1: 2 } })
  p.onUnload()

  const resumed = page()
  await resumed.onShow()
  assert.equal(resumed.data.view.active, 15)
  await resumed.onPractice(tap({}))
  assert.equal(resumed.data.view.index, 1)
  resumed.onPick(step(2))
  resumed.onPick(step(0))
  resumed.onRate(tap({ rating: '3' }))
  resumed.onStep(step(2))
  resumed.onPick(step(0))
  assert.equal(resumed.data.view.remaining, 0)
  wx.showModal = opts => opts.success({ confirm: false })
  await resumed.onSubmit()
  assert.equal(submissions, 0)
  assert.equal(latestReview().dueToday, 1)
  wx.showModal = opts => opts.success({ confirm: true })
  await Promise.all([resumed.onSubmit(), resumed.onSubmit()])
  assert.equal(submissions, 1)
  assert.equal(latestReview(), null)
  const result = resumed.data.view
  assert.equal(result.mode, 'result')
  assert.equal(result.plan.coverage, '75%')
  assert.equal(result.plan.generations, 14)
  assert.equal(result.items[1].expected, 'A · 甲、C · 丙')
  assert.equal(result.items[2].expected, 'A · 正确')
  assert.equal(result.updates[0].mastery, '42% → 89%')
  assert.match(result.updates[0].schedule, /2026-12-12 05:00/)
  assert.match(JSON.stringify(resumed.data.speakParts), /仅限结算后/)
  assert.ok(!storage.has(key))
  await resumed.onReturn(tap({ id: 'point:2' }))
  assert.equal(resumed.data.view.topic.mastery, '89%')
})

test('过期练习不能再次提交。本机其他账号草稿不会混入，换账号后旧请求不能覆盖', async () => {
  const me = profile(), s = session()
  s.items = s.items.slice(0, 1)
  wx.setStorageSync(credentials.storageKey('adaptive:10:15'), { answers: { 1: 'A' } })
  mock((route, body, req) => {
    if (route === 'GET /adaptive/me') return me
    if (route.endsWith('/submit')) {
      req.success({ statusCode: 409, data: { detail: '该题已到期' } })
      return
    }
    assert.deepEqual(body, { mode: 'due', count: 5 })
    return s
  })
  const p = page()
  await p.onShow()
  await p.onPractice(exercise('due'))
  assert.equal(p.data.view.answered, false)
  p.onPick(step(1))
  await p.onSubmit()
  assert.match(p.data.error, /已变化/)
  assert.ok(!storage.has(key))
  await p.load()
  assert.equal(p.data.view.mode, 'path')

  let pending
  mock((_, body, req) => { pending = req })
  const request = p.load()
  store.generation++
  pending.success({ statusCode: 200, data: me })
  await request
  assert.doesNotMatch(JSON.stringify(p.data), /请假程序|时限说明/)
})

test('交卷时断网只重读，不自动重交。恶意和过期草稿字段被丢弃', async () => {
  await observeReview(Promise.resolve({ due_today: 2, overdue: 0 }))
  const s = session()
  assert.deepEqual(model.validDraft(s, { answers: { 1: 'A,B', 2: 'Z', 3: 'B', 4: 'E' },
    ratings: { 1: 1, 2: 1, 3: 9 } }), { answers: { 3: 'B' }, ratings: {} })
  s.items = s.items.slice(0, 1)
  let submissions = 0
  mock((route, body, req) => {
    if (route === 'GET /adaptive/me') return profile()
    if (route === 'POST /adaptive/practice') {
      assert.deepEqual(body, { mode: 'personal', count: 5 })
      return s
    }
    if (route === 'POST /adaptive/practice/15/submit') {
      submissions++
      complete(s)
      req.fail({ errMsg: 'timeout' })
      return
    }
    assert.equal(route, 'GET /adaptive/practice/15')
    return s
  })
  const p = page()
  await p.onShow()
  await p.onPractice(exercise('personal'))
  p.onPick(step(1))
  await p.onSubmit()
  assert.ok(p.data.error)
  assert.equal(latestReview().dueToday, 2)
  await p.load()
  assert.equal(submissions, 1)
  assert.equal(p.data.view.mode, 'result')
  assert.equal(latestReview(), null)
})

test('注册、导航与 WXML 事件完整，关怀语音开关可用', () => {
  const app = require('../app.json')
  assert.ok(app.subPackages.find(p => p.root === 'subpkg-learning').pages.includes('adaptive/index'))
  const read = file => fs.readFileSync(require.resolve('../' + file + '.wxml'), 'utf8')
  for (const file of ['pages/learning/learning', 'pages/exams/exams', 'subpkg-learning/review/index']) {
    assert.match(read(file), /components\/adaptive-entry.wxml/)
  }
  assert.match(read('components/adaptive-entry'), /subpkg-learning\/adaptive\/index/)
  const review = read('subpkg-learning/review/index')
  assert.ok(review.indexOf('开始复习') < review.indexOf('is="adaptiveEntry"'))
  const xml = read('subpkg-learning/adaptive/index')
  assert.match(xml, /巩固到期知识点/)
  assert.doesNotMatch(xml, /开始复习/)
  assert.doesNotMatch(xml, /补学|复测|topic\.rules/)
  for (const [, handler] of xml.matchAll(/bind(?:tap|change)="(\w+)"/g)) assert.equal(typeof definition[handler], 'function')
  assert.match(xml, /care-speak-bar/)
  assert.doesNotMatch(xml, /\{\{[^}]*\w+\(/)
})

test('管理员收到权限提示，不重试学员接口。到期但无可用题目仅提示看资料', async () => {
  const me = profile()
  me.topics[1].question_count = 0
  mock((route, _, req) => {
    assert.equal(route, 'GET /adaptive/me')
    req.success({ statusCode: 403, data: { detail: '该角色无权访问' } })
  })
  const p = page()
  await p.onShow()
  assert.equal(p.data.view.mode, 'blocked')
  assert.match(p.data.speakParts[0].text, /管理后台/)
  mock(route => {
    assert.equal(route, 'GET /adaptive/me')
    return me
  })
  await p.onPullDownRefresh()
  await p.onPractice(exercise('due'))
  assert.equal(p.data.view.due, 1)
  assert.equal(p.data.view.dueReady, 0)
})

test('学习依据、每题难度和选题参数按需展开，切换知识点或练习时收起，默认朗读不含术语', async () => {
  const s = session()
  mock(route => route === 'GET /adaptive/me' ? profile() : s)
  const p = page()
  const technical = /BKT|FSRS|IRT|知识图谱|遗传算法|项目反应理论|标定|记忆稳定性/
  const closed = () => {
    assert.equal(p.data.detailsOpen, false)
    assert.doesNotMatch(JSON.stringify(p.data.speakParts), technical)
  }
  await p.onShow()
  closed()
  assert.match(p.data.view.strength, /再练一练/)
  p.onToggleDetails()
  assert.equal(p.data.detailsOpen, true)
  p.onTopic(pick(0))
  closed()
  p.onToggleDetails()
  await p.onPractice(exercise('personal'))
  closed()
  p.onToggleDetails()
  assert.equal(p.data.detailsOpen, true)
  assert.doesNotMatch(JSON.stringify(p.data), /仅限结算后|correct_answer/)
  p.onStep(step(1))
  closed()
  p.onToggleDetails()
  complete(s)
  p.showSession(s)
  closed()
  p.onToggleDetails()
  assert.equal(p.data.detailsOpen, true)
  assert.equal(p.data.view.plan.generations, 14)
  p.onToggleDetails()
  closed()
  const xml = fs.readFileSync(require.resolve('../subpkg-learning/adaptive/index.wxml'), 'utf8')
  // 只看默认展示的内容，跳过需要展开才能看见的 view 或 text。
  const hidden = []
  for (const [token] of xml.matchAll(/<\/?(?:view|text)\b[^>]*>|[^<]+/g)) {
    if (token.startsWith('</')) hidden.pop()
    else if (token.startsWith('<')) hidden.push(token.includes('wx:if="{{detailsOpen}}"'))
    else if (!hidden.includes(true)) assert.doesNotMatch(token, technical)
  }
  assert.deepEqual(hidden, [])
})
