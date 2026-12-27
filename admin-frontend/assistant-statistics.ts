/** Offline preview only. Build the charts and rows from the same example records. */
import dayjs, { type Dayjs } from 'dayjs'
import type {
  ExamStats, LearningStats, OverviewStats, ResourceStats, StudentDetail, StudentExamItem, StudentLearningItem,
} from './src/services/statistics'

type DemoDB = Record<string, any[]>
type Query = { scopeIds?: number[]; org_id?: number; keyword?: string; page?: number; size?: number }
type Score = StudentExamItem & { score_percent: number; submit_time: string }

type Assignment = { assignee_type: 'org' | 'user'; assignee_id: number }
type PreviewExam = { assignments?: Assignment[]; test_type: string; created_by: number; read_only?: boolean }

// 演示库没有历史答卷表。筛选前保留完整的分配范围，避免把共考当作本组织独有的考试。
export function previewExamRow(exam: PreviewExam, users: { id: number; org_id: number; status: string }[],
  scope?: number[], secretaryId?: number) {
  const all = exam.assignments ?? []
  const members = scope ? users.filter(u => scope.includes(u.org_id)) : users
  const memberIds = new Set(members.map(u => u.id))
  const assignments = scope ? all.filter(a => a.assignee_type === 'org'
    ? scope.includes(a.assignee_id) : memberIds.has(a.assignee_id)) : all
  const practice = exam.test_type === 'practice'
  const orgs = new Set(assignments.filter(a => a.assignee_type === 'org').map(a => a.assignee_id))
  const people = new Set(assignments.filter(a => a.assignee_type === 'user').map(a => a.assignee_id))
  const recipients = new Set<number>()
  for (const user of members) {
    const direct = people.has(user.id)
    const assigned = direct || orgs.has(user.org_id) || (practice && !all.length)
    if (assigned && (user.status === 'active' || (direct && !practice))) recipients.add(user.id)
  }
  return {
    ...exam, assignments, assignment_count: recipients.size,
    read_only: !!exam.read_only || assignments.length !== all.length ||
      (secretaryId != null && practice && exam.created_by !== secretaryId),
  }
}

const round = (n: number) => Math.round(n * 10) / 10
const rate = (n: number, d: number) => d ? round(100 * n / d) : 0
const seconds = (rows: StudentLearningItem[]) => rows.reduce((n, r) => n + r.duration_seconds, 0)
const completed = (rows: StudentLearningItem[]) => rows.filter(r => r.status === 'completed').length
const average = (scores: Score[]) => scores.length
  ? round(scores.reduce((sum, r) => sum + r.score_percent, 0) / scores.length) : null
const passRate = (scores: Score[]) => scores.length && scores[0].test_type === 'formal_exam'
  ? rate(scores.filter(r => r.is_passed).length, scores.length) : null
const iso = (time: Dayjs) => time.format('YYYY-MM-DDTHH:mm:ss') + '+08:00'
const byScore = (a: Score, b: Score) =>
  b.score_percent - a.score_percent || a.submit_time.localeCompare(b.submit_time)

function page<T>(rows: T[], { page = 1, size = 20 }: Query) {
  return { items: rows.slice((page - 1) * size, page * size), total: rows.length, page, size }
}

function bestResults(attempts: StudentExamItem[]) {
  const best = new Map<number | null, Score>()
  const scored = attempts.filter((r): r is Score => r.score_percent != null && r.submit_time != null)
  for (const r of scored.sort(byScore)) {
    if (!best.has(r.test_id)) best.set(r.test_id, r)
  }
  return [...best.values()]
}

