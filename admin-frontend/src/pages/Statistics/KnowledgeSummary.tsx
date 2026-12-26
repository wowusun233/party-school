import { lazy, Suspense, useState } from 'react'
import { Empty, Pagination, Skeleton } from 'antd'
import { MetricFailure } from '../../components/MetricFeedback'
import { useMetricResource } from '../../hooks/useMetricResource'
import { statisticsAPI } from '../../services/statistics'
import { pct } from '../Adaptive/data'

const LearningSituation = lazy(() => import('../Adaptive'))

function BranchKnowledge({ orgId }: { orgId?: number }) {
  const { data, failed, retry } = useMetricResource(statisticsAPI.getKnowledge, orgId)
  const [page, setPage] = useState(1)
  if (failed) return <MetricFailure title="知识点掌握情况加载失败" retry={retry} />
  if (!data) return <Skeleton active />
  if (!data.topics.length) return <Empty description="当前范围还没有知识点作答记录" />
  const topics = [...data.topics].sort((a, b) =>
    (a.mastery ?? Infinity) - (b.mastery ?? Infinity) || b.due - a.due)
  const current = Math.min(page, Math.ceil(topics.length / 6))
  return <div className="statistics-topics">
    <p>参与作答 {data.observed} / {data.learners} 人，已到复习时间 {data.due} 人次。同一人有多个知识点到期时分别计数。</p>
    <p className="statistics-note">只展示有作答记录的知识点，掌握程度低的排在前面。掌握程度根据作答表现估计，与实际答对率不同，参与人数少时请结合课堂表现判断。</p>
    {topics.slice((current - 1) * 6, current * 6).map(t =>
      <article key={t.id}>
        <h3>{t.name}</h3>
        <div>
          <strong>掌握程度　{pct(t.mastery)}</strong>
          <span>{t.learners} 人参与，共 {t.samples} 条记录</span>
          <span>{t.due} 人需要复习</span>
          <span>预计能记住的概率　{pct(t.mean_recall)}</span>
        </div>
      </article>)}
    {topics.length > 6 && <Pagination simple current={current} total={topics.length} onChange={setPage}
      pageSize={6} showSizeChanger={false} />}
  </div>
}

export function KnowledgeSummary({ orgId, isAdmin, open, onChange }: {
  orgId?: number; isAdmin: boolean; open: boolean; onChange: (value: boolean) => void
}) {
  return <details className="card-flat statistics-knowledge" open={open} onToggle={event => onChange(event.currentTarget.open)}>
    <summary>知识点掌握情况<span>{open ? '收起' : '展开查看哪些知识点需要多练'}</span></summary>
    {open && (isAdmin
      ? <Suspense fallback={<Skeleton active />}><LearningSituation embedded orgId={orgId} /></Suspense>
      : <BranchKnowledge orgId={orgId} />)}
  </details>
}
