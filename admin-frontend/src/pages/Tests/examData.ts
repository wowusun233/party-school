type PageQuery = { page: number; page_size: number; status?: 'published' }
type Page<T> = { items: T[]; total: number }

export async function paperOptions<T>(
  load: (query: PageQuery, signal: AbortSignal) => Promise<Page<T> | T[]>,
  signal: AbortSignal,
  status?: 'published',
) {
  const rows: T[] = []
  for (let page = 1; ; page++) {
    const result = await load({ page, page_size: 100, status }, signal)
    signal.throwIfAborted()
    if (Array.isArray(result)) return result
    rows.push(...result.items)
    if (!result.items.length || !result.total || rows.length >= result.total) return rows
  }
}

type PaperSource = {
  paper_group_id?: number | null
  paper_group_count?: number
  paper_ids?: number[]
  parallel_count?: number
}

export function parallelLabel(exam: PaperSource) {
  const count = exam.parallel_count || exam.paper_ids?.length || exam.paper_group_count || 0
  return count || exam.paper_group_id ? `平行 ${count} 套` : ''
}

type Score = { score: number; max_score?: number | null }

// 旧答卷没有满分快照时，先沿用同场记录，再按试卷 ID 查询（含已归档试卷）。
export async function examMaximum(
  rows: (Score & { submit_time: string })[],
  paperId: number | null,
  getPaper: (id: number) => Promise<{ total_score: number }>,
) {
  const recorded = rows.find(r => (r.max_score ?? 0) > 0)?.max_score
  if (recorded) return recorded
  if (!paperId || !rows.some(r => r.submit_time && r.score != null)) return 100
  const paper = await getPaper(paperId).catch(() => null)
  return paper?.total_score || 100
}

export function scoreDistribution(rows: Score[], maximum: number) {
  const mixed = rows.some(r => r.max_score && r.max_score !== maximum)
  const limit = mixed ? 100 : maximum
  const boundary = (i: number) => Number((i * limit / 5).toFixed(3))
  const categories = Array.from({ length: 5 }, (_, i) => `${boundary(i)}-${boundary(i + 1)}`)
  const values = [0, 0, 0, 0, 0]
  for (const row of rows) {
    const index = Math.ceil(row.score * 5 / (row.max_score || maximum)) - 1
    values[Math.min(4, Math.max(0, index))]++
  }
  return { categories, values, axisName: mixed ? '得分率 (%)' : '分数段' }
}
