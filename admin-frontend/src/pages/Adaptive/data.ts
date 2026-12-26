import type { Item, PaperTarget, QuestionKind, Topic } from '../../services/adaptive'

export const kinds: Record<QuestionKind, string> = {
  single_choice: '单选题', multi_choice: '多选题', true_false: '判断题',
}
export const kindsList = Object.keys(kinds) as QuestionKind[]

export function pct(n: number | null) {
  return n == null ? '暂无数据' : (Math.round(n * 1000) / 10) + '%'
}

export function irtValue(n: number) {
  const value = n.toFixed(2)
  return value === '-0.00' ? '0.00' : value
}

// 对应题库的三档难度参考值 -1、0、1。精确值仍在展开说明中显示。
export function difficultyLabel(value: number) {
  return value <= -.5 ? '较易' : value >= .5 ? '较难' : '适中'
}

export function studyAdvice(t: Topic) {
  if (!t.question_count) return '暂无可组卷的题目，请先查看关联试题。'
  if (t.mastery == null) return t.previous_mastery != null || t.version
    ? '更新后还没有作答记录，建议先用新题练习。'
    : '还没有作答记录，可先安排一次摸底练习。'
  if (t.learners === 1) return '仅 1 人作答，建议让更多学员练习后再判断。'
  // 沿用学员端的掌握估计参考线。复习到期与掌握不足分开提示。
  if (t.mastery < .6) return t.version
    ? '新版内容掌握得还不够好，建议先讲解变化，再练习。'
    : '掌握程度偏低，建议先讲解，再做针对性练习。'
  if (t.due) return '已有学员到复习时间，可安排短练习帮助回忆。'
  return '暂无学员到复习时间，可按原计划巩固。'
}

export function primaryTopic(topics: Topic[], requested: string | null, question: number) {
  if (requested) return topics.find(t => t.id === requested)
  if (question) {
    const matches = topics.filter(t => t.question_ids.includes(question) ||
      t.rules.some(r => r.question_id === question || r.active_question_id === question))
    return matches.find(t => t.kind === 'rule') ?? matches[0]
  }
  return topics.find(t => t.rules.length > 0) ?? topics.find(t => t.kind === 'manual') ?? topics[0]
}

/** 若 A 依赖 B，则 B 不得再依赖 A。包括多层依赖。 */
export function excludedParents(topics: Topic[], id?: string) {
  const children = new Map<string, string[]>()
  for (const t of topics) {
    for (const p of t.prerequisites) {
      if (!children.has(p)) children.set(p, [])
      children.get(p)!.push(t.id)
    }
  }
  const excluded = new Set<string>()
  if (id) excluded.add(id)
  for (const key of excluded) {
    for (const child of children.get(key) ?? []) excluded.add(child)
  }
  return excluded
}

export function selectPool(items: Item[], topics: string[]) {
  const selected = new Set(topics)
  const pool = items.filter(q => !q.held && (!selected.size || q.topic_ids.some(id => selected.has(id))))
  const counts = { single_choice: 0, multi_choice: 0, true_false: 0 }
  const revised = { ...counts }
  for (const item of pool) {
    counts[item.question_type]++
    if (item.revised) revised[item.question_type]++
  }
  return { counts, revised, total: pool.length }
}

export function revisionLimit(counts: PaperTarget['counts'], pool: ReturnType<typeof selectPool>) {
  return kindsList.reduce((sum, kind) => sum + Math.min(counts[kind], pool.revised[kind]), 0)
}

export function validateTarget(target: PaperTarget, pool: ReturnType<typeof selectPool>) {
  const { counts, min_revised, target_difficulty, seed } = target
  const total = kindsList.reduce((sum, kind) => sum + counts[kind], 0)
  if (total < 1 || total > 100) return '试卷总题数应在 1 到 100 之间。'
  for (const kind of kindsList) {
    if (!Number.isInteger(counts[kind]) || counts[kind] < 0) return '请填写各题型的数量。'
    if (counts[kind] > pool.counts[kind]) return kinds[kind] + '只有 ' + pool.counts[kind] + ' 道，请减少题数或扩大选题范围。'
  }
  const possible = revisionLimit(counts, pool)
  if (!Number.isInteger(min_revised) || min_revised < 0 || min_revised > possible) {
    return '按当前题型和题数，最多能选 ' + possible + ' 道修订题。请减少必选的修订题或扩大选题范围。'
  }
  if (!Number.isFinite(target_difficulty) || target_difficulty < -2 || target_difficulty > 2) return '目标难度需在 −2 到 2 之间。'
  if (!Number.isInteger(seed) || seed < 0 || seed > 2147483647) return '随机种子需为 0 到 2147483647 之间的整数。'
}

export function rankTopics(topics: Topic[]) {
  // 无证据的知识点单列在末尾，不等同于掌握度 0。
  return [...topics].sort((a, b) => (a.mastery ?? Infinity) - (b.mastery ?? Infinity) || b.due - a.due)
}
