const api = require('./api')
const { taskView, secondsText } = require('./study')
const { latestReview } = require('./review-signal')
const store = require('../stores/userStore')

const TASK_FOLLOWUPS = ['哪些必修任务快到期？', '哪些学习任务还没完成？']
const PATHS = {
  tasks: '/pages/learning/learning',
  task: '/subpkg-learning/task-detail/index',
  content: '/subpkg-learning/content-detail/index',
  records: '/subpkg-learning/records/index',
  review: '/subpkg-learning/review/index',
  practice: '/subpkg-exam/test-taking/index',
}
const DAY = 86400000
const LOCAL = 28800000

// A schedule beats a task keyword, but browsing/recommending plans and material
// or policy Q&A remain on the regular AI/tutor paths.
function learningIntent(value) {
  const q = String(value || '').trim().replace(/\s+/g, '')
  if (!q || /^(什么是|解释一下).*(学习任务|学习计划)|学习计划(怎么写|模板|范文)|学习任务(怎么发布|如何布置)|为什么.*推荐/.test(q)) return ''
  if (/党委|党支部|党组|理论学习中心组/.test(q) && !/我的|我该|我先|帮我|给我|本人|个人/.test(q)) return ''
  if (/(我的|个人)(学习计划|学习安排)|学习计划|学习规划|学习安排|安排.*学|今天.*(怎么学|学什么|学点|该干什么)|先学什么|半小时.*学|分钟.*(学|计划)|(?:七天|7天|一周).{0,4}计划|(?:根据|结合).*(?:任务|进度|记录).*(?:计划|安排)|安排.*计划/.test(q)
      && !/查看.*(党委|党组|支部).*学习计划|学习计划(范文|模板)/.test(q)) return 'plan'
  // 评估维度交由报告查询处理，避免被任务列表拦截。
  if (/任务完成度|评估报告/.test(q)) return ''
  if (/(我的|个人|我有|我还|查|看).*(任务|必修|选修)|学习任务|必修任务|选修任务|待完成任务|(?:已经?完成|完成了|已做完|做完了|未完成|没有?完成)了?(?:的|哪些|多少)?任务|任务(.*(截止|逾期|进度|补学|完成)|列表|详情)|逾期.*补学/.test(q)) return 'tasks'
  return ''
}

const num = (v, max = Infinity) => (typeof v === 'number' || typeof v === 'string' && v.trim())
  && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= max ? Number(v) : null
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:$|[ T])/.test(value) ? value.slice(0, 10) : ''
const day = now => Math.floor((now + LOCAL) / DAY)
const dayFor = value => date(value) ? Date.parse(date(value) + 'T00:00:00Z') / DAY : NaN
const action = (label, path, params) => params ? { label, path, params } : { label, path }
const quiet = { quiet: true }

function normalizeTask(row, now) {
  const raw = num(row.my_progress_percent, 100)
  const total = num(row.content_count)
  const count = num(row.my_completed_count)
  const progress = raw ?? (total > 0 && count != null && count <= total ? Math.round(count / total * 100) : null)
  const { state, action: next, time } = taskView({ ...row, my_progress_percent: progress }, now)
  return {
    id: num(row.id),
    title: typeof row.title === 'string' ? row.title.trim() : '',
    deadline: date(row.end_date),
    days: dayFor(row.end_date) - day(now),
    progress,
    progressText: progress == null ? '' : (state.code === 'completed' ? '' : '已完成 ') + progress + '%',
    state: state.label,
    status: state.code,
    canStudy: state.can_study === true,
    action: state.can_study ? next : '查看详情',
    time,
    mandatory: row.is_mandatory === true,
    remaining: num(row.remaining_seconds),
  }
}
function taskOrder(t) {
  const priority = { today: 0, soon: 1, overdue: 2, active: 3, upcoming: 4, expired: 5, closed: 6, completed: 7 }
  return (t.canStudy && t.mandatory ? 0 : 10) + (priority[t.status] ?? 8)
}
function sortTasks(rows, now) {
  return rows.map(t => normalizeTask(t, now)).filter(t => t.id > 0 && t.title).sort((a, b) =>
    taskOrder(a) - taskOrder(b) || (a.deadline || '9999').localeCompare(b.deadline || '9999') || a.id - b.id)
}

