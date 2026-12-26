const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

let definition, entry
const storage = { accessToken: 'session', careMode: true, careFontScale: 5 }
global.Behavior = b => b
global.Component = c => { entry = c }
global.Page = p => { definition = p }
global.wx = {
  getStorageSync: k => storage[k], showToast() {}, pageScrollTo() {}, stopPullDownRefresh() {}
}
const api = require('../services/api')
const store = require('../stores/userStore')
function page(path) {
  require('../' + path + '/index')
  const def = definition
  return () => ({ ...def, data: { ...def.data }, setData(patch) { Object.assign(this.data, patch) } })
}
const study = page('subpkg-learning/revisions')
const report = page('subpkg-ai/evaluation')
const practice = page('subpkg-exam/test-taking')
const score = page('subpkg-exam/test-result')
const review = page('subpkg-learning/review')
require('../components/revision-entry/index')

const card = {
  id: 12, title: '规则调整', old_label: '第二条', new_label: '第三条', old_text: '旧版条款', new_text: '新版条款',
  source: '修订通知', effective_date: '2026-12-01', status: 'pending', session: null, retest: null
}
const session = (id, total) => ({
  id, total, completed: false, result: null, items: Array.from({ length: total }, (_, index) => ({
    index, stem: '判断题' + index, answer: null, is_correct: null, correct_answer: null, analysis: null
  }))
})
const tap = answer => ({ currentTarget: { dataset: { answer } } })

test('补学使用业务凭据，逐题确认后可恢复，整组完成前页面和朗读均不含反馈', async () => {
  const current = { ...card }
  const calls = []
  wx.request = req => {
    calls.push(req.url)
    assert.equal(req.header.Authorization, 'Bearer session')
    if (req.url.endsWith('/revision-study/me')) {
      assert.equal(req.method, 'GET')
      return req.success({ statusCode: 200, data: [current] })
    }
    assert.equal(req.method, 'POST')
    if (req.url.endsWith('/revision-study/12/start')) {
      assert.deepEqual(req.data, {})
      if (current.status === 'due') current.retest = session(13, 1)
      else current.session = session(10, 3)
    } else {
      assert.ok(req.url.endsWith('/revision-study/12/answers'))
      const group = current.retest || current.session
      const next = group.items.find(q => q.answer == null)
      assert.deepEqual(req.data, { session_id: group.id, index: next.index, answer: '正确' })
      // 即使收到了单题反馈，页面也只能披露整组结算后的结果。
      Object.assign(next, { answer: '正确', correct_answer: '正确', is_correct: true, analysis: '解析示例' })
      if (group.items.every(q => q.answer)) {
        group.completed = true
        group.items.forEach((q, i) => { q.role = current.retest ? 'retest' : ['condition', 'base', 'paraphrase'][i] })
        group.result = { passed: true, paraphrase: !current.retest || null, condition: !current.retest || null, advice: '复习建议' }
        current.status = current.retest ? 'completed' : 'waiting'
        current.due_at = '2026-12-10T18:00:00Z'
      }
    }
    req.success({ statusCode: 200, data: current })
  }
  const p = study()
  p.onLoad({ id: '12' })
  await p.onShow()
  assert.equal(p.data.careRootClass, 'care care-fs-5')
  assert.deepEqual(p.data.view.versions.map(v => v.prefix + v.change + v.suffix), ['旧版条款', '新版条款'])
  await Promise.all([p.onConfirm(), p.onConfirm()])
  assert.equal(calls.length, 2)
  assert.equal(p.data.view.stem, '判断题0')
  assert.doesNotMatch(JSON.stringify(p.data), /判断题1|新版条款|correct_answer/)
  await p.onConfirm()
  assert.equal(calls.length, 2)
  p.onPick(tap('正确'))
  await Promise.all([p.onConfirm(), p.onConfirm()])
  assert.equal(calls.length, 3)
  p.onUnload()

  const resumed = study()
  resumed.onLoad({ id: '12' })
  await resumed.onShow()
  for (const i of [1, 2]) {
    assert.equal(resumed.data.view.stem, '判断题' + i)
    assert.equal(resumed.data.selected, '')
    assert.doesNotMatch(JSON.stringify(resumed.data), /解析示例|correct_answer|is_correct/)
    resumed.onPick(tap('正确'))
    await resumed.onConfirm()
  }
  assert.equal(resumed.data.view.mode, 'result')
  assert.deepEqual(resumed.data.view.results[0].items.map(q => q.roleLabel), ['条件变化题','基题','改写题'])
  assert.match(resumed.data.view.schedule, /2026-12-11 02:00/)
  assert.match(JSON.stringify(resumed.data.speakParts), /解析示例/)
  current.status = 'due'
  await resumed.onShow()
  assert.equal(resumed.data.view.mode, 'due')
  assert.doesNotMatch(JSON.stringify(resumed.data), /解析示例|新版条款/)
  await resumed.onConfirm()
  assert.equal(resumed.data.view.total, 1)
  resumed.onPick(tap('正确'))
  await resumed.onConfirm()
  assert.deepEqual(resumed.data.view.results.map(r => r.id), [13, 10])
  assert.equal(resumed.data.view.schedule, '')
})

