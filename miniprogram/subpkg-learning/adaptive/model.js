const { questionOptions, answerKeys } = require('../../utils/question-options')
// 只负责展示。BKT、IRT、FSRS 和组练使用服务端同一套模型与权限。
const { beijingTime } = require('../../utils/study-links')
const { optionLabel } = require('../../utils/option-label')

const number = value => Number.isFinite(value)
const pct = value => number(value) ? Math.round(value * 100) + '%' : '暂无估计'
const fixed = value => number(value) ? value.toFixed(2) : '暂无估计'
const typeNames = { true_false: '判断题', single_choice: '单选题', multi_choice: '多选题' }
const modeNames = { personal: '个性化练习', due: '到期复习', topic: '专项练习' }
const ratings = ['忘记', '困难', '良好', '容易']
const positive = value => Number.isSafeInteger(value) && value > 0

function node(topic) {
  const current = topic.samples > 0 && number(topic.mastery)
  return {
    id: topic.id, name: topic.name, due: !!topic.due,
    samples: topic.samples, count: topic.question_count, current,
    mastery: current ? pct(topic.mastery) : '待练习'
  }
}

function ruleLink(rule) {
  const state = { pending: '去补学', waiting: '查看初测', due: '去复测', completed: '查看复测' }
  const label = [rule.old_label || '原版未列出', rule.new_label || '新版已删除'].join(' → ')
  const progress = []
  if (rule.completed) progress.push(rule.passed ? '初测通过' : '初测需巩固')
  if (rule.retested) progress.push(rule.retained ? '复测通过' : '复测需巩固')
  return {
    id: rule.study_id, title: rule.title, label, date: rule.effective_date,
    action: state[rule.study_status], progress: progress.join(' · '),
    url: '/subpkg-learning/revisions/index?id=' + rule.study_id
  }
}

function topicDetail(topic, topics) {
  const byId = new Map(topics.map(t => [t.id, t]))
  const prerequisites = topic.prerequisites.map(id => byId.get(id)).filter(Boolean).map(node)
  const next = topics.filter(t => t.prerequisites.includes(topic.id)).map(node)
  const articles = topic.articles.filter(a => positive(a.id)).map(a => ({
    id: a.id, title: a.title, url: '/subpkg-learning/content-detail/index?content_id=' +
      a.id + (positive(a.task_id) ? '&task_id=' + a.task_id : '')
  }))
  // 条文原文与诊断结果仅在已授权的补学页面打开，原版掌握情况不折算为新版成绩。
  const rules = topic.rules.filter(r => positive(r.study_id) && r.study_status).map(ruleLink)
  const due = beijingTime(topic.due_at)
  const schedule = due ? (topic.due ? '已到复习时间' : '下次复习') + ' · ' + due : '暂无复习安排'
  const difficulty = number(topic.mean_difficulty)
    ? '平均难度 ' + fixed(topic.mean_difficulty) + '，其中 ' + topic.calibrated_items + ' 道题已根据作答记录估算难度。'
    : '暂无难度数据'
  const current = node(topic)
  return {
    ...current, prerequisites, next, articles, rules, schedule, difficulty,
    revised: topic.version > 0, prior: number(topic.previous_mastery) ? pct(topic.previous_mastery) : '',
    interval: topic.interval_days, recall: pct(topic.recall), stability: fixed(topic.stability),
    advice: topic.advice || (current.current ? '可通过专项练习继续巩固。' : '完成一次练习后再查看掌握变化。'),
    uncalibrated: topic.calibrated_items < topic.question_count
  }
}

function pathView(path, selected, assignment) {
  const topics = path.topics
  const focus = topics.find(t => t.id === selected) ||
    topics.find(t => positive(assignment) && t.rules.some(r => r.study_id === assignment)) ||
    topics.find(t => t.rules.some(r => r.study_id && ['due', 'pending'].includes(r.study_status))) ||
    topics.find(t => t.due && t.question_count) || topics.find(t => t.due) || topics[0]
  const topic = focus && topicDetail(focus, topics)
  const calibrated = path.calibrated && number(path.ability)
  const ability = calibrated ? '能力估计 ' + fixed(path.ability) : '能力样本不足'
  const active = positive(path.active_session_id) ? path.active_session_id : null
  const dueReady = topics.filter(t => t.due && t.question_count).length
  const summary = active ? '上次练习尚未提交' : path.due ? '有 ' + path.due + ' 个知识点待复习'
    : path.available ? '今天可以练一练' : '暂无可用练习题'
  const strength = calibrated
    ? '已参考你做过的 ' + path.ability_samples + ' 道题，为你选择难度合适的题目。'
    : (path.ability_samples ? '目前有 ' + path.ability_samples + ' 道题可供参考。' : '还没有可参考的作答记录。') + (path.available
      ? '再练一练，系统就能更准确地选择难度。' : '有更多答题记录后，系统会调整练习难度。')
  const speech = [summary + '。' + (active ? '点继续练习。' : '可用题目 ' + path.available + ' 道。'),
    strength]
  if (topic) {
    speech.push(['知识点', topic.name, '掌握情况' + topic.mastery, topic.advice,
      topic.schedule].join('。'))
    if (topic.prerequisites.length) speech.push('先修内容。' + topic.prerequisites.map(t => t.name).join('，'))
    topic.articles.forEach(a => speech.push('学习资料。' + a.title))
    topic.rules.forEach(r => speech.push('修订补学。' + r.title + '。' + r.action))
    if (topic.next.length) speech.push('后续内容。' + topic.next.map(t => t.name).join('，'))
  }
  return {
    mode: 'path', summary, strength, ability, active, due: path.due, dueReady, available: path.available,
    topic: topic || null, names: topics.map(t => t.name), index: topics.indexOf(focus), speech
  }
}

