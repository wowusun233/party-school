import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Alert, Button, Drawer, Select, Skeleton } from 'antd'
import { BulbOutlined, FundProjectionScreenOutlined, ReloadOutlined } from '@ant-design/icons'
import { isAxiosError, isCancel } from 'axios'
import { useAuthStore } from '../stores/authStore'
import { beijingTime } from '../pages/Statistics/chartData'
import { getWeekDetail, type WeekReport, type WeekTopic } from '../services/teachingWeek'
import { readStatus, saveStatus } from './weeklyState'
import WeeklyEvidence, { rate } from './WeeklyEvidence'
import WeeklyFollowups, { fetchFollowupSummary } from './WeeklyFollowups'
import { MetricFailure } from './MetricFeedback'

const WeeklyPlan = lazy(() => import('../pages/AIQuery/WeeklyPlan'))
type Plan = { kind:'task'|'paper'; topic?:WeekTopic }
type ReviewState = Awaited<ReturnType<typeof fetchFollowupSummary>>

export async function loadWeeklyReport(orgId:number | undefined, ai:boolean, signal:AbortSignal) {
  if (ai) {
    try {
      return await getWeekDetail(orgId, true, signal)
    } catch (error) {
      const status = isAxiosError(error) && error.response?.status
      if (signal.aborted || isCancel(error) || status === 401 || status === 403) throw error
      // 研判服务不可用时，由详情接口重新核对同一范围的权限和事实，不能直接复用旧数据。
    }
  }
  return getWeekDetail(orgId, false, signal)
}

function CompletionLine({label, done, total}: {label:string; done:number; total:number}) {
  return <div className="week-completion">
    <span>{label}</span>
    <span aria-hidden><i style={{ width:total ? rate(done,total) : 0 }} /></span>
    <strong>{rate(done,total)}</strong>
    <span>{total ? done + ' / ' + total + ' 人次' : '无必修任务'}</span>
  </div>
}

function Facts({data}: {data:WeekReport}) {
  const {tasks, practice, inactivity} = data
  const supported = practice.topics.filter(t => !t.limited && t.id !== 'category:0')
  const topic = practice.limited ? undefined : supported.find(t => t.id === data.priority.topic_id) ?? supported[0]
  return <section className="week-facts" aria-label="本周教学指标">
    <h3>必修任务完成率</h3>
    <CompletionLine label="本周" done={tasks.done} total={tasks.total} />
    <CompletionLine label="上周同期" done={tasks.previous_done} total={tasks.previous_total} />
    <div className="week-pair">
      <div>
        <h3>近 7 天无学习记录</h3>
        <p>{inactivity.eligible ? <>
          <strong>{inactivity.count}</strong> / {inactivity.eligible} 人
        </> : '暂无符合统计条件的学员'}</p>
      </div>
      <div>
        <h3>{topic ? '普通练习首答正确率' : '普通练习参与人数'}</h3>
        <p>{topic ? <>
          <strong>{rate(topic.correct,topic.attempts)}</strong> · {topic.name}
          <small>{topic.participants} 人参与，答对 {topic.correct}/{topic.attempts} 题次</small>
        </> : data.members ? <><strong>{practice.participants}</strong> / {data.members} 人</> : '暂无学员'}</p>
      </div>
    </div>
  </section>
}

export function WeekNotes({data, showEvidence}: {data:WeekReport; showEvidence:boolean}) {
  const {priority, tasks, practice} = data
  if (!data.members) return null
  return <footer className="week-notes">
    {priority.focus !== 'empty' && <p className="week-advice">
      <b>{priority.source === 'ai' ? 'AI 建议' : '教学建议'}</b>　{priority.advice}
    </p>}
    <h3>统计说明</h3>
    <p>近 7 天只统计仍有任务未完成、且能连续观察满 7 天的学员。</p>
    <p>阅读时长、学完资料、复习、有效交卷和提交智能练习都计入学习记录。仅登录不计入。</p>
    {showEvidence ? <>
      <p>必修任务按人次统计。学完一项任务中所有已发布的资料，计为完成 1 人次。两周均按当前名单和任务设置计算。</p>
      <p>普通练习只统计当前可用的题目，排除考试保留题。每人每个题目版本取本周首次有效作答，关联多个知识点的题目在总数中只算一次。</p>
      <p>每个知识点至少有 5 人参与且覆盖所选范围内 30% 的学员，才显示正确率。原题和相同误选项分别满 3 人才展示。</p>
    </> : <>
      {priority.focus === 'empty' && <p>{priority.advice}</p>}
      {practice.limited && practice.participants > 0 && <p>普通练习参与人数或覆盖率不足，本周只显示参与人数。</p>}
      {tasks.changed && <p>任务、材料或学员名单有变动时，本周和上周的完成率都按当前设置计算。</p>}
    </>}
  </footer>
}

