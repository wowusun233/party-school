const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const pages = {}
let def, url
const storage = {}
global.Behavior = b => b
global.Page = p => { def = p }
global.getApp = () => ({ globalData: {} })
global.wx = {
  getStorageSync: k => storage[k],
  setStorageSync: (k, v) => { storage[k] = v },
  showToast() {}, navigateTo(o) { url = o.url },
  showModal(o) { o.success({ confirm: true }) },
  nextTick(fn) { fn() }, pageScrollTo() {}, setKeepScreenOn() {}
}
const api = require('../services/api')
const tick = () => new Promise(resolve => setImmediate(resolve))
const tap = dataset => ({ currentTarget: { dataset } })
for (const path of ['subpkg-ai/evaluation', 'subpkg-ai/evaluation-history',
  'subpkg-ai/recommendations', 'subpkg-learning/review']) {
  require('../' + path + '/index.js')
  pages[path.split('/')[1]] = { ...def, path, setData(patch) {
    Object.keys(patch).forEach(k => {
      const [key, sub] = k.split('.')
      if (sub) this.data[key][sub] = patch[k]
      else this.data[key] = patch[k]
    })
  } }
}

test('百分制低分、趋势顺序、历史删除及报告跳转', async () => {
  const p = pages.evaluation
  for (const score of [0, 1, 8, 10, 11, 87.5]) {
    p.renderEvaluation({ composite_score: score })
    assert.equal(p.data.totalScore, score)
  }
  let rows = [10, 8, 1].map(id => ({ id, composite_score: id, evaluation_date: '2026-12-01T18:01:00Z' }))
  api.getEvaluationHistory = async () => ({ evaluations: rows })
  api.deleteEvaluation = async id => { rows = rows.filter(r => r.id !== id) }
  const h = pages['evaluation-history']
  await h.loadHistory()
  assert.equal(typeof h.data.speakParts[1].text, 'string')
  assert.equal(h.data.history[0].displayDate, '2026-12-02 02:01')
  h.onDeleteTap(tap({ index: 0 }))
  await tick()
  h.onItemTap(tap({ index: 0 }))
  assert.match(url, /id=8$/)
  api.loadEvaluation = async dates => ({...rows[0],period_start:dates.start_date,period_end:dates.end_date})
  await p.loadLatestEvaluation()
  assert.deepEqual(p.data.trend.map(r => r.score), [1, 8])
  assert.equal(p.data.comparison, '较上次提升 7 分')
  p.onReview(tap({ topic: '党章党规' }))
  assert.ok(decodeURIComponent(url).endsWith('tab=quiz&topic=党章党规'))
})

test('推荐缓存按账号隔离，支持隐藏和撤销，替换不重复', async () => {
  const store = require('../stores/userStore')
  const prefs = require('../services/recommendations')
  const p = pages.recommendations
  store.data.userInfo = { id: 7 }
  storage.accessToken = 'test'
  let calls = 0
  wx.request = options => {
    calls++
    const omitted = options.data.exclude.split(',').map(Number)
    const data = [1, 2, 3].filter(id => !omitted.includes(id)).slice(0, 2)
      .map(id => ({ content_id: id, title: '文章' + id, reason: '未学习', content_type: 'article' }))
    options.success({ statusCode: 200, data })
    return {}
  }
  await p.loadRecommendations()
  await p.loadRecommendations()
  assert.equal(calls, 1)
  assert.equal(typeof p.data.speakParts[1].text, 'string')
  await p.loadRecommendations({ replaceId: 1 })
  assert.deepEqual(p.data.recommendations.map(r => r.content_id), [3, 2])
  prefs.hide(1)
  assert.equal((await prefs.load())[0].content_id, 2)
  store.data.userInfo = { id: 8 }
  assert.equal((await prefs.load())[0].content_id, 1)
  store.data.userInfo = { id: 7 }
  assert.equal((await prefs.load())[0].content_id, 2)
  prefs.undo(1)
  assert.equal((await prefs.load())[0].content_id, 1)
})