test('条款对照保留原文、换行与完整数字差异', async () => {
  const p = study()
  p.onLoad({ id: '12' })
  const old_text = '满足条件时，\n应提前3天提出。', new_text = '满足条件时，\n应提前30天提出。'
  api.getRevisionCards = async () => [{ ...card, old_text, new_text }]
  await p.onShow()
  const versions = p.data.view.versions
  assert.deepEqual(versions.map(v => v.change), ['3', '30'])
  assert.deepEqual(versions.map(v => v.prefix + v.change + v.suffix), [old_text, new_text])
})

test('请求结果不明时同步进度，切换账号后不显示上次请求的内容', async () => {
  const p = study()
  p.onLoad({ id: '12' })
  const group = session(18, 3)
  api.getRevisionCards = async () => [{ ...card, session: group }]
  await p.onShow()
  api.answerRevision = async () => { group.items[0].answer = '错误'; throw Error('断网') }
  p.onPick(tap('错误'))
  await p.onConfirm()
  assert.match(p.data.error, /同步进度/)
  await p.onPullDownRefresh()
  assert.equal(p.data.view.index, 1)
  assert.equal(p.data.selected, '')
  api.getRevisionCards = async () => { store.generation++; return [card] }
  await p.load()
  assert.equal(p.data.view, null)
  assert.deepEqual(p.data.speakParts, [])
})

test('已开始的题组排在前面，入口区分未登录、待补学和复测状态', async () => {
  const list = study()
  api.getRevisionCards = async () => [card, { ...card, id: 3, status: 'due' }, { ...card, id: 4, session: session(4, 3) }]
  await list.onShow()
  assert.deepEqual(list.data.view.rows.map(r => r.id), [4,3,12])
  const c = { ...entry.methods, data: {}, setData: list.setData }
  await c.refresh()
  assert.equal(c.data.hint, '继续作答 · 1 项可复测 · 2 项待补学')
  storage.accessToken = ''
  await c.refresh()
  assert.equal(c.data.visible, false)
  assert.equal(c.data.hint, '')
  storage.accessToken = 'session'
})

test('补学诊断报告独立显示当期初测与复测，旧报告不补推指标', () => {
  const p = report()
  const show = value => p.renderEvaluation({ composite_score: 72, evidence: { transfer_diagnostic: value } })
  show({ completed: 3, passed: 1, paraphrase: 2, condition: 1, retested: 0, retained: 0 })
  assert.match(p.data.transferLines.join(''), /改写题均答对 2 组/)
  assert.equal(p.data.totalScore, 72)
  assert.equal(p.data.dimensions.length, 0)
  show({ completed: 0, retested: 1, retained: 0 })
  assert.match(p.data.speakParts[3].text, /复测 1 次，答对 0 次/)
  show(undefined)
  assert.deepEqual(p.data.transferLines, [])
})

