const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const store = require('../stores/userStore')
const { learningIntent, planAnswer, taskAnswer, TASK_FOLLOWUPS } = require('../services/personal-assistant')
const { observeReview, latestReview, invalidateReview } = require('../services/review-signal')

const now = Date.parse('2026-12-17T10:00:00+08:00')
const tasks = { rows: [
  { id: 101, title: '临期必修样例', start_date: '2026-12-01', end_date: '2026-12-17', status: 'active', is_mandatory: true, my_progress_percent: 40, remaining_seconds: 420 },
  { id: 102, title: '允许补学样例', start_date: '2026-11-15', end_date: '2026-11-30', status: 'active', is_mandatory: true, my_progress_percent: 0 },
  { id: 103, title: '已完成样例', end_date: '2026-12-12', status: 'active', my_progress_percent: 100 },
  { id: 104, title: '已关闭样例', end_date: '2026-12-01', status: 'closed', my_progress_percent: null },
  { id: 105, title: '未开放样例', start_date: '2026-12-20', end_date: '2026-12-31', status: 'active', my_progress_percent: 0 },
], partial: false }
const records = { rows: [
  {content_id: 201, content_title: '尚未读完的学习材料', status: 'in_progress', duration_seconds: 40, progress_percent: 32},
  {content_id: 202, content_title: '已读完的旧材料', status: 'completed', progress_percent: 100},
  {content_id: 203, content_title: '已关闭任务的旧材料', status: 'in_progress', task_id: 104, progress_percent: 30}
], partial: false }
const report = { period_end: '2026-12-16', evidence: { details: [{}], exam_count: 0, practice_count: 3,
  weak: [{category: '党史学习', wrong_count: 3}] } }
const review = { dueToday: 1, overdue: 2, future: 4 }

test('计划与任务分流，混合问句中的行动安排优先，不拦一般知识问答', () => {
  for (const q of ['我的学习计划','安排15分钟学习','根据我的学习任务安排今天的计划','今天该干什么','生成七天计划']) {
    assert.equal(learningIntent(q), 'plan', q)
  }
  for (const q of ['我的学习任务','哪些必修任务快到期？','哪些学习任务还没完成？','有哪些任务逾期可以补学']) {
    assert.equal(learningIntent(q), 'tasks', q)
  }
  for (const q of ['党章有哪些主要内容？','为什么推荐这篇文章？','学习计划模板怎么写？','我的考试成绩','我的任务完成度为什么低','评估报告中的任务完成度']) {
    assert.equal(learningIntent(q), '', q)
  }
})

test('个性化计划按临期、复习、未学完、有效错题，时长不超预算', () => {
  const result = planAnswer('根据我的学习任务安排今天的15分钟计划', {tasks, records, report, review}, now)
  const [body, note, duplicate] = result.reply.split('\n\n温馨提示\n')
  assert.equal(duplicate, undefined)
  assert.match(body, /^今日学习计划 · 15 分钟\n\n1\. 完成任务《临期必修样例》/)
  assert.match(body, /已完成 40%/)
  assert.match(body, /已逾期 2 项，今日到期 1 项/)
  assert.match(body, /尚未读完的学习材料.*\n已完成 32%/)
  assert.match(body, /党史学习.*\n.*3 道错题/)
  assert.doesNotMatch(body, /尚未到期|长期水平|本期表现/)
  assert.match(note, /4 项复习尚未到期/)
  assert.match(note, /本期表现/)
  assert.doesNotMatch(result.reply, /考试0场|平均 ?0|已关闭任务的旧材料|已读完的旧材料/)
  const minutes = [...body.matchAll(/（(\d+) 分钟）/g)].map(m => +m[1])
  assert.equal(minutes.length, 4)
  assert.ok(minutes.reduce((a, b) => a + b, 0) <= 15)
  assert.ok(result.actions.some(a => a.params?.content_id === 201))
  assert.ok(result.actions.some(a => a.path === '/subpkg-learning/review/index'))
})