async function pages(read, limit, canContinue) {
  const rows = []
  for (let page = 1; page <= limit; page++) {
    if (!canContinue()) throw new Error('账号已切换')
    const response = await read({ page, page_size: 100 })
    if (!canContinue()) throw new Error('账号已切换')
    const batch = Array.isArray(response) ? response : response && response.items
    if (!Array.isArray(batch)) throw new Error('接口未返回有效列表')
    rows.push(...batch)
    const totalPages = num(response && response.total_pages)
    if (Array.isArray(response) || !batch.length || (totalPages != null ? page >= totalPages : batch.length < 100)) {
      return { rows, partial: false }
    }
  }
  return { rows, partial: true }
}

function taskFilter(q, list) {
  let result = list
  if (/必修/.test(q) && !/选修/.test(q)) result = result.filter(t => t.mandatory)
  if (/选修/.test(q) && !/必修/.test(q)) result = result.filter(t => !t.mandatory)
  if (/快(到期|截止)|临期|即将(到期|截止)|今天(到期|截止)|今日(到期|截止)/.test(q)) {
    result = result.filter(t => t.canStudy && (t.status === 'today' || t.status === 'soon' && !/(今日|今天)/.test(q)))
  }
  if (/逾期|补学/.test(q)) result = result.filter(t => t.status === 'overdue' || (!/补学/.test(q) && t.status === 'expired'))
  if (/未完成|没有?完成|还有哪些.*没|待完成|没有?做完/.test(q)) result = result.filter(t => t.status !== 'completed')
  else if (/已经?完成|完成了|已做完|做完了/.test(q)) result = result.filter(t => t.status === 'completed')
  return result
}

function learningNote(notes, missingProgress) {
  const text = notes.join('') + (missingProgress ? missingProgress + ' 项任务的进度暂缺。' : '')
  return text ? '温馨提示\n' + text : ''
}

function taskAnswer(question, data, now = Date.now()) {
  const tasks = taskFilter(question, sortTasks(data.rows, now))
  const shown = tasks.slice(0, 8)
  const summary = tasks.length
    ? (data.partial ? '已查到' : '共') + ' ' + tasks.length + ' 项学习任务。'
    : data.partial ? '暂未查到符合条件的学习任务。' : '暂无符合条件的已分配学习任务。'
  const notes = []
  if (data.partial) notes.push('本次仅查询了部分任务。')
  if (tasks.length > shown.length) notes.push('这里只列出前 ' + shown.length + ' 项，可在学习中心查看更多。')
  const note = learningNote(notes, shown.filter(t => t.progress == null).length)
  const lines = shown.map((t, i) =>
    (i + 1) + '. 《' + t.title + '》 · ' + (t.mandatory ? '必修' : '选修')
    + ' · ' + t.state + ' · ' + (t.deadline ? '截止 ' + t.deadline : '无截止日期') + (t.progressText ? ' · ' + t.progressText : ''))
  const reply = [summary, ...lines].join('\n') + (note ? '\n\n' + note : '')
  return { kind: 'tasks', summary, note, reply, tasks: shown,
    actions: [...shown.slice(0, 3).map((t, i) => action(t.action + ' ' + (i + 1), PATHS.task, { task_id: t.id })), action('查看学习任务', PATHS.tasks)],
    followups: TASK_FOLLOWUPS }
}

function availableMinutes(q) {
  const arabic = q.match(/(\d{1,3})\s*(?:分钟|分(?:钟)?(?=怎么学|学习|安排|计划))/)
  if (arabic && Number(arabic[1]) > 0) return Number(arabic[1])
  if (/半小时/.test(q)) return 30
  const match = q.match(/([一二两三四五六七八九十]{1,3})\s*(分钟|小时)/)
  if (!match) return null
  const digits = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  const parts = match[1].split('十')
  const n = parts.length === 2 ? (digits[parts[0]] || 1) * 10 + (digits[parts[1]] || 0) : digits[match[1]]
  return n > 0 ? n * (match[2] === '小时' ? 60 : 1) : null
}