test('练习题过期必须确认才会换题', async () => {
  const p = practice()
  p.setData({ mode: 'practice', questions: [{ id: 11 }] })
  let modal, next
  wx.showModal = args => { modal = args }
  wx.redirectTo = args => { next = args.url }
  api.submitPractice = async () => { throw Object.assign(Error('题目已停用'), { statusCode: 409 }) }
  await p.submitPractice()
  modal.success({ confirm: false })
  assert.equal(next, undefined)
  modal.success({ confirm: true })
  assert.equal(next, '/subpkg-exam/test-taking/index?mode=practice')
})

test('已停用的复习题自动同步，不计为答错', async () => {
  const p = review()
  let reloaded = 0
  p.data.quiz = { question: { id: 10 }, itemId: 7, selected: ['A'] }
  p.load = () => { reloaded++ }
  api.submitReviewQuiz = async () => { throw Object.assign(Error('题目不存在'), { statusCode: 404 }) }
  p.onSubmitQuiz()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reloaded, 1)
  assert.equal(p.data.quiz, null)
  assert.equal(p.data.reviewStat.wrong, 0)
})

test('补学已注册，三个入口均可达，页面事件完整', () => {
  const app = require('../app.json')
  assert.ok(app.subPackages.find(p => p.root === 'subpkg-learning').pages.includes('revisions/index'))
  for (const host of ['pages/index/index', 'pages/learning/learning', 'subpkg-learning/review/index']) {
    assert.equal(require('../' + host + '.json').usingComponents['revision-entry'], '/components/revision-entry/index')
    assert.match(fs.readFileSync(require.resolve('../' + host + '.wxml'), 'utf8'), /<revision-entry/)
  }
  const xml = fs.readFileSync(require.resolve('../subpkg-learning/revisions/index.wxml'), 'utf8')
  for (const [, handler] of xml.matchAll(/bindtap="(\w+)"/g)) assert.equal(typeof study()[handler], 'function')
})

test('练习题全部停用、网络错误及请求未完成时不能交空卷，重新加载后恢复', async () => {
  const p = practice()
  p.setData({ mode: 'practice' })
  p.maybeAutoRead = () => {}
  let calls = 0
  wx.showModal = () => { calls++ }
  api.submitPractice = async () => { calls++ }
  api.getRandomQuestions = async () => []
  const loading = p.loadPracticeQuestions()
  p.onConfirmSubmit()
  await loading
  assert.match(p.data.practiceMessage, /暂无可用练习题/)
  p.onConfirmSubmit()
  await p.submitPractice()
  api.getRandomQuestions = async () => { throw Error('网络错误') }
  await p.loadPracticeQuestions()
  assert.match(p.data.practiceMessage, /失败/)
  await p.submitPractice()
  assert.equal(calls, 0)
  api.getRandomQuestions = async () => [{ id: 3, question_type: 'true_false', options: {}, correct_answer: '正确' }]
  await p.loadPracticeQuestions()
  assert.equal(p.data.questionCount, 1)
  assert.equal(p.data.practiceMessage, '')
  p.onConfirmSubmit()
  assert.equal(calls, 1)
})

