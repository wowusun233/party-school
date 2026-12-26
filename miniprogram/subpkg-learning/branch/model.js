const { beijingTime } = require('../../utils/study-links')

const validId = value => Number.isSafeInteger(value) && value > 0
const score = value => Number.isFinite(value) ? value + ' 分' : '—'
const rate = value => Number.isFinite(value) ? value + '%' : '—'
const probability = value => Number.isFinite(value) ? rate(Math.round(value * 100)) : '—'
const metric = (label, value) => ({ label, value })
const section = (label, rows, empty) => ({ label, rows, empty })
const row = (title, value, ...lines) => ({ title, value, lines: lines.filter(Boolean) })

function duration(seconds) {
  if (!Number.isFinite(seconds)) return '—'
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60
  return h ? h + ' 小时 ' + m + ' 分钟' : m ? m + ' 分钟' : seconds + ' 秒'
}

// 只从服务器授权的根组织向下展开，避免孤立节点、循环和同名组织混淆。
// 大型组织树仅向视图发送当前页。长路径保留最近的几级与唯一编号。
function scopes(scope, rootId) {
  if (!scope || !validId(rootId) || scope.root_id !== rootId || !Array.isArray(scope.orgs)) return []
  const root = scope.orgs.find(o => o.id === rootId)
  if (!root) return []
  const children = new Map()
  for (const o of scope.orgs) {
    if (!validId(o.id) || o.id === rootId) continue
    if (!children.has(o.parent_id)) children.set(o.parent_id, [])
    children.get(o.parent_id).push(o)
  }
  const all = { id: null, name: root.name, label: '本级和所有下级', trail: '' }
  const result = [all]
  const pending = [{ org: root, trail: '' }]
  const seen = new Set()
  while (pending.length) {
    const { org, trail } = pending.pop()
    if (seen.has(org.id)) continue
    seen.add(org.id)
    result.push({ id: org.id, name: org.name, trail, label: org.id === rootId ? '仅本级' : '仅直属学员' })
    const next = children.get(org.id) || []
    let path = trail ? trail + ' / ' + org.name : org.name
    if (path.length > 200) path = '… / ' + Array.from(path).slice(-160).join('')
    for (let i = next.length - 1; i >= 0; i--) pending.push({ org: next[i], trail: path })
  }
  return result
}

function learning(summary, stats, allowed) {
  const total = summary.learning_record_count
  const completed = summary.completed_record_count
  const times = new Map(stats.duration_by_org.map(o => [o.org_id, o.seconds]))
  const groups = stats.completion_by_org.filter(o => allowed.has(o.org_id)).map(o => ({
    ...row(o.org_name, rate(o.rate), '组织编号 ' + o.org_id, '完成 ' + o.completed + ' / ' + o.total + ' 条学习记录',
      '累计学习 ' + duration(times.get(o.org_id))), orgId: o.org_id
  }))
  const contents = stats.top_contents.filter(c => Number.isFinite(c.learner_count))
    .map(c => row(c.title, c.learner_count + ' 人'))
  const daily = stats.daily_active.slice().reverse().map(d => row(d.date, d.count + ' 人学习'))
  return {
    metrics: [
      metric('学员人数', summary.total_users + ' 人'), metric('近 30 天学习', summary.active_users + ' 人'),
      metric('人均累计学习', summary.total_users ? duration(summary.avg_study_seconds) : '—'),
      metric('学习记录完成率', total ? rate(summary.completion_rate) : '—')
    ],
    note: total ? '累计完成 ' + completed + ' / ' + total + ' 条学习记录。各组织只统计直属学员。'
      : '暂无学习记录。学员人数包含在用的党员和支部书记。',
    sections: [
      section('各组织', groups, '还没有组织产生学习记录。'),
      section('热门资料', contents, '暂无资料学习记录。'),
      section('近 30 天', daily, '近 30 天暂无学习记录。')
    ]
  }
}

function studentInfo(s) {
  const name = (s.real_name || '学员') + ' · 编号 ' + s.user_id
  const required = s.required_count ? '必修完成 ' + s.completed_count + ' / ' + s.required_count + ' 篇 · ' + rate(s.rate)
    : '暂无必修内容'
  return {
    ...row(name, duration(s.duration_seconds), s.org_name, required,
      s.exam_count ? '正式考试 ' + s.exam_count + ' 场 · 均分 ' + score(s.avg_score) : '暂无正式考试成绩'),
    studentId: s.user_id, required
  }
}