function recentWeak(report, now) {
  const evidence = report && report.evidence
  const relative = day(now) - dayFor(report && report.period_end)
  if (!evidence || !Array.isArray(evidence.details) || !evidence.details.length
      || !Array.isArray(evidence.weak) || !(relative >= 0 && relative <= 90)
      || !(num(evidence.practice_count) > 0 || num(evidence.exam_count) > 0)) return null
  const weak = evidence.weak.filter(e => e && typeof e.category === 'string' && e.category.trim()
    && e.category !== '未分类' && Number.isInteger(e.wrong_count) && e.wrong_count >= 2)
    .sort((a, b) => b.wrong_count - a.wrong_count)[0]
  return weak ? { name: weak.category.trim(), count: weak.wrong_count, end: date(report.period_end) } : null
}

function normalizeRecords(rows) {
  const records = new Map()
  for (const r of rows) {
    const id = num(r.content_id)
    if (!(id > 0) || typeof r.content_title !== 'string' || !r.content_title.trim()) continue
    const tid = num(r.task_id) || 0
    const started = num(r.studied_seconds ?? r.duration_seconds)
    const percent = num(r.progress_percent, 100)
    const required = num(r.required_seconds) ?? (num(r.target_seconds) > 0 ? Math.ceil(Number(r.target_seconds) * 0.8) : null)
    const remaining = num(r.remaining_seconds) ?? (required != null && started != null ? Math.max(0, required - started) : null)
    const ts = Date.parse(r.updated_at || r.created_at || r.started_at || '')
    const key = tid + ':' + id
    const prior = records.get(key)
    const done = r.status === 'completed' || r.is_completed === true
    if (prior && (prior.done && !done || prior.done === done && prior.ts >= (ts || 0))) continue
    if (done || r.status === 'in_progress' && (started > 0 || percent > 0 || num(r.read_ratio, 1) > 0)) {
      records.set(key, { id, tid, title: r.content_title.trim(), started, percent, remaining, done, ts: ts || 0 })
    }
  }
  return [...records.values()].filter(r => !r.done).sort((a, b) => b.ts - a.ts)
}

function taskStep(t, records) {
  const r = records.find(record => record.tid === t.id)
  const proof = (t.mandatory ? '必修' : '选修') + ' · ' + t.state + (t.deadline ? '，截止 ' + t.deadline : '')
    + (t.progressText ? ' · ' + t.progressText : '') + (r ? '。可接着学《' + r.title + '》' : '')
  return { title: (t.status === 'overdue' ? '补学任务' : '完成任务') + '《' + t.title + '》', proof,
    missingProgress: t.progress == null,
    remaining: r && r.remaining != null ? r.remaining : t.remaining,
    link: r ? action('继续《' + r.title.slice(0, 9) + '》', PATHS.content, { content_id: r.id, task_id: t.id })
      : action(t.status === 'overdue' ? '打开补学任务' : '打开学习任务', PATHS.task, { task_id: t.id }) }
}

