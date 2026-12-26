import type { RelatedPaper } from '../../services/revisions'

// 一场考试可能使用多套试卷。影响人数和考试场次不能按试卷行数累加。
export function impactSummary(papers: RelatedPaper[]) {
  const all = new Set<number>()
  const frozen = new Set<number>()
  const pending = new Set<number>()
  for (const paper of papers) {
    for (const exam of paper.exams) {
      all.add(exam.id)
      if (exam.frozen) frozen.add(exam.id)
      else if (exam.status === 'published') pending.add(exam.id)
    }
  }
  return {
    exams: all.size,
    frozen: frozen.size,
    needsCheck: pending.size > 0 || papers.some(p => p.status === 'published' && !p.exams.length),
  }
}
