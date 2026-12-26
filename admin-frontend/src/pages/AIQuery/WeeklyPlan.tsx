import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, DatePicker, Input, InputNumber, Select, Space, Spin } from 'antd'
import { ArrowLeftOutlined } from '@ant-design/icons'
import { isAxiosError } from 'axios'
import request from '../../services/request'
import { getWeeklyOrgs, weeklyOptionsPath } from '../../services/teachingWeek'
import { paperAPI } from '../../services/paper'
import { taskAPI } from '../../services/task'
import { testAPI } from '../../services/test'
import { useAuthStore } from '../../stores/authStore'
import { initialRange, type Kind, type Org, type RecordInfo } from './planRules'
import SavedWork, { type Draft } from './SavedWork'
import { candidates, checkPlan, propose, validAudience, weeklyFields, weeklyNow, type Topic, type WeeklyOptions, type WeeklyProposal } from './weeklyRules'
import './weeklyPlan.css'

type Props = {
  orgId?: number
  kind: 'task' | 'paper'
  topic?: Topic
  trackingEnabled: boolean
  onBack: () => void
  onPublished: () => void
  onBusyChange?: (busy: boolean) => void
}

const services = { task: taskAPI, paper: paperAPI, exam: testAPI }
const titles = { task: '阅读巩固任务', paper: '专项练习卷', exam: '专项练习' }
const management = { task: '/tasks', paper: '/exam-papers', exam: '/tests' }
const difficulty: Record<string, string> = { easy: '简单', medium: '中等', hard: '较难' }

export default function WeeklyPlan(props: Props) {
  const user = useAuthStore(s => s.user)
  if (!user || !['branch_secretary', 'admin', 'super_admin'].includes(user.role))
    return <Alert type="warning" message="请先核对当前账号的管理权限。"/>
  return <PlanEditor {...props} key={[user.id, user.role, user.org_id, props.orgId, props.topic?.id, props.kind].join('/')}/>
}