test('仅到期项可答题，题目可选原题或变式，连续复习后核对统计', async () => {
  const p = pages.review
  const { buildQueueScript } = require('../utils/voice-review')
  const q = { id: 9, question_type: 'single_choice', options: [{ key: 'A', text: '甲' }] }
  let items = [
    { id: 1, action: 'quiz', group: 'today', title: '题目', category: '党史', previous_answer: 'B',
      original: q, quiz: { ...q, id: 10, is_variant: true } },
    { id: 2, action: 'card', group: 'upcoming', title: '预告' },
    { id: 3, action: 'card', group: 'mastered', title: '已掌握' },
    { id: 4, action: 'card', group: 'today', title: '文章' }
  ]
  api.getReviewToday = async () => ({ items, completed_today: 4 - items.length, tomorrow: 1 })
  await p.load()
  assert.equal(p.data.available, 2)
  assert.equal(p.data.future.length, 1)
  assert.equal(buildQueueScript([{ key: 'mastered', items }, { key: 'upcoming', items }]).length, 0)
  p.onOpenQuiz(tap({ id: 1 }))
  assert.equal(p.data.quiz.question.id, 10)
  p.onCloseQuiz()
  p.onStart()
  assert.equal(p.data.quiz.question.id, 9)
  assert.equal(p.data.quiz.previous, 'B')
  p.onPickOption(tap({ key: 'A' }))
  api.submitReviewQuiz = async (id, body) => {
    assert.equal(body.question_id, 9)
    items = items.filter(i => i.id !== id)
    return { is_correct: true, correct_answer: 'A', mastered: true }
  }
  p.onSubmitQuiz(tap({}))
  await tick()
  p.onCloseQuiz(tap({ next: 1 }))
  await tick()
  assert.equal(p.data.progress, 50)
  api.finishReviewCard = async id => {
    items = items.filter(i => i.id !== id)
    return { next_interval_days: 3 }
  }
  await p.onFinishCard(tap({ id: 4 }))
  assert.equal(p.data.progress, 100)
  assert.equal(p.data.summary.accuracy, '100%')
  assert.equal(p.data.summary.total, 2)
  assert.equal(p.data.summary.mastered, '题目')
  p.onTab(tap({ tab: 'mastered' }))
  assert.equal(p.data.available, 0)
  assert.equal(p.data.groups[0].items.length, 1)
})

test('语音卡片只有完整听完才记一次，跳过和过期回调不推进', async () => {
  const p = pages.review
  const card = { id: 4, type: 'card', title: '要点' }
  let count = 0
  p._items = { 4: card }
  p._cardSeq = 2
  p.setData({ reviewVoiceMode: true, reviewScript: [card], reviewIndex: 0 })
  api.finishReviewCard = async () => { count++; return { mastered: false } }
  p.reviewGoNext = () => p.setData({ reviewIndex: 1 })
  await p.completeSpokenCard(card, 1)
  assert.equal(count, 0)
  await Promise.all([p.completeSpokenCard(card, 2), p.completeSpokenCard(card, 2)])
  assert.equal(count, 1)
})