function students(result) {
  return {
    metrics: [], note: '共 ' + result.total + ' 名学员，按累计学习时长排序。可查看学习和考试明细。',
    sections: [section('学员', result.items.filter(s => validId(s.user_id)).map(studentInfo), '没有符合条件的学员。')],
    total: result.total
  }
}

const learningStatus = { completed: '已完成', in_progress: '学习中', not_started: '未开始' }
const examStatus = {
  upcoming: '未到开考时间', not_started: '未参加', missed: '已错过', in_progress: '答题中',
  submitted: '已交卷', graded: '已评分', ended: '已结束', published: '已发布', draft: '草稿'
}
function attempt(e) {
  const counts = e.answer_counts
  const state = e.is_passed == null ? examStatus[e.status] : e.is_passed ? '已通过' : '未通过'
  return row(e.title, state,
    e.paper_title,
    e.attempt_number && '第 ' + e.attempt_number + ' 次作答',
    e.total_score != null && '得分 ' + e.total_score + ' / ' + e.max_score + ' · 百分制 ' + score(e.score_percent),
    counts && '答对 ' + counts.correct + ' 题 · 答错 ' + counts.wrong + ' 题 · 未答 ' + counts.unanswered + ' 题',
    e.submit_time ? '交卷 ' + beijingTime(e.submit_time) : e.ends_at && '截止 ' + beijingTime(e.ends_at))
}

function detail(result) {
  const s = result.student
  const person = studentInfo(s)
  const records = result.learning.map(r => row(r.content_title, learningStatus[r.status],
    r.task_title && (r.required ? '必修 · ' : '选修 · ') + r.task_title,
    '进度 ' + rate(r.progress_percent) + ' · 学习 ' + duration(r.duration_seconds),
    r.completed_at ? '完成 ' + beijingTime(r.completed_at) : r.due_date && '截止 ' + r.due_date))
  return {
    title: person.title, org: s.org_name, note: person.required + '。时间为北京时间，考试均分按每场最高百分制成绩计算。',
    metrics: [
      metric('累计学习', person.value), metric('已学内容', s.learned_count + ' 篇'),
      metric('正式考试', s.exam_count + ' 场'), metric('考试均分', score(s.avg_score)),
      metric('通过考试', s.passed_count == null ? '—' : s.passed_count + ' 场'),
      metric('已完成练习', s.practice_count + ' 次')
    ],
    sections: [
      section('学习记录', records, '暂无学习记录或任务。'),
      section('正式考试', result.exams.filter(e => e.test_type === 'formal_exam').map(attempt), '暂无正式考试。'),
      section('练习', result.exams.filter(e => e.test_type === 'practice').map(attempt), '暂无练习。')
    ]
  }
}

function exams(summary, stats) {
  const tests = type => stats.test_stats.filter(t => t.test_type === type).map(t => row(t.title, examStatus[t.status],
    t.paper_title !== '—' && t.paper_title,
    (t.expected == null ? '' : '应参加 ' + t.expected + ' 人 · ') + '有效交卷 ' + t.participants + ' 人',
    '均分 ' + score(t.avg_score) + (t.test_type === 'formal_exam' ? ' · 通过率 ' + rate(t.pass_rate) : '')))
  const papers = stats.paper_stats.map(p => row(p.name, score(p.avg_score),
    '有效交卷 ' + p.participants + ' 人 · 通过率 ' + rate(p.pass_rate)))
  return {
    metrics: [metric('正式考试', summary.total_exams + ' 人次'),
      metric('平均分', score(summary.avg_score)), metric('通过率', rate(summary.pass_rate))],
    note: '正式考试按每人每场最高百分制成绩统计，未判定是否通过的成绩不计入通过率。练习单列。',
    sections: [
      section('正式考试', tests('formal_exam'), '暂无正式考试。'),
      section('练习', tests('practice'), '暂无练习。'),
      section('试卷', papers, '暂无试卷成绩。')
    ]
  }
}

function knowledge(result) {
  const topics = result.topics.map(t => row(t.name, '预计掌握 ' + probability(t.mastery),
    '作答 ' + t.learners + ' 人 · 共 ' + t.samples + ' 次', '待复习 ' + t.due + ' 人',
    '平均回忆概率 ' + probability(t.mean_recall)))
  return {
    metrics: [metric('统计范围', result.learners + ' 人'), metric('有作答记录', result.observed + ' 人'),
      metric('待复习', result.due + ' 人次')],
    note: '按平均掌握程度从低到高排列，只统计有作答记录的知识点。每人每个到期知识点记一次。',
    sections: [section('知识点', topics, '暂无知识点作答记录。')]
  }
}

module.exports = { scopes, learning, students, detail, exams, knowledge, validId }