function planView(session) {
  const p = session.plan
  return {
    modeName: modeNames[session.mode] || '智能练习', total: session.items.length,
    coverage: pct(p.coverage), difficulty: fixed(p.mean_difficulty),
    revised: p.revised_count, repeated: p.repeated_count, generations: p.generations,
    calibrated: session.items.every(q => q.calibrated)
  }
}

function options(q) {
  const opts = questionOptions(q)
  return opts.map((o, i) => ({ key: o.key, text: o.text, letter: optionLabel(i) }))
}

// 草稿仅限本次题目与合法选项。提交时也重新校验，不把页面传来的任意键值发回。
function validDraft(session, draft = {}) {
  const answers = {}, scores = {}
  for (const q of session.items) {
    const raw = draft.answers && draft.answers[q.id]
    if (!raw || typeof raw !== 'string') continue
    const choices = raw.split(',')
    const keys = options(q).filter(o => choices.includes(o.key)).map(o => o.key)
    if (keys.length !== choices.length || (q.question_type !== 'multi_choice' && keys.length !== 1)) continue
    answers[q.id] = keys.join(',')
    const rating = draft.ratings && draft.ratings[q.id]
    if (Number.isInteger(rating) && rating >= 1 && rating <= 4) scores[q.id] = rating
  }
  return { answers, ratings: scores }
}

// 未交卷只投影当前题干、选项和本地选择。即使接口多给字段也不提前展示或朗读反馈。
function quizView(session, draft, index) {
  const q = session.items[index]
  const selected = (draft.answers[q.id] || '').split(',')
  const choices = options(q).map(o => ({ ...o, selected: selected.includes(o.key) }))
  const multi = q.question_type === 'multi_choice'
  const heading = (typeNames[q.question_type] || '选择题') + ' · 第 ' + (index + 1) + ' / ' + session.items.length + ' 题'
  const difficulty = (q.calibrated ? '根据作答记录估算的难度 ' : '题库预设难度 ') + fixed(q.difficulty)
  const speech = [heading + '。' + q.stem, ...choices.map(o => o.letter + '，' + o.text),
    (multi ? '可以选择多项。' : '请选择一项。') + '可选记忆感受。整组交卷后显示答案。']
  return {
    mode: 'quiz', plan: planView(session), heading, difficulty, index, stem: q.stem, choices, multi,
    answered: !!draft.answers[q.id], rating: draft.ratings[q.id] || 0, speech,
    steps: session.items.map(item => ({ id: item.id, answered: !!draft.answers[item.id] })),
    remaining: session.items.length - Object.keys(draft.answers).length
  }
}

function answerText(q, answer) {
  if (!answer) return '未答'
  const opts = options(q)
  const keys = answerKeys(answer, q.question_type, opts)
  const matched = opts.filter(o => keys.includes(o.key))
  return matched.length ? matched.map(o => o.letter + ' · ' + o.text).join('、') : answer
}

function resultView(session, path) {
  if (!session.completed) throw new Error('练习尚未交卷。')
  const plan = planView(session)
  const summary = '答对 ' + session.correct + ' / ' + plan.total + ' 题'
  const updates = session.updates.map(t => {
    const before = path && path.topics.find(n => n.id === t.id)
    const prior = before && before.samples && number(before.mastery) ? pct(before.mastery) + ' → ' : ''
    const when = t.due_at && beijingTime(t.due_at)
    return { id: t.id, name: t.name, mastery: prior + pct(t.mastery),
      schedule: when ? t.interval_days + ' 天后复习 · ' + when : '暂无复习安排' }
  })
  const items = session.items.map(q => ({
    id: q.id, stem: q.stem, correct: q.is_correct, selected: answerText(q, q.answer),
    expected: answerText(q, q.correct_answer), analysis: q.analysis || '', revised: q.revised,
    rating: ratings[q.rating - 1] || '', difficulty: fixed(q.difficulty), calibrated: q.calibrated
  }))
  const speech = [summary + '。个人练习单独记录。']
  updates.forEach(t => speech.push(t.name + '。掌握情况 ' + t.mastery.replace('→', '变为') + '。' + t.schedule))
  items.forEach((q, i) => speech.push('第' + (i + 1) + '题。' + q.stem + (q.correct ? '。答对。' : '。答错。') +
    '你选了' + q.selected + '。参考答案' + q.expected + '。' + q.analysis))
  return { mode: 'result', plan, summary, updates, items, speech }
}

module.exports = { pathView, validDraft, quizView, resultView, ratings }
