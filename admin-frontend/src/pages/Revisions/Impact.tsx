import type { Review } from '../../services/revisions'
import StatusPill from '../../components/StatusPill'
import { impactSummary } from './paperImpact'

const paperLabels = { draft: '草稿', published: '已发布', archived: '已归档' }
const examLabels = { draft: '草稿', published: '已发布', ended: '已结束' }

export default function Impact({ item, date }: { item: Review; date: string }) {
  const papers = item.papers ?? []
  const summary = impactSummary(papers)
  return <section className="rev-impact" aria-label="试卷与考试影响范围">
    <div className="rev-spread">
      <strong>生效日期　{date}（北京时间）</strong>
      <span>影响范围　{item.paper_count} 份试卷 · {summary.exams} 场考试 · {item.answer_count} 条答题记录</span>
    </div>
    {summary.frozen > 0 && <p>{summary.frozen} 场正式考试已有学员领卷，全场沿用原题，历史答卷和成绩保持不变。</p>}
    {summary.needsCheck && <p className="rev-warning">请在新题生效前核对下方标有“需核对”的考试和已发布但尚未关联考试的试卷，必要时重新组卷。</p>}
    {!!papers.length && <details className="rev-source">
      <summary>受影响试卷明细（{papers.length}）</summary>
      {papers.map(paper => <section key={paper.id} className="rev-paper">
        <div className="rev-tools">
          <b>试卷 #{paper.id}　{paper.title}</b>
          <StatusPill noDot tone={paper.status === 'published' ? 'blue' : 'gray'}>{paperLabels[paper.status]}</StatusPill>
        </div>
        {!paper.exams.length && <span className="rev-muted">尚未关联考试</span>}
        {paper.exams.map(exam => <div key={exam.id} className="rev-spread">
          <span>考试 #{exam.id}　{exam.title} · {examLabels[exam.status]}</span>
          {exam.frozen ? <StatusPill tone="blue">全场沿用原题</StatusPill> :
            exam.status === 'published' ? <StatusPill tone="gold">需核对</StatusPill> :
            <span className="rev-muted">{exam.status === 'ended' ? '保留历史记录' : '发布前核对'}</span>}
        </div>)}
      </section>)}
    </details>}
  </section>
}