function planAnswer(q, facts, now = Date.now()) {
  const records = normalizeRecords(facts.records ? facts.records.rows : [])
  const tasks = sortTasks(facts.tasks ? facts.tasks.rows : [], now).filter(t => t.canStudy)
  const review = facts.review
  const weak = recentWeak(facts.report, now)
  const budget = availableMinutes(q)
  const week = /七天|7天|一周/.test(q)
  const candidates = []
  const urgent = tasks.filter(t => t.mandatory && (t.status === 'today' || t.status === 'soon'))
  if (urgent[0]) candidates.push(taskStep(urgent[0], records))
  else if (tasks.find(t => t.mandatory && t.status === 'overdue')) {
    const t = tasks.find(t => t.mandatory && t.status === 'overdue')
    candidates.push(taskStep(t, records))
    urgent.push(t)
  }
  if (review && review.dueToday + review.overdue > 0) {
    candidates.push({ title: '处理已到期的复习项',
      proof: '已逾期 ' + review.overdue + ' 项，今日到期 ' + review.dueToday + ' 项',
      remaining: null, link: action('打开今日复习', PATHS.review) })
  }
  const continued = records.filter(r => !r.tid)
  for (const r of continued.slice(0, week ? 3 : 1)) {
    const proof = (r.percent == null ? '有未完成的学习记录' : '已完成 ' + r.percent + '%')
      + (r.started != null ? '，已学 ' + secondsText(r.started) : '')
    candidates.push({ title: '继续学习《' + r.title + '》', proof, remaining: r.remaining,
      link: action('继续《' + r.title.slice(0, 9) + '》', PATHS.content, {content_id: r.id}) })
  }
  if (weak) candidates.push({ title: '复盘「' + weak.name + '」错题',
    proof: '截至 ' + weak.end + '，本期有 ' + weak.count + ' 道错题',
    note: '错题记录仅反映本期表现。',
    remaining: null, link: action('打开错题复习', PATHS.review, {tab:'quiz'}) })
  for (const t of tasks.filter(t => !urgent[0] || t.id !== urgent[0].id)) candidates.push(taskStep(t, records))

  const head = (week ? '未来七天学习计划' : '今日学习计划') + (budget == null ? '' : ' · ' + budget + ' 分钟')
  const lines = [head]
  const actions = []
  const notes = []
  let missingProgress = 0
  const missing = []
  if (!facts.tasks) missing.push('学习任务')
  else if (facts.tasks.partial) missing.push('较早的任务')
  if (!facts.records) missing.push('学习进度')
  else if (facts.records.partial) missing.push('较早的学习进度')
  if (!review) missing.push('最新复习信息')
  if (missing.length) notes.push(missing.join('、') + '暂缺' + (candidates.length ? '，已按现有记录安排。' : '。'))
  if (review && review.future > 0) notes.push('另有 ' + review.future + ' 项复习尚未到期。')
  if (!weak) notes.push('本次未评估薄弱点。')

  if (!candidates.length) {
    lines.push('暂时没有可安排的内容。可以先到学习中心选一篇文章，或做一组自主练习。')
    actions.push(action('打开学习中心', PATHS.tasks), action('开始自主练习', PATHS.practice, {mode:'practice'}))
    if (!review) actions.push(action('核对复习到期项', PATHS.review))
  } else {
    let available = budget ?? Infinity
    const count = Math.min(candidates.length, week ? 7 : 4)
    for (let i = 0; i < count && available > 0; i++) {
      const c = candidates[i]
      let title = (week ? '优先事项 ' : '') + (i + 1) + '. ' + c.title
      let detail = c.proof + (c.remaining > 0 ? '，还需 ' + secondsText(c.remaining) : '')
      if (budget != null) {
        const wish = c.remaining > 0 ? Math.ceil(c.remaining / 60) : 5
        const reserve = available > 1 && i + 1 < count ? Math.min(Math.floor(available / 2), count - i - 1) : 0
        const n = Math.min(wish, available - reserve)
        available -= n
        title += '（' + n + ' 分钟）'
        if (c.remaining > 0 && n < wish) detail += '，剩余内容下次继续'
      }
      lines.push(title + '\n' + detail + '。')
      if (c.missingProgress) missingProgress++
      if (c.note) notes.push(c.note)
      if (!actions.some(a => a.label === c.link.label && a.path === c.link.path && JSON.stringify(a.params) === JSON.stringify(c.link.params))) {
        actions.push(c.link)
      }
    }
    if (week) lines.push('优先完成临近截止的任务，再按每天的进度和到期复习调整安排。')
  }
  const note = learningNote(notes, missingProgress)
  if (note) lines.push(note)
  return { kind: 'plan', reply: lines.join('\n\n'), actions: actions.slice(0, 7) }
}

async function answerLearning(question, kind) {
  const account = store.generation
  const valid = () => account === store.generation
  const tasks = pages(params => api.getMyTasks(params, quiet), 30, valid)
  if (kind === 'tasks') return taskAnswer(question, await tasks)
  const report = api.getMyEvaluation(quiet).catch(e => {
    if (e && e.statusCode === 404) return null
    throw e
  })
  const all = await Promise.allSettled([tasks, pages(params => api.getMyRecords(params, quiet), 4, valid), report])
  if (!valid()) throw new Error('账号已切换')
  const data = i => all[i].status === 'fulfilled' ? all[i].value : null
  const review = latestReview()
  if (!data(0) && !data(1) && !data(2) && !review) throw new Error('学习数据暂时无法读取')
  return planAnswer(question, { tasks: data(0), records: data(1), report: data(2), review })
}

module.exports = { learningIntent, taskAnswer, planAnswer, answerLearning, TASK_FOLLOWUPS }