test('练习、逐题核对、交卷回顾和历史成绩正确区分紧凑多选、中文逗号和判断题', async () => {
  const p = practice()
  p.setData({ mode: 'practice' })
  p.maybeAutoRead = () => {}
  const options = { A: '甲', B: '乙', C: '丙' }
  const questions = [
    { id: 10, question_type: 'multi_choice', options, correct_answer: 'AC' },
    { id: 11, question_type: 'multi_choice', options, correct_answer: 'A， C' },
    { id: 12, question_type: 'true_false', options: {}, correct_answer: '正确' },
    { id: 13, question_type: 'true_false', options: { A: '错', B: '对' }, correct_answer: '正确' }
  ]
  const picks = [['C', 'A'], ['A', 'C'], ['正确'], ['B']]
  api.getRandomQuestions = async () => questions
  await p.loadPracticeQuestions()
  for (let i = 0; i < questions.length; i++) {
    const keys = picks[i]
    assert.equal(p.data.currentQuestion.id, questions[i].id)
    for (const value of keys) p.onAnswerTap({ currentTarget: { dataset: { value } } })
    p.onRevealAnswer()
    assert.equal(p.data.currentQuestion._isCorrect, true)
    assert.deepEqual(p.data.currentQuestion._options.filter(o => o._isCorrect).map(o => o.key), keys.slice().sort())
    if (i < questions.length - 1) p.onNextQuestion()
  }
  const result = { total_score: 100, max_score: 100, answers: questions.map((q, i) => ({
    ...q, user_answer: picks[i].join(','), is_correct: true,
    options: Object.entries(q.options).map(([key, text]) => ({ key, text }))
  })) }
  const app = { globalData: {} }
  global.getApp = () => app
  let submitted
  api.submitPractice = async data => { submitted = data; return result }
  wx.redirectTo = () => {}
  await p.submitPractice()
  assert.deepEqual(submitted.question_ids, questions.map(q => q.id))
  assert.deepEqual(Object.values(submitted.answers), picks.map(keys => keys.join(',')))
  const r = score()
  r.loadPracticeResult()
  const verify = () => r.data.result.answers.forEach((a, i) => {
    assert.deepEqual(a._options.filter(o => o._optClass === 'correct').map(o => o.key), picks[i].slice().sort())
  })
  verify()
  api.getTestResult = async () => result
  r.setData({ result: null })
  await r.loadResult()
  verify()
})

test('正式考试空选项判断题可选，逐题保存，无提前核对；复习原题与变式题均可答', async () => {
  const q = { id: 10, question_type: 'true_false', options: [] }
  const p = practice()
  p.setData({ testId: '14', attemptId: '15' })
  p.maybeAutoRead = () => {}
  global.getApp = () => ({ globalData: { currentExam: { testId: 14, attemptId: 15, questions: [q] } } })
  const saved = []
  api.submitAnswer = async (...args) => { saved.push(args) }
  await p.loadQuestions()
  assert.deepEqual(p.data.currentQuestion._options.map(o => o.text), ['正确', '错误'])
  p.onAnswerTap({ currentTarget: { dataset: { value: '错误' } } })
  assert.deepEqual(saved, [['14', '15', { question_id: 10, user_answer: '错误' }]])
  p.onRevealAnswer()
  assert.deepEqual(p.data.revealed, {})
  assert.equal('correct_answer' in p.data.currentQuestion, false)
  const rev = review()
  api.getReviewToday = async () => ({ items: [{ id: 1, quiz: q, original: q, step: 0, action: 'quiz', group: 'today' }] })
  await rev.load()
  assert.deepEqual(rev._all[0].quiz.options.map(o => o.key), ['正确', '错误'])
  rev.onOpenQuiz({ currentTarget: { dataset: { id: 1, original: true } } })
  assert.deepEqual(rev.data.quiz.options.map(o => o.key), ['正确', '错误'])
})

const start = page('subpkg-exam/test-start')
require('../pages/exams/exams')
const exams = definition

