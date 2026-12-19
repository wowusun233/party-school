import type { ExamStats, LearningStats } from '../../services/statistics'

const DAY = 86_400_000

// 后端按北京时间自然日返回有活动的日期。缺失日期没有学员学习，月均成绩缺失则不应画成 0 分。
export function activitySeries(data: LearningStats['daily_active'], days: number, now = Date.now()) {
  const byDay = new Map(data.map(row => [row.date, row.count]))
  const beijing = now + 8 * 3600_000
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(beijing - (days - 1 - i) * DAY).toISOString().slice(0, 10)
    return { date, count: byDay.get(date) ?? 0 }
  })
}

export function scoreBands(data: ExamStats['score_distribution']) {
  const counts = new Map(data.map(row => [row.range, row.count]))
  return ['0-59', '60-69', '70-79', '80-89', '90-100'].map((range, i) => ({
    label: ['<60', '60–<70', '70–<80', '80–<90', '90–100'][i],
    count: counts.get(range) ?? 0,
  }))
}

export function beijingTime(value: string | null) {
  if (!value) return '—'
  const date = new Date(/[Zz]|[+-]\d{2}:?\d{2}$/.test(value) ? value : value + 'Z')
  return Number.isNaN(date.valueOf()) ? '—'
    : new Date(date.valueOf() + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ')
}

export function duration(value: number) {
  const seconds = Math.max(0, Math.round(value))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  return [
    hours && `${hours}小时`,
    minutes && `${minutes}分`,
    (seconds % 60 || !seconds) && `${seconds % 60}秒`,
  ].filter(Boolean).join('')
}