function Proposal({data, onChoose}: {data:WeekReport; onChoose:(value:Plan)=>void}) {
  const topics = data.practice.limited ? [] : data.practice.topics.filter(t => !t.limited && t.id !== 'category:0')
  const [topicId, setTopicId] = useState(data.priority.topic_id ?? topics[0]?.id)
  const topic = topics.find(t => t.id === topicId)
  return <section className="week-proposal" aria-label="选择教学方案">
    <h3>选择教学方案</h3>
    {topics.length > 0 && <Select aria-label="选择巩固知识点" value={topicId} onChange={setTopicId}
      options={topics.map(t => ({value:t.id, label:t.name + ' · 首答正确率 ' + rate(t.correct,t.attempts)}))} />}
    <p>阅读任务按组织安排，暂不支持只发给部分学员。编辑后先核对并保存草稿，发布时另行确认。</p>
    <div className="week-actions">
      <Button onClick={() => onChoose({kind:'task',topic})}>起草阅读任务</Button>
      <Button disabled={!topic} onClick={() => onChoose({kind:'paper',topic})}>起草专项练习卷</Button>
    </div>
    {!topic && <p className="week-note">暂时没有参与人数和覆盖率都达标的已分类知识点，无法推荐专项练习。</p>}
  </section>
}

type Props = {owner:string; onClose:()=>void}
export default function WeeklyDrawer({owner,onClose}:Props) {
  const [orgId, setOrgId] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [visible, setVisible] = useState(true)
  return <Drawer width="min(760px, 100vw)" rootClassName="week-drawer" open={visible}
    title={<span className="week-title"><FundProjectionScreenOutlined /> 本周教学管理分析</span>}
    closable={!busy} keyboard={!busy} maskClosable={!busy} onClose={() => !busy && setVisible(false)}
    afterOpenChange={open => { if (!open) onClose() }}>
    <Report key={owner + '/' + (orgId ?? 'all')} owner={owner} orgId={orgId} setOrgId={setOrgId} onBusy={setBusy} />
  </Drawer>
}