test('最后一次考试中断后，常规和关怀均可恢复本人原卷、乱序选项和已答进度，不再开考', async () => {
  const item = { id: 6, in_progress_attempt_id: 88, max_attempts: 1, attempt_count: 1, status: 'published' }
  assert.equal(exams.getStatusText(item, Date.now()), 'in_progress')
  assert.equal(exams.getStatusText({ ...item, in_progress_attempt_id: null }, Date.now()), 'completed')
  let url, started = 0
  wx.navigateTo = wx.redirectTo = opts => { url = opts.url }
  exams.onCareGoExam.call({ data: { tests: [{ id: 4, statusText: 'upcoming' }, item] } })
  assert.equal(url, '/subpkg-exam/test-start/index?test_id=6')
  const intro = start()
  intro.setData({ testId: '6' })
  api.getMyTests = async () => ({ items: [item] })
  api.getMyResults = async () => ({ items: [] })
  api.startTest = async () => { started++ }
  await intro.loadAll('6')
  await intro.onStartTest()
  assert.equal(url, '/subpkg-exam/test-taking/index?test_id=6&attempt_id=88')

  const p = practice()
  p.setData({ testId: '6', attemptId: '88' })
  const options = ['C', 'B', 'A'].map(key => ({ key, text: '选项' + key }))
  global.getApp = () => ({ globalData: { currentExam: { testId: '7', attemptId: 88, questions: [{ id: 9 }] } } })
  api.getAttempts = async testId => {
    assert.equal(testId, '6')
    return [{ id: 90, status: 'graded' }, {
      id: 88, test_id: 6, status: 'in_progress', end_time_limit: new Date(Date.now() + 60000).toISOString(),
      duration_minutes: 120, questions: [
        { id: 5, question_type: 'multi_choice', options, user_answer: 'A,C' },
        { id: 3, question_type: 'single_choice', options, user_answer: null },
        { id: 6, question_type: 'true_false', options: [], user_answer: '正确' }
      ]
    }]
  }
  p.startTimer = () => {}
  await p.loadQuestions()
  assert.equal(started, 0)
  assert.equal(p.data.attemptId, '88')
  assert.deepEqual(p.data.answers, { 5: ['A', 'C'], 6: '正确' })
  assert.deepEqual(p.data.markedQuestions, { 5: true, 6: true })
  assert.equal(p.data.answeredCount, 2)
  assert.equal(p.data.currentIndex, 1)
  assert.equal(p.data.currentQuestion.id, 3)
  assert.deepEqual(p.data.questions[0]._options.map(o => [o.key, o._selected]), [['C', true], ['B', false], ['A', true]])
  assert.ok(p.data.remainingSeconds > 55 && p.data.remainingSeconds <= 60)
})

test('恢复失败、记录不匹配或已交卷时不展示空卷、不新开考试；超时恢复仍进入交卷', async () => {
  const p = practice()
  p.setData({ testId: '6', attemptId: '88' })
  global.getApp = () => ({ globalData: {} })
  let started = 0, redirected, submitted = 0
  wx.redirectTo = ({ url }) => { redirected = url }
  api.startTest = async () => { started++ }
  api.getAttempts = async () => { throw Error('网络错误') }
  await p.loadQuestions()
  assert.match(p.data.examMessage, /失败/)
  api.getAttempts = async () => [{ id: 87, status: 'in_progress', questions: [{ id: 1 }] }]
  await p.loadQuestions()
  assert.equal(p.data.questionCount, 0)
  api.getAttempts = async () => [{ id: 88, status: 'submitted' }]
  await p.loadQuestions()
  assert.equal(redirected, '/subpkg-exam/test-result/index?test_id=6&attempt_id=88')
  p.autoSubmit = () => { submitted++ }
  api.getAttempts = async () => [{ id: 88, status: 'in_progress',
    start_time: new Date(Date.now() - 120000).toISOString(), duration_minutes: 1,
    questions: [{ id: 3, question_type: 'true_false', options: [] }] }]
  await p.loadQuestions()
  p.onAnswerTap({ currentTarget: { dataset: { value: '正确' } } })
  assert.deepEqual(p.data.answers, {})
  assert.equal(submitted, 1)
  assert.equal(started, 0)
})