test('四页模板标签配对，所有操作都有对应处理函数', () => {
  for (const p of Object.values(pages)) {
    const xml = fs.readFileSync(require.resolve('../' + p.path + '/index.wxml'), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    const stack = []
    for (const m of xml.matchAll(/<(\/?)([\w-]+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
      if (m[1]) assert.equal(stack.pop(), m[2], p.path)
      else if (!m[3].trim().endsWith('/')) stack.push(m[2])
    }
    assert.deepEqual(stack, [])
    for (const [, handler] of xml.matchAll(/(?:bind|catch)\w+="(\w+)"/g)) {
      assert.ok(p[handler] || p.behaviors.some(b => b.methods && b.methods[handler]), handler)
    }
  }
})

test('缺失评分和有效零分在报告、历史和语音中保持区分', async () => {
  const item = {id: 10, composite_score: null, dimensions: { 学习投入度: null, 知识掌握度: 0 }}
  pages.evaluation.renderEvaluation(item)
  assert.equal(pages.evaluation.data.missing, true)
  assert.deepEqual(pages.evaluation.data.trend, [])
  assert.match(pages.evaluation.data.speakText, /暂无综合分/)
  const h = pages['evaluation-history']
  api.getEvaluationHistory = async () => ({ evaluations: [item] })
  await h.loadHistory()
  assert.equal(h.data.history[0].totalScore, '—')
  assert.equal(h.data.history[0].dimensions.length, 1)
  assert.equal(h.data.history[0].dimensions[0].percent, 0)
  assert.match(h.data.speakParts[1].text, /暂无综合分/)
})

test('雷达图随报告从五维恢复六维，历史快照不变，零分保留', () => {
  const page = { ...pages.evaluation, data: {}, setData(patch, done) { Object.assign(this.data, patch); done?.() } }
  const old = { composite_score: null, dimensions: { 学习投入度: 60, 知识掌握度: 0, 任务完成度: 70,
    考试表现力: null, 学习持续性: 75, 综合素养: 50 } }
  const latest = { composite_score: 75, dimensions: { ...old.dimensions, 考试表现力: 80 } }
  const labels = []
  const ctx = new Proxy({ fillText: label => labels.push(label) }, {
    get: (target, key) => target[key] || (() => {})
  })
  const original = global.wx
  global.wx = { ...original, getSystemInfoSync: () => ({ pixelRatio: 1 }),
    createSelectorQuery: () => ({
      select() { return this }, fields() { return this },
      exec(cb) { cb([{node: {getContext: () => ctx}}]) }
    }) }
  try {
    for (const report of [old, latest, old]) {
      labels.length = 0
      page.renderEvaluation(report, report === latest ? [latest, old] : [old])
      assert.equal(page.data.radarTitle, report === old ? '五维能力雷达图' : '六维能力雷达图')
      assert.equal(labels.length, report === old ? 5 : 6)
      assert.equal(labels.includes('表现力'), report === latest)
      assert.ok(labels.includes('掌握度'))
      assert.equal(page.data.showPrevious, false)
    }
    const legacy = Object.entries(old.dimensions).map(([name, score]) => ({name, score}))
    assert.deepEqual(page.parseBarData(legacy).map(d => d.percent), [60, 0, 70, 75, 50])
  } finally {
    global.wx = original
  }
})

test('旧报告按正式交卷时间过滤考试轴，保留真实0分，排除练习和后续交卷', async () => {
  const { prepareReports, displayReport } = require('../subpkg-ai/report-dimensions')
  const old = { period_start:'2026-12-01', period_end:'2026-12-17', evaluation_date:'2026-12-17T00:53:00Z',
    dimensions:{学习投入度:8, 知识掌握度:5, 任务完成度:21, 考试表现力:0, 学习持续性:15, 综合素养:10},
    comments:'正式考试次数为0，考试表现维度得分为零。' }
  const newer = {...old, evaluation_date:'2026-12-17T01:30:00Z', comments:''}
  const original = wx.request
  storage.accessToken = 'test'
  const graded = {test_id:2, status:'graded', total_score:0, max_score:100,submit_time:'2026-12-17T01:00:00Z'}
  const first = {...graded,submit_time:'2026-12-16T05:00:00Z'}
  const results = [graded, {...first, test_id:1}, {...first,status:'in_progress'},
    {...first, total_score:null}, {...first,submit_time:'2026-11-30T15:59:59Z'}]
  wx.request = o => {
    const items = o.url.includes('/results/my') ? results :
      [{id:1,test_type:'practice'},{id:2,test_type:'formal_exam'}]
    o.success({statusCode:200, data:{items,total:items.length}})
  }
  try {
    const [before, after] = await prepareReports([old, newer])
    assert.equal(before.exam_count, 0)
    assert.equal(after.exam_count, 1)
    assert.equal(after.dimensions.考试表现力, 0)
    assert.equal(old.dimensions.考试表现力, 0)
    assert.ok(!('考试表现力' in before.dimensions))
    const page = pages.evaluation
    page.renderEvaluation(before)
    assert.equal(page.data.radarTitle, '五维能力雷达图')
    assert.doesNotMatch(page.data.insight, /考试表现力/)
    assert.doesNotMatch(page.data.comments.join(''), /得分为零/)
    assert.equal(pages['evaluation-history'].normalizeDimensions(before.dimensions).length, 5)
    const fixed = displayReport({...old, evidence:{exam_count:0, details:[{name:'考试表现力',score:0}]}})
    assert.equal(fixed.evidence.details.length,0)
    assert.equal(displayReport({...old, evidence:{exam_count:1}}).dimensions.考试表现力,0)
  } finally { wx.request = original }
})

test('滚动区域只显示图表图片，屏幕外画布回调不能覆盖新报告', () => {
  const page = pages.evaluation
  const xml = fs.readFileSync(require.resolve('../subpkg-ai/evaluation/index.wxml'), 'utf8')
  const css = fs.readFileSync(require.resolve('../subpkg-ai/evaluation/index.wxss'), 'utf8')
  assert.match(css, /\.chart-staging\s*\{[^}]*position:\s*fixed;[^}]*left:\s*-200vw/)
  for (const name of ['radar','trend']) {
    assert.match(xml, new RegExp('<image [^>]*src="{{' + name + 'Image}}"'))
    assert.match(xml, new RegExp('<canvas [^>]*' + name + '-canvas chart-staging'))
  }
  const original = wx.canvasToTempFilePath
  let response
  wx.canvasToTempFilePath = options => { response = options.success }
  try {
    const v = page._chartVersion
    page.publishChart({width:600,height:600}, 'radar', v)
    page._chartVersion++
    response({tempFilePath:'old.png'})
    assert.notEqual(page.data.radarImage,'old.png')
    page.publishChart({width:600,height:600}, 'radar', v+1)
    response({tempFilePath:'new.png'})
    assert.equal(page.data.radarImage,'new.png')
  } finally { wx.canvasToTempFilePath = original }
})