function PlanEditor({ orgId, kind: initial, topic, trackingEnabled, onBack, onPublished, onBusyChange }: Props) {
  const [kind, setKind] = useState<Kind>(initial)
  const [orgs, setOrgs] = useState<Org[]>()
  const [scope, setScope] = useState(orgId)
  const [facts, setFacts] = useState<WeeklyOptions>()
  const [plan, setPlan] = useState<WeeklyProposal>()
  const [review, setReview] = useState(false)
  const [saved, setSaved] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const lock = useRef(false)
  const panel = useRef<HTMLElement>(null)
  const org = orgs?.find(o => o.id === scope)
  const exam = kind === 'exam', task = kind === 'task'
  const rows = facts && org ? candidates(kind, facts, org.id, topic) : []
  const selected = rows.filter(r => plan?.ids.includes(r.id))
  const problem = facts && plan ? checkPlan(kind, plan, facts) : undefined
  const fmt = exam ? 'YYYY-MM-DD HH:mm' : 'YYYY-MM-DD'
  const evidence = topic?.questions.find(q => q.wrong_option) ?? topic?.questions[0]
  const openList = () => window.open(management[kind], '_blank', 'noopener,noreferrer')

  useEffect(() => {
    let live = true
    getWeeklyOrgs().then(data => {
      if (!live) return
      setOrgs(data)
      if (orgId && !data.some(o => o.id === orgId)) {
        setScope(undefined)
        setError('周报中的组织已不在当前授权范围，请返回周报重新选择。')
      }
    }).catch(() => { if (live) setError('无法核对授权组织，请稍后重试。') })
    return () => { live = false }
  }, [orgId, retry])

  useEffect(() => {
    if (!org) return
    let live = true
    setFacts(undefined)
    setPlan(undefined)
    setError('')
    request.get<unknown, WeeklyOptions>(weeklyOptionsPath, { params: { org_id: org.id, topic_id: topic?.id } })
      .then(data => {
        if (!live) return
        if (!Array.isArray(data?.articles) || !Array.isArray(data.questions) ||
          data.weekly_scope?.org_id !== org.id || data.weekly_scope.topic_id !== (topic?.id ?? null) ||
          !validAudience(data)) {
          setError('无法确认候选内容所属范围，请检查周报服务版本。')
          return
        }
        const ids = propose(initial, candidates(initial, data, org.id, topic), topic)
        setFacts(data)
        setPlan({ orgId: org.id, members: data.members, ids, topic,
          audienceKey: data.audience_key, audienceCount: data.audience_count,
          title: ((topic?.name || org.name) + ' · ' + titles[initial]).slice(0, 120),
          description: topic ? '请阅读所选资料，复习「' + topic.name + '」的关键内容。' : '请阅读所选资料，巩固近期学习内容。',
          range: initialRange('', initial, weeklyNow()), minutes: 30, mandatory: false })
      }).catch(() => { if (live) setError('未能读取当前组织的候选内容，请稍后重试。') })
    return () => { live = false }
  }, [org, initial, topic?.id])

  useEffect(() => {
    panel.current?.closest('.ant-drawer-body')?.scrollTo?.(0, 0)
  }, [kind, review, saved, error])

  function markBusy(value: boolean) {
    setBusy(value)
    onBusyChange?.(value)
  }
  function change(fields: Partial<WeeklyProposal>) {
    if (plan && !busy && !saved) setPlan({ ...plan, ...fields })
  }

  async function save() {
    if (!plan || !review || !org || plan.orgId !== org.id || problem || uncertain || saved || lock.current) return
    lock.current = true
    markBusy(true)
    setError('')
    try {
      const result = await services[kind].create(weeklyFields(kind, plan))
      if (!result?.id || result.status !== 'draft') throw new Error('未取得明确的草稿状态')
      setSaved({ id: result.id, title: plan.title.trim(), orgId: plan.orgId, days: 7, least: true, paper: plan.paper, ids: plan.ids })
    } catch (e) {
      const status = isAxiosError(e) && e.response?.status
      if (!status || status >= 500 || status === 408) {
        setUncertain(true)
        setError('暂时无法确认保存结果。请先在管理页核实草稿，避免重复创建。')
      } else setError(e instanceof Error ? e.message : '保存未完成，请返回修改。')
    } finally {
      markBusy(false)
      lock.current = false
    }
  }

  function arrange(row: RecordInfo) {
    if (!plan || kind !== 'paper' || !saved || row.id !== saved.id) return
    setSaved(undefined)
    setReview(false)
    setKind('exam')
    setPlan({ ...plan, title: (row.title + ' · 练习').slice(0, 120), range: initialRange('', 'exam', weeklyNow()),
      paper: row.id, minutes: row.duration_minutes ?? plan.minutes })
  }

  return <section className="weekly-plan" ref={panel} aria-label="调整教学方案">
    <div className="weekly-plan-head">
      <Button type="text" icon={<ArrowLeftOutlined/>} disabled={busy} onClick={onBack}>返回周报</Button>
      <strong>{titles[kind]} · {saved ? '草稿详情' : review ? '核对方案' : '调整方案'}</strong>
    </div>
    {error && <Alert type="error" message={error} action={uncertain
      ? <Button onClick={openList}>核对草稿</Button> : !plan && <Button onClick={() => { setError(''); setRetry(v => v + 1) }}>重试</Button>}/>}
    {!error && (!orgs || org && !facts) && <Spin/>}
    {orgs && !orgs.length && <Alert type="info" message="当前账号没有可管理的组织。"/>}
    {!!orgs?.length && !saved && !review && !exam && <label>
      {task ? '发放组织' : '选题依据'}　
      <Select aria-label="选择一个授权组织" placeholder="请指定一个组织" showSearch optionFilterProp="label"
        value={org?.id} onChange={id => { setPlan(undefined); setFacts(undefined); setScope(id) }}
        options={orgs.map(o => ({ value: o.id, label: o.name + ' · #' + o.id }))}/>
    </label>}
    {plan && facts && org && (saved ? <SavedWork key={kind + '-' + saved.id} kind={kind} draft={saved} query=""
      weekly={{ plan, trackingEnabled, onPublished }} arrange={arrange} setBusy={markBusy} close={onBack} openList={openList}/>
      : <>
        <div className="weekly-plan-scope">
          <strong>{org.name} · #{org.id}</strong>
          <p>{task ? '任务' : '练习'}下发后，组织直属的 {plan.audienceCount} 个在用账号均可见。其中 {plan.members} 名在用学员纳入教学评估。</p>
          {orgId && orgId !== org.id && <p>已更换组织。原周报只作为参考，候选内容按当前组织重新筛选。</p>}
          <p>{kind === 'paper' ? '本次只组卷。试卷发布后还需单独安排练习，学员才会收到。'
            : '发布面向整个所选组织，暂不支持只发给部分学员。若仅需个人跟进，请返回周报。'}</p>
          {!!topic && <p>周报依据 · {topic.name}{topic.id.startsWith('category:') ? '（题目分类）' : ''}</p>}
          {evidence?.wrong_option && <p>请结合原题 #{evidence.id} 中的常见误选「{evidence.wrong_option}」，核对{task ? '教材是否覆盖该考点' : '新题是否能检验相同概念'}。</p>}
          {evidence && <details><summary>查看原题 #{evidence.id}{evidence.wrong_option && ' · 常见误选 ' + evidence.wrong_option}</summary>
            <p>{evidence.stem}</p>
            {evidence.analysis && <p>题库解析　{evidence.analysis}</p>}
            {!!topic?.materials?.length && <p>周报教材　{topic.materials.map(c => c.title).join('、')}</p>}
          </details>}
        </div>
        {review ? <div className="weekly-preview">
          <strong>{kind === 'paper' ? '试卷预览' : '学员端内容预览'}</strong>
          <h3>{plan.title}</h3>
          {task && <p>{plan.mandatory ? '必修' : '选修'} · {plan.description}</p>}
          {!task && <p>{exam && '普通练习 · 限一次 · '}共 {plan.ids.length} 题 · {plan.minutes} 分钟 · 满分 {plan.ids.length*5} 分</p>}
          {kind !== 'paper' && <p>{plan.range[0].format(fmt)} 至 {plan.range[1].format(fmt)}</p>}
          <ol>{selected.map(r => <li key={r.id}>{r.name}</li>)}</ol>
        </div> : <>
          <label>名称<Input aria-label="草稿名称" value={plan.title} maxLength={120} onChange={e => change({ title: e.target.value })}/></label>
          {!exam && <div>
            <strong>{task ? '阅读材料' : '练习题目'} · 可用 {rows.length} {task ? '篇' : '道'}，已选 {selected.length} {task ? '篇' : '道'}</strong>
            <p>{task ? topic ? '优先选择该考点关联且仍有人未读的文章。替换为其他文章时请自行核对内容。' :
              '优先选择近 7 天阅读人数较少的已发布文章。' :
              '同一考点下按近期练习难度优先选题，排除原题、近 7 天已答题和正式考试预留题。'}</p>
            {task && topic && !rows.some(r => r.linked) && <Alert type="info" message="没有本组织可读的关联文章，请手动核对和选材。"/>}
            {!task && rows.length < 3 && <Alert type="info" message={'可用新题仅 ' + rows.length + ' 道，不会用原题或其他考点补足。'}/>}
            <Select mode="multiple" aria-label={task ? '选择教材' : '选择新题'} value={plan.ids} onChange={ids => change({ ids })}
              placeholder={task ? '搜索可读文章' : '选择题目'} optionFilterProp="label" maxTagCount={3}
              options={rows.map(c => ({value:c.id, label:c.name + ' · #' + c.id + ' · ' + (task
                ? (c.linked ? '考点关联 · ' : '') + c.readers + ' 人读过' : difficulty[c.difficulty ?? ''] || '难度未标注')}))}/>
            <ul>{selected.map(c => <li key={c.id}>#{c.id}　{c.name}{task && topic && !c.linked && '（手选资料）'}</li>)}</ul>
          </div>}
          {task && <>
            <label>任务说明<Input.TextArea aria-label="任务说明" rows={2} value={plan.description} onChange={e => change({ description: e.target.value })}/></label>
            <Checkbox checked={plan.mandatory} onChange={e => change({ mandatory: e.target.checked })}>设为必修任务</Checkbox>
          </>}
          {kind === 'paper' ? <label>答题时长　
            <InputNumber aria-label="答题时长" min={1} max={600} precision={0} value={plan.minutes} onChange={v => change({ minutes:v ?? 0 })}/> 分钟
            <p>每题 5 分 · 满分 {selected.length * 5} 分 · 及格 {selected.length * 3} 分</p></label>
            : <label>{exam ? '练习时间 · 试卷 #' + plan.paper + ' · 普通练习，限一次' : '任务起止日期'}
              <DatePicker.RangePicker value={plan.range} allowClear={false} showTime={exam} format={fmt}
                onChange={r => { if (r?.[0] && r[1]) change({ range: [r[0],r[1]] }) }}/>
            </label>}
          {exam && <p>按北京时间安排，已核对本组织及直属在用账号的已发布考试和练习。</p>}
        </>}
        {problem && <Alert type="warning" message={problem}/>}
        {review && <p>确认后仅保存草稿。发布需要再次确认。</p>}
        {!uncertain && <Space wrap>
          <Button disabled={busy} onClick={review ? () => { setError(''); setReview(false) } : onBack}>{review ? '返回修改' : '取消'}</Button>
          {review ? <Button type="primary" disabled={!!problem} loading={busy} onClick={save}>确认保存草稿</Button>
            : <Button type="primary" disabled={!!problem} onClick={() => setReview(true)}>核对方案</Button>}
        </Space>}
      </>)}
  </section>
}