function studentDetail(db: DemoDB, now: Dayjs, user: any): StudentDetail {
  const i = user.id - 100
  const fixture = i >= 0 && i < 33 && i % 13 !== 12
  const tasks = db.tasks.filter(t => t.org_id === user.org_id && t.status !== 'draft')
    .sort((a, b) => Number(b.is_mandatory) - Number(a.is_mandatory))
  const learning: StudentLearningItem[] = []
  for (const c of db.contents.filter(c => c.status === 'published')) {
    const task = tasks.find(t => t.content_items?.some((a: any) => a.content_id === c.id))
    // The first sample illustrates a completed task, partial progress and a pending item.
    const value = i === 0 ? [100, 48, 0, 100, 100, 100][c.id - 1]
      : [100, 100, 0, 100, 62, 0, 35, 100, 100][(i * 7 + c.id * 5) % 9]
    const progress = fixture && c.id <= 6 ? value : 0
    if (!task && !progress) continue
    const duration = progress ? Math.round((i === 0 ? 1190 : 360 + (i * 113 + c.id * 37) % 590) * progress / 100) : 0
    const updated = now.subtract((i * 7 + c.id * 3) % 29 + 1, 'day').hour(9 + i % 10)
    learning.push({
      record_id: progress ? user.id * 100 + c.id : null, content_id: c.id,
      content_title: c.title, content_type: c.content_type,
      task_id: task?.id ?? null, task_title: task?.title ?? null, due_date: task?.end_date ?? null,
      required: !!task?.is_mandatory, status: !progress ? 'not_started' : progress === 100 ? 'completed' : 'in_progress',
      progress_percent: progress, duration_seconds: duration,
      started_at: progress ? iso(updated.subtract(duration, 'seconds')) : null,
      updated_at: progress ? iso(updated) : null, completed_at: progress === 100 ? iso(updated) : null,
    })
  }
  learning.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))

  const exams: StudentExamItem[] = []
  for (const t of db.tests.filter(t => t.status !== 'draft')) {
    const practice = t.test_type === 'practice'
    const assigned = t.assignments?.some((a: any) =>
      a.assignee_type === 'org' ? a.assignee_id === user.org_id : a.assignee_id === user.id)
    if (practice ? !fixture || t.id !== 14 || i % 5 === 4 : !assigned) continue
    const start = t.start_time ? dayjs(t.start_time) : null
    const end = t.end_time ? dayjs(t.end_time) : null
    const upcoming = start?.isAfter(dayjs())
    const ended = t.status === 'ended' || end?.isBefore(dayjs())
    const active = !ended && !upcoming && t.id === 13 && fixture && i % 6 === 0
    const item: StudentExamItem = {
      result_id: null, test_id: t.id, title: t.title, test_type: t.test_type, paper_title: t.paper_title ?? null,
      starts_at: start ? iso(start) : null, ends_at: end ? iso(end) : null,
      status: upcoming ? 'upcoming' : ended ? 'missed' : 'not_started',
      attempt_number: null, start_time: null, submit_time: null,
      total_score: null, max_score: null, score_percent: null, is_passed: null, answer_counts: null,
    }
    const id = user.id * 1000 + t.id * 10
    if (active) {
      exams.push({ ...item, status: 'in_progress', result_id: id + 1, attempt_number: 1, start_time: iso(dayjs().subtract(6, 'minute')) })
    } else if (!fixture || !start || upcoming || t.id > 16 || (!practice && i !== 0 && (i + t.id) % 8 === 0)) {
      exams.push(item)
    } else {
      const repeat = t.max_attempts > 1 && (i === 0 || i % 4 === 1)
      for (let attempt = 1; attempt <= (repeat ? 2 : 1); attempt++) {
        const attemptStart = start.add(1 + i % 6 + attempt, 'hour')
        const points = repeat && attempt === 1 ? 10 : 10 + ((i + t.id + attempt) % 3) * 5
        exams.push({
          ...item, result_id: id + attempt, attempt_number: attempt, status: 'graded',
          start_time: iso(attemptStart), submit_time: iso(attemptStart.add(12 + i % 10, 'minutes')),
          answer_counts: { total: 4, correct: points / 5, wrong: 4 - points / 5, unanswered: 0 },
          total_score: points, max_score: 20, score_percent: points * 5, is_passed: practice ? null : points >= 12,
        })
      }
    }
  }
  const required = learning.filter(r => r.required)
  const duration = seconds(learning)
  const formal = bestResults(exams).filter(r => r.test_type === 'formal_exam')
  const student = {
    user_id: user.id, real_name: user.real_name, username: user.username, org_name: user.org_name || '',
    duration_seconds: duration, duration_minutes: round(duration / 60),
    learned_count: learning.filter(r => r.record_id != null).length,
    required_count: required.length, completed_count: completed(required), rate: rate(completed(required), required.length),
    last_learned_at: learning[0]?.updated_at ?? null, exam_count: formal.length,
    passed_count: formal.length ? formal.filter(r => r.is_passed).length : null,
    avg_score: average(formal), practice_count: exams.filter(r => r.test_type === 'practice' && r.score_percent != null).length,
  }
  return { student, learning, exams }
}

