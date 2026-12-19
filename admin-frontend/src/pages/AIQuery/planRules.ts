import dayjs from 'dayjs'

export const labels = { task: '学习任务', paper: '试卷', exam: '考试' }
export type Kind = keyof typeof labels
export type Org = { id: number; name: string }
export type Range = [dayjs.Dayjs, dayjs.Dayjs]

export type RecordInfo = {
  id: number; title: string; status: string; created_by?: number; assigned_by?: number; org_id?: number
  questions?: { question_id: number; stem: string; score: number; sort_order?: number; options?: unknown[]; question_type?: string }[]
  content_items?: { content_id: number; title: string; content_type?: string; sort_order?: number }[]
  duration_minutes?: number; pass_score?: number; total_score?: number
  paper_id?: number; paper_title?: string; paper_group_id?: number; paper_group_title?: string; paper_ids?: number[]
  shuffle_questions?: boolean; shuffle_options?: boolean
  start_date?: string; end_date?: string; start_time?: string; end_time?: string
  is_mandatory?: boolean; description?: string; max_attempts?: number; test_type?: string
  assignments?: { assignee_type: string; assignee_id: number }[]
}

// 标题里可能包含“管理”“发布”等字眼，不能当作操作指令。
export function planText(q: string) {
  return q.normalize('NFKC').replace(/[“《「"‘][^”》」"’]+[”》」"’]/g, '…').replace(/\s/g, '')
}

export function intent(q: string): Kind | undefined {
  // “可以帮我安排考试吗”是请求，“可以安排考试吗”只是咨询。
  const text = planText(q).replace(/^(?:能否|能不能|可以|能)?((?:帮我|给我|麻烦你|请帮我).*?)(?:好吗|可以吗|吗)?\?*$/, '$1')
  if (/不要|不用|无需|不必|别|取消|禁止|先不|暂不|不能|不想|不需要|不打算/.test(text)) return
  if (/怎么|如何|什么|为何|是否|有没有|何时|哪[些个天里场份]|谁|多少|几[场份次项个道套]|步骤|教程|流程|说明|规则|权限|能否|[吗呢?]/.test(text)) return
  if (/查询|查一?下|查查|查看|看看|列出|想知道|告诉我|请问|了解/.test(text)) return
  if (/^(?:请|帮我|给我|麻烦)*(?:统计|分析|对比|比较|查|看|搜索|筛选)/.test(text)) return

  // 跳过“已发布的试卷”等修饰语，继续找“安排考试”这样的动作和对象。
  const command = text.match(/(?<![已未])(组卷|出卷|出题|生成|创建|发布|安排|布置|下发|分配|新建|发起|制定|设计|拟定|起草|归档|修改|调整|结束|关闭|管理(?!员|人员|后台)|组(?=一?[套份张]|试卷)|出(?=一?[套份张])|来一|发[一个]|建[一个]|组织(?=一?场))(?![了过的])(.*)/)
  if (!command) return
  const [, verb, after] = command
  const before = text.slice(0, command.index)
  if (/已经|曾经|刚刚|昨天|上周|上月|上次/.test(before) && !/根据|依据|按|参考|用|把|将/.test(before)) return
  if (/情况|记录|清单|列表|明细|详情|进度|数据|报表|报告|人数|数量|次数|时间表|安排表/.test(after)) return
  if (/成绩|完成率|通过率|参与率|正确率|排名|排行榜|趋势|统计|分析|对比/.test(after)) return
  if (/^(组卷|出卷|出题)$/.test(verb)) return 'paper'

  // 只看动词所指的对象，避免把“根据考试错题布置学习任务”识别为安排考试。
  const target = /把|将/.test(before) && !after.replace(/一下|吧|[!。,.]/g, '') ? before : after
  if (verb === '组' || (verb === '出' && /卷|题/.test(target))) return 'paper'
  const subject = target.match(/任务|学习计划|试卷|练习卷|考卷|考试|测验|测试/)?.[0]
  if (!subject) return
  if (/任务|学习计划/.test(subject)) return 'task'
  if (/卷/.test(subject)) return 'paper'
  return 'exam'
}

function normalize(s: string) {
  return s.normalize('NFKC').replace(/\s/g, '').replace(/二十([一二三四五六七八九])/g, '2$1')
    .replace(/[零〇一二三四五六七八九]/g, v => String('零一二三四五六七八九'.indexOf(v.replace('〇', '零'))))
    .replace(/党支部/g, '支部').replace(/学生(\d+)级/g, '$1级学生')
}

// 只按完整组织名或明确的“本支部”预填。年级、重名或多个范围都留给使用者选择。
export function organizationFor(query: string, orgs: Org[], home?: number) {
  const text = normalize(query)
  const hits = orgs.filter(o => {
    const name = normalize(o.name)
    if (!name) return false
    const index = text.indexOf(name)
    if (index < 0) return false
    // “智科25”不能误命中“智科251”，也不能把 2025 级判为 25 级。
    return !(/^\d/.test(name) && /\d/.test(text.charAt(index - 1))) &&
      !(/\d$/.test(name) && /\d/.test(text.charAt(index + name.length)))
  })
  if (/本支部|本组织/.test(text)) {
    if (hits.some(o => o.id !== home)) return
    return orgs.find(o => o.id === home)?.id
  }
  return hits.length === 1 ? hits[0].id : undefined
}

function numberOf(text: string) {
  const value = normalize(text.replace(/两/g, '二'))
  const parts = value.match(/^(\d?)十(\d?)$/)
  if (parts) return Number(parts[1] || 1) * 10 + Number(parts[2] || 0)
  if (value === '1百') return 100
  return Number(value)
}

export function requestedCount(query: string, kind: Kind) {
  const match = query.normalize('NFKC').match(kind === 'task'
    ? /([\d一二两三四五六七八九十百零]+)\s*篇/
    : /([\d一二两三四五六七八九十百零]+)\s*(?:道|题)/)
  const count = match && numberOf(match[1])
  return count && count > 0 ? count : undefined
}

export function initialRange(query: string, kind: Kind, today = dayjs()): Range {
  const base = today.startOf('day')
  const match = query.match(/下(?:个)?(?:周|星期)([一二三四五六日天1-7])?/)
  let date = base
  if (match) {
    const weekday = match[1] ? numberOf(match[1].replace(/[日天]/, '7')) : 1
    date = base.add(7 - (base.day() || 7) + weekday, 'day')
  } else if (query.includes('后天')) date = base.add(2, 'day')
  else if (query.includes('明天') || (kind === 'exam' && !query.includes('今天'))) date = base.add(1, 'day')
  if (kind !== 'exam') return [date, date.add(6, 'day')]
  const at = query.replace(match?.[0] ?? '', '').normalize('NFKC')
    .match(/(上午|下午|晚上|中午)?\s*([\d一二两三四五六七八九十零]{1,3})(?:点|时|:)(半|\d{1,2})?/)
  let hour = at ? numberOf(at[2]) : 9
  if (at?.[1] && /下午|晚上|中午/.test(at[1]) && hour < 12) hour += 12
  const minute = at?.[3] === '半' ? 30 : Number(at?.[3] || 0)
  const start = date.hour(hour < 24 ? hour : 9).minute(minute < 60 ? minute : 0)
  return [start, start.add(2, 'hour')]
}

export function scheduleError(kind: Kind, [start, end]: Range, minutes = 0, now = dayjs()) {
  if (kind === 'paper') return
  if (!start.isValid() || !end.isValid()) return '请选择完整的起止时间。'
  if (kind === 'task') {
    if (end.isBefore(start, 'day')) return '截止日期不能早于开始日期。'
    if (end.isBefore(now, 'day')) return '任务截止日期已过，请调整日期。'
  } else {
    if (!end.isAfter(start)) return '考试结束时间应晚于开始时间。'
    if (!end.isAfter(now)) return '考试结束时间已过，请调整时间。'
    if (end.diff(start.isBefore(now) ? now : start, 'minute') < minutes)
      return '考试可用时间不足 ' + minutes + ' 分钟，请延后截止时间。'
  }
}

export function inScope(kind: Kind, row: RecordInfo, orgs: Org[]) {
  const contains = (id?: number) => orgs.some(o => o.id === id)
  if (kind === 'task') return contains(row.org_id) && !!row.content_items?.length
  if (kind === 'paper') return !!row.questions?.length
  return !!row.assignments?.length && row.assignments.every(a => a.assignee_type === 'org' && contains(a.assignee_id))
}

// 只比较决定提交结果的字段。倒计时、学习进度等展示字段可在核对期间自然变化。
export function sameWork(kind: Kind, previous?: RecordInfo, current?: RecordInfo) {
  if (!previous || !current) return previous === current
  const snapshot = (row: RecordInfo) => {
    const fields = [row.id, row.status, row.title, row.created_by, row.assigned_by]
    if (kind === 'task') return [
      ...fields, row.org_id, row.start_date, row.end_date, row.description, row.is_mandatory,
      row.content_items?.map(c => [c.content_id, c.title, c.content_type, c.sort_order]),
    ]
    if (kind === 'paper') return [
      ...fields, row.description, row.total_score, row.pass_score, row.duration_minutes,
      row.shuffle_questions, row.shuffle_options,
      row.questions?.map(q => [q.question_id, q.stem, q.score, q.sort_order, q.question_type, q.options]),
    ]
    return [
      ...fields, row.paper_id, row.paper_title, row.paper_group_id, row.paper_group_title, row.paper_ids,
      row.test_type, row.start_time, row.end_time, row.max_attempts, row.shuffle_questions, row.shuffle_options,
      row.assignments?.map(a => a.assignee_type + ':' + a.assignee_id).sort(),
    ]
  }
  return JSON.stringify(snapshot(previous)) === JSON.stringify(snapshot(current))
}