test('复习数据缺失时先展示续读安排，末尾统一说明，不补足用户未用的时间', () => {
  const reading = { rows: [{content_id: 42, content_title:'学习材料', status:'in_progress',
    duration_seconds:2, progress_percent:2, remaining_seconds:78}] }
  const result = planAnswer('我有15分钟，先学什么？', {tasks:{rows:[]}, records:reading}, now)
  const parts = result.reply.split('\n\n')
  assert.equal(parts.length, 3)
  assert.equal(parts[0], '今日学习计划 · 15 分钟')
  assert.match(parts[1], /^1\. 继续学习《学习材料》（2 分钟）\n已完成 2%.*1分18秒/)
  assert.match(parts[2], /^温馨提示\n.*复习.*薄弱点/)
  assert.doesNotMatch(result.reply, /未能完整核实|只按已核实|样本不足|不能据此/)
  assert.deepEqual(result.actions.map(a => a.params), [{content_id:42}])
})

test('七天安排的提示跟在所有建议后，按实际缺少的数据说明', () => {
  const result = planAnswer('制定七天学习计划', {tasks:{...tasks,partial:true}, records:null, review}, now)
  const [body, note] = result.reply.split('\n\n温馨提示\n')
  assert.match(body, /^未来七天学习计划\n\n优先事项 1\./)
  assert.match(body, /按.*进度/)
  assert.doesNotMatch(body, /较早的任务|学习进度暂缺|薄弱点/)
  assert.match(note, /较早的任务、学习进度/)
  assert.doesNotMatch(note, /最新复习信息/)
})

test('时间仅够一项时，不为未列入计划的错题添加说明', () => {
  const result = planAnswer('安排1分钟学习', {tasks, records, report, review:{...review,future:0}}, now)
  assert.match(result.reply, /临期必修样例.*（1 分钟）/)
  assert.doesNotMatch(result.reply, /错题|本期表现|温馨提示/)
  assert.equal(result.actions.length, 1)
})

test('任务答案保留真实 0、不用未知进度凑数、不混入计划和计划追问', () => {
  const answer = taskAnswer('我的学习任务', tasks, now)
  assert.equal(answer.tasks.length, 5)
  assert.equal(answer.tasks[0].id, 101)
  assert.equal(answer.tasks[1].action, '去补学')
  assert.equal(answer.tasks.find(t => t.id === 103).action, '查看详情')
  assert.match(answer.reply, /允许补学样例.*已逾期17天，可补学.*已完成 0%/)
  assert.equal(answer.tasks.find(t => t.id === 104).progress, null)
  assert.match(answer.reply, /已关闭样例.*任务已关闭/)
  assert.doesNotMatch(answer.reply, /已关闭样例.*(?:进度|%)/)
  assert.match(answer.reply, /\n\n温馨提示\n1 项任务的进度暂缺。$/)
  assert.doesNotMatch(answer.reply + answer.actions.map(a => a.label) + TASK_FOLLOWUPS.join(' '), /学习计划/)
  assert.deepEqual(taskAnswer('哪些必修任务快到期？', tasks, now).tasks.map(t => t.id), [101])
  assert.ok(taskAnswer('哪些学习任务还没完成？', tasks, now).tasks.every(t => t.id !== 103))
})

test('任务范围和缺失进度在卡片和纯文本末尾共用一段提示', () => {
  const rows = Array.from({length: 10}, (_, i) => ({
    id:i + 1, title:i === 0 ? '进度待核实操作指引' : '任务' + (i + 1),
    my_progress_percent:i < 2 ? null : i === 2 ? 0 : 20
  }))
  const result = taskAnswer('我的学习任务', {rows, partial:true}, now)
  assert.equal(result.summary, '已查到 10 项学习任务。')
  assert.equal(result.tasks.length, 8)
  assert.equal(result.tasks[0].progressText, '')
  assert.equal(result.tasks[2].progressText, '已完成 0%')
  assert.match(result.reply, /1\. 《进度待核实操作指引》/)
  assert.doesNotMatch(result.reply, /null%|undefined%|《任务9》| · \n/)
  assert.match(result.note, /^温馨提示\n.*部分任务.*前 8 项.*2 项任务的进度暂缺。$/)
  assert.ok(result.reply.endsWith('\n\n' + result.note))
  assert.equal(result.reply.split('温馨提示').length, 2)
  const none = taskAnswer('哪些必修任务快到期？', {rows, partial:true}, now)
  assert.match(none.reply, /^暂未查到符合条件的学习任务。\n\n温馨提示\n.*部分任务。$/)
  assert.doesNotMatch(none.reply, /进度暂缺|前 8 项/)
  const complete = taskAnswer('我的学习任务', {rows:rows.slice(2)}, now)
  assert.doesNotMatch(complete.reply, /温馨提示/)
})

