import dayjs from 'dayjs'
import { scheduleError, type Kind, type Range } from './planRules.ts'

export type Topic = {
  id: string
  name: string
  materials?: readonly { id: number; title: string }[]
  questions: readonly { id: number; stem: string; wrong_option: string | null; analysis?: string | null }[]
}
export type Choice = {
  id: number; name: string; linked?: boolean; unread?: number; readers?: number; difficulty?: string
}
export type WeeklyOptions = {
  weekly_scope: { org_id: number; topic_id: string | null }
  audience_key: string; audience_count: number
  members: number; articles: Choice[]; questions: Choice[]
  windows: { start: string; end: string }[]
}
export type WeeklyProposal = {
  orgId: number; members: number; ids: number[]; title: string; description: string
  audienceKey: string; audienceCount: number
  range: Range; minutes: number; mandatory: boolean; paper?: number; topic?: Topic
}

// 日程 API 和日期选择器交换无时区的北京时间，跨时区浏览器也应按同一时钟核对。
export function weeklyNow(now = Date.now()) {
  return dayjs(new Date(now + 8 * 3600_000).toISOString().slice(0, 19))
}

const normalized = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

export function candidates(kind: Kind, facts: WeeklyOptions, orgId: number, topic?: Topic) {
  if (facts.weekly_scope?.org_id !== orgId || facts.weekly_scope.topic_id !== (topic?.id ?? null)) return []
  if (kind === 'task') return facts.articles
  if (!topic || topic.id === 'category:0') return []
  // 学校周报缩小到一个支部时，其他支部做过的原题也不能被重新推荐。
  const old = new Set(topic.questions.map(q => q.id))
  const stems = new Set(topic.questions.map(q => normalized(q.stem)))
  return facts.questions.filter(q => !old.has(q.id) && !stems.has(normalized(q.name)))
}

export function propose(kind: Kind, rows: Choice[], topic?: Topic) {
  if (kind !== 'task') return rows.slice(0, 3).map(q => q.id)
  return rows.filter(row => (!topic || row.linked) && !!row.unread).slice(0, 3).map(q => q.id)
}

export function validAudience(options: WeeklyOptions) {
  return typeof options.audience_key === 'string' && /^[a-f0-9]{64}$/.test(options.audience_key) &&
    Number.isSafeInteger(options.members) && options.members >= 0 &&
    Number.isSafeInteger(options.audience_count) && options.audience_count >= options.members
}

export function checkPlan(kind: Kind, draft: WeeklyProposal, options: WeeklyOptions) {
  if (!draft.title.trim()) return '请填写名称。'
  if (!validAudience(options) || draft.audienceKey !== options.audience_key || draft.audienceCount !== options.audience_count)
    return '组织在用账号名单已变化或无法核对，请返回周报重新选择组织。'
  if (!draft.members || draft.members !== options.members) return '直属在用学员人数为零或已变化，请重新核对组织。'
  if (!draft.ids.length) return kind === 'task' ? '请至少选择一篇文章。' : '请至少选择一道新题。'
  const available = new Set(candidates(kind, options, draft.orgId, draft.topic).map(c => c.id))
  if (new Set(draft.ids).size !== draft.ids.length || draft.ids.some(id => !available.has(id)))
    return '候选内容或组织范围已变化，请返回周报重新核对。'
  if (kind === 'paper' && (!(draft.minutes >= 1 && draft.minutes <= 600) || !Number.isInteger(draft.minutes)))
    return '请设置 1 至 600 分钟的整数时长。'
  if (kind === 'exam') {
    if (!draft.paper) return '请核对已发布的练习卷。'
    if (!options.windows) return '暂时无法核对练习日程，请稍后重试。'
    const [start, end] = draft.range
    const conflict = options.windows.find(w => start.isBefore(dayjs(w.end)) && end.isAfter(dayjs(w.start)))
    if (conflict) return '与本组织已有安排重叠，请避开 ' + dayjs(conflict.start).format('MM-DD HH:mm') +
      ' 至 ' + dayjs(conflict.end).format('MM-DD HH:mm') + '。'
  }
  return scheduleError(kind, draft.range, draft.minutes, weeklyNow())
}

// 提交管理员预览时的内容和名单标识，不能用最后一次查询结果替换已经确认的范围。
export function weeklyPublication(kind: 'task' | 'exam', id: number, draft: WeeklyProposal,
                                  topicId: string | null, track: boolean) {
  const format = kind === 'task' ? 'YYYY-MM-DD' : 'YYYY-MM-DD HH:mm:ss'
  const [start, end] = draft.range
  return {
    kind, activity_id: id, org_id: draft.orgId, topic_id: topicId, track, confirmed: true,
    expected_members: draft.members, expected_audience: draft.audienceKey,
    preview: {
      title: draft.title.trim(), ids: draft.ids, start: start.format(format), end: end.format(format),
      ...(kind === 'task' ? { description: draft.description, mandatory: draft.mandatory }
        : { paper_id: draft.paper, minutes: draft.minutes }),
    },
  }
}

export function weeklyFields(kind: Kind, draft: WeeklyProposal) {
  const title = draft.title.trim()
  const [start, end] = draft.range
  if (kind === 'task') return { title, description: draft.description, is_mandatory: draft.mandatory,
    org_id: draft.orgId, content_ids: draft.ids, start_date: start.format('YYYY-MM-DD'), end_date: end.format('YYYY-MM-DD') }
  if (kind === 'paper') return { title, question_ids: draft.ids.map(question_id => ({ question_id, score: 5 })),
    pass_score: draft.ids.length * 3, duration_minutes: draft.minutes }
  return { title, paper_id: draft.paper, start_time: start.format('YYYY-MM-DD HH:mm:ss'),
    end_time: end.format('YYYY-MM-DD HH:mm:ss'), test_type: 'practice', max_attempts: 1,
    assignee_type: 'org', assignee_ids: [draft.orgId] }
}
