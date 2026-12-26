const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

let definition
const storage = { accessToken: 'session', careMode: true, careFontScale: 5 }
global.Behavior = b => b
global.Page = p => { definition = p }
global.wx = {
  getStorageSync: k => storage[k], showToast() {}, pageScrollTo() {}, stopPullDownRefresh() {}
}
const api = require('../services/api')
function page(path) {
  require('../' + path + '/index')
  const def = definition
  return () => ({ ...def, data: { ...def.data }, setData(patch) { Object.assign(this.data, patch) } })
}
const practice = page('subpkg-exam/test-taking')
const score = page('subpkg-exam/test-result')
const review = page('subpkg-learning/review')

test('从学习路径返回时用新进度刷新今日复习，未交卷时保留暂停位置', async t => {
  const p = review()
  const get = t.mock.method(api, 'getReviewToday', async () => ({
    completed_today: 0, overdue: 1,
    items: [{ id: 7, step: 0, action: 'quiz', title: '错题', group: 'overdue' }]
  }))
  await p.load()
  assert.equal(p.data.available, 1)
  p.setData({ reviewPaused: true, reviewIndex: 2 })
  await p.onShow()
  assert.equal(get.mock.callCount(), 1)
  assert.equal(p.data.reviewIndex, 2)
  get.mock.mockImplementation(async () => ({ completed_today: 1, items: [] }))
  require('../services/review-signal').invalidateReview()
  await p.onShow()
  await p.onShow()
  assert.equal(get.mock.callCount(), 2)
  assert.equal(p.data.completed, 1)
  assert.equal(p.data.available, 0)
  assert.equal(p.data.reviewPaused, false)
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

test('小程序移除条款补学后不再注册页面、入口和请求，保留今日复习与学习路径', () => {
  const routes = require('../app.json').subPackages.find(p => p.root === 'subpkg-learning').pages
  assert.ok(!routes.includes('revisions/index'))
  assert.ok(routes.includes('review/index') && routes.includes('adaptive/index'))
  for (const host of ['pages/index/index', 'pages/learning/learning', 'subpkg-learning/review/index']) {
    assert.ok(!require('../' + host + '.json').usingComponents['revision-entry'])
    const read = ext => fs.readFileSync(require.resolve('../' + host + ext), 'utf8')
    assert.doesNotMatch(read('.wxml'), /revision-entry|revisions\/index/)
    assert.doesNotMatch(read('.js'), /修订补学|复测安排/)
  }
  for (const method of ['getRevisionCards', 'startRevision', 'answerRevision']) {
    assert.ok(!(method in api))
  }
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