test('计划仅汇总实际安排且进度未知的任务，保留题名和真实零进度', () => {
  const rows = [0, null, null].map((progress, i) => ({
    id:i + 1, title:'任务' + (i + 1), my_progress_percent:progress, remaining_seconds:120
  }))
  const facts = {tasks:{rows}, records:{rows:[]}, review:{dueToday:0,overdue:0,future:0}}
  const [body, note] = planAnswer('安排3分钟学习', facts, now).reply.split('\n\n温馨提示\n')
  assert.match(body, /《任务1》.*\n.*已完成 0%/)
  assert.match(body, /《任务2》.*\n选修 · 进行中，还需/)
  assert.doesNotMatch(body, /进度待核实|任务3|null%/)
  assert.match(note, /1 项任务的进度暂缺。/)
  assert.doesNotMatch(planAnswer('安排1分钟学习', facts, now).reply, /进度暂缺/)
})

test('无学习证据不出编造任务或零分，也不把总待复习当成今天已到期', () => {
  const data = {rows: [], partial:false}
  const result = planAnswer('我的学习计划', {tasks:data, records:data, report:{weak_areas:['党章'], exam_score:0}}, now)
  assert.match(result.reply, /学习中心.*自主练习。\n\n温馨提示\n.*复习.*薄弱点/)
  assert.deepEqual(result.actions.map(a => a.label), ['打开学习中心','开始自主练习','核对复习到期项'])
  assert.doesNotMatch(result.reply, /党章|平均分|0场|复习 0 项/)
  const dueLater = planAnswer('学习计划', {tasks,records:data,review:{dueToday:0,overdue:0,future:3}}, now)
  assert.match(dueLater.reply, /3 项复习尚未到期/)
  assert.doesNotMatch(dueLater.reply, /处理已到期的复习项/)
  assert.doesNotMatch(dueLater.reply, /最新复习信息暂缺/)
})