function Report({owner,orgId,setOrgId,onBusy}: {
  owner:string; orgId?:number; setOrgId:(id?:number)=>void; onBusy:(value:boolean)=>void
}) {
  const secretary = useAuthStore(s => s.user?.role === 'branch_secretary')
  const [data,setData] = useState<WeekReport>()
  const [failed,setFailed] = useState(false)
  const [loading,setLoading] = useState(true)
  const [revision,refresh] = useState(0)
  const [ai,setAi] = useState(false)
  const [dismissed,setDismissed] = useState(false)
  const [section,setSection] = useState<'evidence'|'proposal'>()
  const [plan,setPlan] = useState<Plan>()
  const [reviews,setReviews] = useState<ReviewState>()
  const [version,reloadReviews] = useState(0)
  const panel = useRef<HTMLDivElement>(null)
  const extra = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    setLoading(true)
    setFailed(false)
    loadWeeklyReport(orgId, ai, signal).then(next => {
      if (signal.aborted) return
      const state = readStatus(owner,next)
      if (state === 'unread') saveStatus(owner,next,'read')
      setDismissed(state === 'dismissed')
      setData(next)
    }).catch(() => {
      if (signal.aborted) return
      setData(undefined)
      setFailed(true)
    }).finally(() => { if (!signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [ai,orgId,owner,revision])

  useEffect(() => {
    const controller = new AbortController()
    fetchFollowupSummary(orgId,controller.signal).then(next => {
      if (!controller.signal.aborted) setReviews(next)
    }).catch(() => { if (!controller.signal.aborted) setReviews(undefined) })
    return () => controller.abort()
  }, [orgId,version])

  useEffect(() => {
    panel.current?.closest('.ant-drawer-body')?.scrollTo?.(0,0)
  }, [plan])

  useEffect(() => {
    if (section) extra.current?.scrollIntoView?.({block:'nearest'})
  }, [section])

  function reload(withAI:boolean) {
    setSection(undefined)
    setAi(withAI)
    refresh(n => n+1)
  }

  const review = <WeeklyFollowups key={version} orgId={orgId} onRefresh={() => reloadReviews(n => n+1)} />

  if (!data) return <div className="week-report">
    {failed ? <>
      <MetricFailure title="周报加载失败，请稍后重试" retry={() => reload(false)} />
      {orgId != null && <Button onClick={() => setOrgId()}>返回全部管理范围</Button>}
    </> : <Skeleton active paragraph={{rows:6}} />}
    {failed && review}
  </div>
  const {priority} = data
  const canInterpret = !dismissed && !['empty','coverage'].includes(priority.focus)
  const aiUnavailable = ai && !loading && priority.source !== 'ai'
  return <div ref={panel}>
    {plan ? <Suspense fallback={<Skeleton active />}>
      <WeeklyPlan orgId={orgId} kind={plan.kind} topic={plan.topic} onBack={() => setPlan(undefined)}
        trackingEnabled={reviews?.enabled === true} onBusyChange={onBusy} onPublished={() => reloadReviews(n => n+1)} />
    </Suspense> : <div className="week-report">
      <div className="week-scope">
        <Select aria-label="周报组织范围" value={orgId ?? 0} disabled={loading} showSearch optionFilterProp="label"
          onChange={v => setOrgId(v || undefined)} options={[
            {value:0,label:secretary ? '本组织及下级组织' : '全校'},
            ...data.organizations.map(o => ({value:o.id, label:o.name + '（直属）'})),
          ]} />
        <span>{data.members} 名学员 · {beijingTime(data.as_of)} 更新（北京时间）</span>
        <Button type="text" loading={loading && !ai} disabled={loading} icon={<ReloadOutlined />}
          aria-label="刷新周报" onClick={() => reload(false)} />
      </div>
      {!!reviews?.due_count && review}
      <section className="week-lead">
        <div className="week-kicker">{data.scope_name}　·　{data.week_key.slice(5)} 至 {data.end.slice(5,10)}</div>
        <h2>{priority.headline}</h2>
      </section>
      <Facts data={data} />
      {(canInterpret || aiUnavailable) && <div className="week-assist">
        {canInterpret && <Button type="link" loading={loading && ai} disabled={loading || priority.source === 'ai'}
          icon={<BulbOutlined />} onClick={() => reload(true)}>AI 辅助研判</Button>}
        <span role="status">{aiUnavailable ? 'AI 暂不可用，已显示最新统计结果与本地建议。'
          : ai && !loading ? 'AI 已根据汇总数据选择优先核对项。'
          : '点击后仅将去标识的汇总数字交给模型，选择优先核对项。'}</span>
      </div>}
      {dismissed && <Alert type="success" showIcon message="已标记为本周无需处理。仅在当前浏览器生效，已有安排不受影响。" />}
      <div className="week-actions">
        <Button aria-expanded={section === 'evidence'} disabled={loading}
          onClick={() => setSection(section === 'evidence' ? undefined : 'evidence')}>
          {section === 'evidence' ? '收起分析依据' : '查看分析依据'}</Button>
        {!dismissed && <Button type="primary" disabled={loading || !data.members}
          aria-expanded={section === 'proposal'} onClick={() => setSection(section === 'proposal' ? undefined : 'proposal')}>
          {section === 'proposal' ? '收起方案' : '调整方案'}</Button>}
        <Button type="text" disabled={loading} onClick={() => {
          saveStatus(owner,data,dismissed ? 'read' : 'dismissed')
          setDismissed(!dismissed)
          setSection(undefined)
        }}>{dismissed ? '撤销标记' : '本周无需处理'}</Button>
      </div>
      <div ref={extra}>
        {section === 'evidence' && <WeeklyEvidence data={data} />}
        {section === 'proposal' && <Proposal data={data} onChoose={setPlan} />}
      </div>
      {!reviews?.due_count && review}
      <WeekNotes data={data} showEvidence={section === 'evidence'} />
    </div>}
  </div>
}