export function previewStatistics(db: DemoDB, now: Dayjs, path: string, p: Query) {
  const global = p.org_id == null && !p.scopeIds
  const matches = (id: number) => (!p.scopeIds || p.scopeIds.includes(id)) && (p.org_id == null || p.org_id === id)
  const orgs = db.orgs.filter(o => matches(o.id))
  const users = db.users.filter(u => u.status === 'active' && ['member', 'branch_secretary'].includes(u.role)
    && matches(u.org_id))
  // 离线数据只有试卷得分，无法还原知识点作答和复习记录。
  if (path === '/statistics/knowledge') return { learners: users.length, observed: 0, due: 0, topics: [] }
  if (path.startsWith('/statistics/students/')) {
    const user = users.find(u => u.id === Number(path.split('/').pop()))
    if (!user) throw new Error('未找到该学员')
    return studentDetail(db, now, user)
  }
  const tasks = db.tasks.filter(t => t.status !== 'draft' && matches(t.org_id))
  const contents = db.contents.filter(c => c.status === 'published' && (global || c.is_public ||
    tasks.some(t => t.content_items?.some((a: any) => a.content_id === c.id))))
  if (path === '/statistics/resources') {
    const countBy = (items: any[], key: string) => items.reduce((totals, row) => {
      totals[row[key]] = (totals[row[key]] || 0) + 1
      return totals
    }, {})
    return {
      content_total: contents.length, content_by_type: countBy(contents, 'content_type'),
      content_public: contents.filter(c => c.is_public).length, question_total: global ? db.questions.length : null,
      question_by_type: global ? countBy(db.questions, 'question_type') : {},
      paper_total: global ? db.papers.length : null,
      task_total: tasks.length, org_total: orgs.length, member_total: users.length, top_categories: [],
    } satisfies ResourceStats
  }
  const profiles = users.map(u => {
    const detail = studentDetail(db, now, u)
    const best = bestResults(detail.exams)
    return { ...detail, orgId: u.org_id, best, formal: best.filter(r => r.test_type === 'formal_exam'),
      records: detail.learning.filter(r => r.record_id != null) }
  })
  if (path === '/statistics/students') {
    const keyword = p.keyword?.trim().toLowerCase()
    const students = profiles.map(row => row.student).filter(s => !keyword ||
      [s.real_name, s.username].some(name => name.toLowerCase().includes(keyword)))
    return page(students.sort((a, b) => b.duration_seconds - a.duration_seconds || a.user_id - b.user_id), p)
  }
  const groups = orgs.map(o => {
    const matching = profiles.filter(r => r.orgId === o.id)
    return { org_id: o.id, org_name: o.name, records: matching.flatMap(r => r.records), formal: matching.flatMap(r => r.formal) }
  })
  const records = profiles.flatMap(r => r.records)
  const formal = profiles.flatMap(r => r.formal)
  if (path === '/statistics/overview') {
    const avg = users.length ? seconds(records) / users.length : 0
    return {
      total_users: users.length, active_users: profiles.filter(r => r.records.length).length, total_contents: contents.length,
      learning_record_count: records.length, completed_record_count: completed(records),
      completion_rate: rate(completed(records), records.length), avg_study_seconds: Math.round(avg), avg_study_hours: round(avg / 3600),
      total_exams: formal.length, avg_score: average(formal), pass_rate: passRate(formal),
    } satisfies OverviewStats
  }
  if (path === '/statistics/learning' || path === '/statistics/contents') {
    const resources = contents.map(c => {
      const rows = records.filter(r => r.content_id === c.id)
      return { content_id: c.id, title: c.title, content_type: c.content_type, published_at: c.published_at ? iso(dayjs(c.published_at)) : null,
        is_required: tasks.some(t => t.is_mandatory && t.content_items?.some((a: any) => a.content_id === c.id)),
        learners: rows.length, visits: rows.length,
        rate: rate(completed(rows), rows.length) }
    }).filter(c => c.visits).sort((a, b) => b.visits - a.visits || a.content_id - b.content_id)
    if (path === '/statistics/contents') return page(resources, p)
    const daily_active = Array.from({ length: 30 }, (_, i) => {
      const date = now.subtract(29 - i, 'day').format('YYYY-MM-DD')
      return { date, count: profiles.filter(r => r.records.some(record => record.updated_at?.startsWith(date))).length }
    })
    const active = groups.filter(g => g.records.length)
    return {
      daily_active: records.length ? daily_active : [],
      completion_by_org: active.map(({ org_id, org_name, records }) => ({ org_id, org_name, completed: completed(records),
        total: records.length, rate: rate(completed(records), records.length) })),
      duration_by_org: active.map(({ org_id, org_name, records }) => ({ org_id, org_name,
        seconds: seconds(records), hours: round(seconds(records) / 3600) })),
      top_contents: global
        ? contents.filter(c => c.view_count).sort((a, b) => b.view_count - a.view_count).slice(0, 10)
          .map(c => ({ content_id: c.id, title: c.title, view_count: c.view_count }))
        : resources.slice(0, 10).map(c => ({ content_id: c.content_id, title: c.title, learner_count: c.learners })),
    } satisfies LearningStats
  }
  if (path === '/statistics/exams') {
    const distribution = [0, 0, 0, 0, 0]
    for (const { student } of profiles) {
      const score = student.avg_score
      if (score != null) distribution[score < 60 ? 0 : score < 70 ? 1 : score < 80 ? 2 : score < 90 ? 3 : 4]++
    }
    const months = [...new Set(formal.map(r => r.submit_time.slice(0, 7)))].sort()
    const best = profiles.flatMap(r => r.best)
    const tests = db.tests.filter(t => t.status !== 'draft' &&
      (global || profiles.some(r => r.exams.some(e => e.test_id === t.id))))
    return {
      score_distribution: formal.length ? ['0-59', '60-69', '70-79', '80-89', '90-100']
        .map((range, i) => ({ range, count: distribution[i] })) : [],
      pass_rate_by_org: groups.filter(g => g.formal.length).map(({ org_id, org_name, formal }) => ({
        org_id, org_name, total: formal.length, passed: formal.filter(r => r.is_passed).length, rate: passRate(formal)!,
      })),
      score_trend: months.map(month => {
        const scores = formal.filter(r => r.submit_time.startsWith(month))
        return { month, score: average(scores)!, count: scores.length }
      }),
      test_stats: tests.map(t => {
        const scores = best.filter(r => r.test_id === t.id)
        const expected = profiles.filter(r => r.exams.some(e => e.test_id === t.id)).length
        return { test_id: t.id, title: t.title, test_type: t.test_type, status: t.status, paper_title: t.paper_title,
          created_at: t.created_at ? iso(dayjs(t.created_at)) : null, expected: t.assignments?.length ? expected : null, participants: scores.length,
          graded: scores.filter(s => s.is_passed != null).length, avg_score: average(scores), pass_rate: passRate(scores) }
      }),
      paper_stats: db.papers.map(paper => {
        const ids = tests.filter(t => t.paper_id === paper.id).map(t => t.id)
        const scores = profiles.flatMap(r => r.formal.filter(e => ids.includes(e.test_id)).sort(byScore).slice(0, 1))
        return { paper_id: paper.id, name: paper.title, participants: scores.length, graded: scores.length,
          avg_score: average(scores), pass_rate: passRate(scores) }
      }).filter(p => p.participants),
    } satisfies ExamStats
  }
  throw new Error('当前统计需连接真实后台')
}
