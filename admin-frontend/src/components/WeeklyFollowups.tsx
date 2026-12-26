import { useCallback, useRef, useState } from 'react'
import { Alert, Button, Pagination, Popconfirm, Skeleton, Tag } from 'antd'
import { useMetricResource } from '../hooks/useMetricResource'
import type { weeklyPublication } from '../pages/AIQuery/weeklyRules'
import request from '../services/request'
import './weekly-followups.css'

const path = '/admin/teaching-followups'

export type FollowupSummary = { enabled: boolean; due_count: number; pending_count: number }
type Comparison = {
  matched: number; before_only: number; after_only: number; neither: number
  pairs: number; before_correct: number | null; after_correct: number | null; delta: number | null
}
type Followup = {
  id: number; activity_id: number; kind: 'task' | 'exam'; title: string; org_name: string
  topic_name: string | null; published_at: string; starts_at: string; due_at: string
  due: boolean; members: number; excluded: number; completed: number | null
  comparison: Comparison | null; can_close: boolean
}
type Followups = { enabled: boolean; total: number; items: Followup[] }
type Props = { orgId?: number | null; onRefresh?: () => void }

export function fetchFollowupSummary(orgId?: number | null, signal?: AbortSignal) {
  return request.get<unknown, FollowupSummary>(path + '/summary', { params: { org_id: orgId }, signal })
}

// 不安排复查时也由同一接口原子校验发布范围。响应不明时先核实状态，不改走普通发布。
export async function publishWeeklyActivity(body: ReturnType<typeof weeklyPublication>) {
  const result = await request.post<unknown, { id: number | null; due_at: string | null }>(path + '/publish', body)
  const confirmed = body.track
    ? result?.id != null && Number.isSafeInteger(result.id) && result.id > 0 &&
      typeof result.due_at === 'string' && Number.isFinite(Date.parse(result.due_at))
    : result?.id === null && result.due_at === null
  if (!confirmed) throw new Error('无法确认周报发布结果')
}

// 接口已经按北京时间返回，避免不同系统时区把复查日显示成前一天。
const local = (iso: string) => iso.slice(0, 16).replace('T', ' ')

function Result({ row }: { row: Followup }) {
  const stats = row.comparison
  return <>
    <p>{row.kind === 'task' ? '完成全部文章' : '完成交卷'} <strong>{row.completed} / {row.members - row.excluded} 人</strong></p>
    {stats ? <>
      {stats.delta !== null && <p>
        同批 {stats.matched} 人首答正确 <strong>{stats.before_correct}/{stats.pairs} → {stats.after_correct}/{stats.pairs}</strong>，
        {stats.delta === 0 ? '与前测持平' :
          (stats.delta > 0 ? '提高 ' : '下降 ') + Math.abs(stats.delta) + ' 个百分点'}。
      </p>}
      <p className="week-review-note">
        两次可比较 {stats.matched} 人，前测有答题但未匹配到复查题 {stats.before_only} 人，
        仅复查有答题 {stats.after_only} 人，两次均无有效答题 {stats.neither} 人。
        {stats.delta === null ? '共同参与且有可比题目的学员不足 5 人或覆盖率低于 30%，暂不判断掌握变化。' : '仅描述观察到的变化。'}
      </p>
    </> : <p className="week-review-note">缺少关联知识点或可比的作答记录，仅展示完成情况。</p>}
  </>
}

function ReviewList({ orgId, onRefresh }: Props) {
  const [page, setPage] = useState(1)
  const [pending, setPending] = useState<number>()
  const [error, setError] = useState('')
  const lock = useRef(false)
  const fetcher = useCallback((params?: { org_id?: number }, signal?: AbortSignal) =>
    request.get<unknown, Followups>(path, { params: { ...params, page }, signal }), [page])
  const { data, loading, failed, retry } = useMetricResource(fetcher, orgId ?? undefined, true, 120_000)

  async function close(id: number) {
    if (lock.current) return
    lock.current = true
    setPending(id)
    setError('')
    try {
      await request.post(path + '/' + id + '/close', { confirmed: true })
      if (page > 1 && data?.items.length === 1) setPage(page - 1)
      else retry()
      onRefresh?.()
    } catch {
      setError('暂时无法确认跟进状态，请刷新后核对。')
      retry()
    } finally {
      setPending(undefined)
      lock.current = false
    }
  }

  if (loading) return <Skeleton active title={false} paragraph={{ rows: 1 }} />
  if (failed) return <Alert type="warning" message="复查记录加载失败"
    action={<Button size="small" onClick={retry}>重试</Button>} />
  if (!data?.enabled) return <p className="week-review-note">当前环境尚未启用七天复查。</p>
  if (!data.total) return <p className="week-review-note">当前没有需要跟进的教学安排。</p>
  return <>
    {error && <Alert type="warning" message={error} />}
    {data.items.map(row => <article key={row.id} className="week-review">
      <header>
        <Tag color={row.due ? 'gold' : 'blue'}>{row.due ? '到期复查' : '待复查'}</Tag>
        <strong>{row.title}</strong>
      </header>
      <p className="week-review-note">{row.org_name} · {row.kind === 'task' ? '阅读任务' : '专项练习'} #{row.activity_id}
        {row.topic_name && ' · ' + row.topic_name}</p>
      <p>发布时 {row.members} 人{row.excluded > 0 && '，其中 ' + row.excluded + ' 人已离开当前学习范围，未计入复查'}。</p>
      {row.due && <Result row={row} />}
      <details>
        <summary>{local(row.due_at)} {row.due ? '复查依据' : '复查'}</summary>
        <p className="week-review-note">按北京时间统计。基线取 {local(row.published_at)} 发布前 7 天，
          复查观察期从 {local(row.starts_at)} 起算 7 天。只保留发布时就在该组织且仍在学的成员。</p>
        {row.topic_name && <p className="week-review-note">
          仅比较同一人、同一知识点、同一难度的等量普通练习首答，排除原题、继承题版和重复题干。
          {row.kind === 'exam' ? '复查只统计本场练习。' : '阅读任务的掌握变化来自同期练习。'}
        </p>}
      </details>
      {row.can_close && <Popconfirm title="结束这项跟进？" description="仅从待复查列表移除，已发布的活动继续保留。"
        okText="结束跟进" cancelText="取消" onConfirm={() => close(row.id)}>
        <Button type="link" loading={pending === row.id} disabled={pending !== undefined}>结束跟进</Button>
      </Popconfirm>}
    </article>)}
    {data.total > 5 && <Pagination simple current={page} total={data.total} pageSize={5}
      disabled={pending !== undefined} onChange={setPage} showSizeChanger={false} />}
  </>
}

export default function WeeklyFollowups(props: Props) {
  return <section className="week-reviews" aria-label="七天复查">
    <h3>七天复查</h3>
    <ReviewList {...props} key={props.orgId ?? 'scope'} />
  </section>
}