test('主页实际派发两种问题：只请求同账号已有读取接口、不请求旧聊天或新增复习 GET', async () => {
  const wire = []
  const app = {globalData:{}}
  const ai = require('../utils/ai-float')
  app.globalData.aiFloat = ai.reopen(ai.defaultState())
  global.getApp = () => app
  global.getCurrentPages = () => [{ route: 'pages/index/index' }]
  global.Behavior = x => x
  let component
  global.Component = x => { component = x }
  const active = { ...tasks.rows[0], end_date: '2099-12-17', start_date: '2026-01-01' }
  const inputs = {
    '/api/v1/tasks/my/list': { items:[active], total_pages:1 },
    '/api/v1/records/my': { items: records.rows, total_pages:1 },
    '/api/v1/ai/evaluation/my-report': report,
  }
  global.wx = {
    getStorageSync: () => 'stub-account-token',
    getWindowInfo: () => ({windowWidth: 414, windowHeight: 810, statusBarHeight:20}),
    request(o) {
      const p = new URL(o.url).pathname
      wire.push(p)
      assert.equal(new URL(o.url).origin, 'https://shuzhi-dx.cn')
      assert.ok(p in inputs, 'unexpected production-compatible request ' + p)
      assert.equal(o.method,'GET')
      queueMicrotask(() => o.success({statusCode:200, data:inputs[p]}))
      return {abort(){}}
    },
    showToast() {}
  }
  const file = require.resolve('../components/ai-float/index.js')
  delete require.cache[file]
  require(file)
  const ui = { ...component.methods, data:{ ...component.data }, setData(state) { Object.assign(this.data,state) } }
  const dispose = ai.subscribe(() => ui.syncFromGlobal())
  try {
    await observeReview(Promise.resolve({ due_today:1, overdue:0, total_pending:4 }))
    ui.setData({draft:'我的学习任务'})
    await ui.onSend()
    let answer = app.globalData.aiFloat.messages.at(-1)
    assert.equal(answer.answerKind,'tasks')
    assert.ok(ui.data.taskContext && answer.tasks.length === 1)
    assert.doesNotMatch(answer.content,/学习计划/)
    assert.deepEqual(wire,['/api/v1/tasks/my/list'])
    ui.setData({draft:'我的学习计划'})
    await ui.onSend()
    answer = app.globalData.aiFloat.messages.at(-1)
    assert.equal(answer.answerKind,'plan')
    assert.equal(ui.data.taskContext,false)
    assert.match(answer.content,/今日学习计划/)
    assert.match(answer.content,/尚未读完的学习材料/)
    assert.match(answer.content,/今日到期 1 项/)
    assert.deepEqual(new Set(wire.slice(1)), new Set(Object.keys(inputs)))
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'../components/ai-float/index.wxml'),'utf8'), /学习计划 · 优先必修任务/)
  } finally {
    dispose()
    invalidateReview()
    for (const key of ['wx','getApp','getCurrentPages','Behavior','Component']) delete global[key]
  }
})

test('复习摘要仅同账号、同日且在有效期内读取，未区分到期的摘要不参与', async () => {
  invalidateReview()
  await observeReview(Promise.resolve({total_pending:4}))
  assert.equal(latestReview(), null)
  await observeReview(Promise.resolve({total_pending:4,overdue:1,due_today:1}))
  assert.deepEqual(latestReview(), {dueToday:1,overdue:1,future:2})
  assert.equal(latestReview(Date.now() + 6 * 60 * 1000), null)
  const generation = store.generation
  try { store.generation++; assert.equal(latestReview(),null) }
  finally { store.generation = generation; invalidateReview() }
})

test('已完成任务只列完成项，避免重复状态', () => {
  for (const q of ['还没有完成的任务', '哪些学习任务还没做完']) {
    assert.equal(learningIntent(q), 'tasks')
    assert.deepEqual(taskAnswer(q, tasks, now).tasks.map(t => t.id).sort(), [101,102,104,105])
  }
  for (const q of ['我的已完成的学习任务', '已完成任务', '我已经完成了哪些任务']) {
    assert.equal(learningIntent(q), 'tasks')
    const answer = taskAnswer(q, tasks, now)
    assert.deepEqual(answer.tasks.map(t => t.id), [103])
    assert.equal(answer.tasks[0].progressText, '100%')
  }
})

test('成绩按满分换算，评估缺项与零分分开，保留解读', () => {
  const { answerTable } = require('../utils/answer-table')
  const exam = answerTable('两次交卷\n\n考试及日期｜得分/满分｜结果\n考试 A 2026-01-01｜44/50｜通过\n考试 A 2025-12-31｜0/50｜未通过\n\n温馨提示\n重考按最高有效成绩统计。')
  assert.equal(exam.before, '两次交卷')
  assert.equal(exam.after, '温馨提示\n重考按最高有效成绩统计。')
  assert.deepEqual(exam.rows.map(r => r.percent), [88, 0])
  assert.equal(exam.rows[0].name, '考试 A')
  assert.equal(exam.rows[0].date, '2026-01-01')
  const report = answerTable('评估维度｜得分｜实际权重\n知识掌握度｜暂无｜—\n任务完成度｜0｜30%\n建议\n\n温馨提示\n缺少数据的维度不计分。')
  assert.deepEqual(report.rows.map(r => r.percent), [null, 0])
  assert.equal(report.after, '建议\n\n温馨提示\n缺少数据的维度不计分。')
  assert.equal(answerTable('普通回复'), null)
})
