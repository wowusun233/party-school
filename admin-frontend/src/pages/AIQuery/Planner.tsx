import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, DatePicker, Input, InputNumber, Modal, Select, Space, Spin, message } from 'antd'
import { isAxiosError } from 'axios'
import request from '../../services/request'
import { taskAPI } from '../../services/task'
import { paperAPI } from '../../services/paper'
import { testAPI } from '../../services/test'
import { useAuthStore } from '../../stores/authStore'
import Evidence, { type EvidenceFacts } from './Evidence'
import SavedWork, { type Draft } from './SavedWork'
import { initialRange, labels, organizationFor, planText, requestedCount, scheduleError, type Kind, type Org, type Range } from './planRules'

type Paper = { id: number; title: string; status: string; duration_minutes: number }
const routes = { task: 'tasks', paper: 'papers', exam: 'tests' } as const
const api = { task: taskAPI, paper: paperAPI, exam: testAPI }
const path = '/ai/assistant/options'

type Props = {
  query: string
  initial: Kind
  close: () => void
  openList: (list: 'tasks' | 'papers' | 'tests') => void
}

export default function Planner({ query, initial, close, openList }: Props) {
  const home = useAuthStore(s => s.user?.org_id)
  const [kind, setKind] = useState(initial)
  const task = kind === 'task', exam = kind === 'exam'
  const [orgs, setOrgs] = useState<Org[]>([])
  const [oid, setOid] = useState<number>()
  const [facts, setFacts] = useState<EvidenceFacts>()
  const [papers, setPapers] = useState<Paper[]>([])
  const [paper, setPaper] = useState<number>()
  const [ids, setIds] = useState<number[]>([])
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [minutes, setMinutes] = useState<number | null>(30)
  const [least, setLeast] = useState(!/未读完|未完成|读了一半/.test(query))
  const [mandatory, setMandatory] = useState(!query.includes('选修'))
  const [days, setDays] = useState(/近\s*(90|九十)\s*天/.test(query) ? 90 : /近\s*(30|三十)\s*天/.test(query) ? 30 : 7)
  const [range, setRange] = useState<Range>(() => initialRange(query, initial))
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState<Draft>()
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [retry, setRetry] = useState(0)
  const [review, setReview] = useState(false)
  const [manage, setManage] = useState(() => {
    const text = planText(query)
    return /管理|修改|结束|关闭|归档|调整|上次保存|之前保存|保存的/.test(text)
      || (/草稿/.test(text) && !/新建|生成|创建|拟定|起草/.test(text))
  })
  const panel = useRef<HTMLDivElement>(null)
  const lock = useRef(false)
  const org = orgs.find(o => o.id === oid)
  const choices = task ? facts?.articles : facts?.questions
  const source = papers.find(p => p.id === paper)
  const requested = requestedCount(query, kind)
  const fmt = exam ? 'YYYY-MM-DD HH:mm:ss' : 'YYYY-MM-DD'
  const editing = !review && !manage && !saved

  useEffect(() => {
    panel.current?.closest('.ant-modal-body')?.scrollTo(0, 0)
  }, [review, saved, manage, kind, error])

  useEffect(() => {
    if (manage || orgs.length) return
    let live = true
    setError('')
    request.get<unknown, Org[]>(path).then(data => {
      if (!live) return
      setOrgs(data)
      setOid(organizationFor(query, data, home))
      if (!data.length) setError('没有可管理的组织，请联系管理员核对权限。')
    }).catch(() => { if (live) setError('读取组织失败，请稍后重试。') })
    return () => { live = false }
  }, [query, home, manage, orgs.length, retry])

  useEffect(() => {
    if (!org || manage || saved) return
    let live = true
    setFacts(undefined)
    setError('')
    setIds([])
    Promise.all([
      request.get<unknown, EvidenceFacts>(path, { params: { org_id: org.id, days } }),
      exam ? paperAPI.getList({ page: 1, page_size: 100, status: 'published' }) : Promise.resolve([]),
    ]).then(([f, res]) => {
      if (!live) return
      const catalog: Paper[] = (res.items || res).filter((p: Paper) => p.status === 'published')
      setPapers(catalog)
      setPaper(prev => catalog.some(p => p.id === prev) ? prev : undefined)
      setFacts(f)
      const limit = Math.min(100, requested ?? (task ? 3 : 10))
      const suggested = task && least
        ? (f.articles.some(c => c.readers > 0) ? f.articles.filter(c => c.unread > 0) : [])
        : (task ? f.articles : f.questions).filter(c => c.count > 0).sort((a, b) => b.count - a.count)
      if (!exam) setIds(suggested.slice(0, limit).map(c => c.id))
      setTitle(prev => prev || org.name + (task ? '阅读巩固任务' : exam ? '阶段考试' : '专项练习卷'))
      if (task && suggested.length) setDescription(prev => prev || (least
        ? '请阅读所选专题，补充近期较少涉及的内容。'
        : '请完成所选学习资料，重点复习尚未读完的内容。'))
    }).catch(() => { if (live) setError('读取学习数据或试卷失败，请重试。') })
    return () => { live = false }
  }, [org, days, task, exam, manage, least, retry, saved, requested])

  const problem = !facts || !org ? '请选择授权组织。'
    : !title.trim() ? '请填写名称。'
    : kind !== 'paper' && !facts.members ? '该组织没有在用学员，请更换组织。'
    : exam && !source ? (papers.length ? '请选择已发布的试卷。' : '最近 100 份试卷中暂无可用试卷，请先发布试卷。')
    : !exam && !ids.length ? (task ? '请选择至少一篇文章。' : '请选择至少一道试题。')
    : kind === 'paper' && (!minutes || minutes < 1 || minutes > 600) ? '答题时长应为 1 至 600 分钟。'
    : scheduleError(kind, range, source?.duration_minutes)

  async function save() {
    if (lock.current || problem || !review || !org || saved || uncertain) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const fields = task ? {
        org_id: org.id, description, is_mandatory: mandatory, content_ids: ids,
        start_date: range[0].format(fmt), end_date: range[1].format(fmt),
      } : exam ? {
        paper_id: paper, start_time: range[0].format(fmt), end_time: range[1].format(fmt),
        test_type: 'formal_exam', max_attempts: 1, assignee_type: 'org', assignee_ids: [org.id],
      } : {
        question_ids: ids.map(question_id => ({ question_id, score: 5 })),
        pass_score: ids.length * 3, duration_minutes: minutes,
      }
      const draft = await api[kind].create({ ...fields, title: title.trim() })
      if (!draft?.id) throw new Error('未收到草稿编号')
      setSaved({ id: draft.id, orgId: org.id, days, least, paper, ids, title: title.trim() })
      message.success('草稿已保存，尚未发布')
    } catch (e) {
      const status = isAxiosError(e) && e.response?.status
      // 断网、超时或服务端错误时，写入可能已经成功，禁止在当前对话里重复创建。
      if (!status || status >= 500 || status === 408) {
        setUncertain(true)
        setError('暂时无法确认保存结果。请先进入管理页查看是否已有这份草稿，避免重复创建。')
      } else setError(e instanceof Error ? e.message : '保存未完成，请检查方案。')
    } finally {
      setBusy(false)
      lock.current = false
    }
  }

  function switchKind(next: Kind, selected?: number) {
    setManage(false)
    setSaved(undefined)
    setReview(false)
    setKind(next)
    setRange(initialRange(query, next))
    setPaper(selected)
    setFacts(undefined)
    setTitle('')
    setDescription('')
    setError('')
    setRetry(n => n + 1)
  }

  const heading = manage ? '管理' : saved ? '草稿详情' : review ? '核对草稿' : '拟定方案'
  return <Modal open width="min(1180px,96vw)" className="plan-review" style={{ top: '4vh' }}
    title={labels[kind] + ' · ' + heading} onCancel={close} closable={!busy} maskClosable={false} keyboard={!busy}
    footer={manage || saved ? null : <Space wrap>
      <Button disabled={busy} onClick={close}>取消</Button>
      {editing && <Button onClick={() => { setError(''); setManage(true) }}>已有草稿</Button>}
      <Button disabled={busy} onClick={() => openList(routes[kind])}>进入{labels[kind]}管理</Button>
      {editing && <Button type="primary" disabled={!!problem} onClick={() => setReview(true)}>核对方案</Button>}
      {review && !uncertain && <>
        <Button disabled={busy} onClick={() => { setError(''); setReview(false) }}>返回修改</Button>
        <Button type="primary" loading={busy} disabled={!!problem} onClick={save}>确认保存草稿</Button>
      </>}
    </Space>}>
    <div className="plan-content" ref={panel}>
      {query && <p style={{ overflowWrap: 'anywhere' }}>你的要求：{query}</p>}
      {error && <Alert type="error" message={error} action={editing
        ? <Button size="small" onClick={() => setRetry(n => n + 1)}>重试</Button> : undefined}/>}
      {manage || saved ? <SavedWork kind={kind} query={query} draft={saved} close={close} setBusy={setBusy}
        openList={() => openList(routes[kind])} arrange={row => switchKind('exam', row.id)} /> : <>
        {review && org && <Alert type="info" showIcon message={'仅保存草稿，核对后再发布 · ' +
          (kind === 'paper' ? '选题依据' : '发放组织') + '：' + org.name + '（#' + org.id + '）'}/>}
        {editing && <Space wrap>
          <Select aria-label="业务" value={kind} onChange={v => switchKind(v)}
            options={Object.entries(labels).map(([value,label]) => ({ label, value }))}/>
          <Select aria-label="组织" showSearch optionFilterProp="label" style={{ width: 'min(300px, 80vw)' }} value={oid}
            loading={!orgs.length && !error} placeholder="请核对并选择授权组织"
            onChange={v => { setFacts(undefined); setOid(v); setTitle(''); setDescription('') }}
            options={orgs.map(o => ({ value: o.id, label: o.name + ' · #' + o.id }))}/>
          <Select aria-label="分析周期" value={days} onChange={setDays}
            options={[7,30,90].map(value => ({ value, label: '近' + value + '天' }))}/>
        </Space>}
        {org && !facts && !error && <Spin/>}
        {facts && org && <div className="basis-work">
          <div className="basis-form">
            <strong>{review ? '本次提交内容' : '编辑方案'}</strong>
            {review ? <h3>{title.trim()}</h3> : <Input aria-label="名称" maxLength={120} value={title} onChange={e => setTitle(e.target.value)}/>}
            {task && editing && <Select aria-label="推荐依据" value={least ? 'least' : 'unfinished'}
              onChange={v => { setLeast(v === 'least'); setDescription('') }}
              options={[{ value: 'least', label: '阅读人数最少（含零阅读）' }, { value: 'unfinished', label: '开始后未读完人数最多' }]}/>}
            {!exam && editing && <Select mode="multiple" aria-label="选择内容" value={ids} optionFilterProp="label"
              onChange={setIds} placeholder="无匹配记录时请手动选取" maxTagCount={2}
              options={choices?.map(c => ({ value: c.id, label: c.name + (task ? ' · ' + c.readers + ' 人读过' : ' · ' + c.count + ' 人答错') }))}/>}
            {!exam && requested && requested !== ids.length && <Alert type="warning" message={'要求 ' + requested +
              (task ? ' 篇文章' : ' 道试题') + '，当前已选 ' + ids.length + '。请核对数量。'}/>}
            {task && <>
              <Checkbox checked={mandatory} disabled={review} onChange={e => setMandatory(e.target.checked)}>必修</Checkbox>
              <Input.TextArea value={description} readOnly={review} aria-label="任务说明" placeholder="任务说明" onChange={e => setDescription(e.target.value)}/>
            </>}
            {kind === 'paper' ? <p>共 {ids.length} 题，每题 5 分，满分 {ids.length * 5} 分，及格 {ids.length * 3} 分。时长{' '}
              <InputNumber aria-label="答题时长（分钟）" min={1} max={600} precision={0} disabled={review} value={minutes} onChange={setMinutes}/> 分钟</p> : <>
              {exam && <Select aria-label="考试用卷" showSearch optionFilterProp="label" disabled={review} value={paper}
                onChange={setPaper} placeholder="选择已发布试卷"
                options={papers.map(p => ({ value: p.id, label: p.title + ' · #' + p.id + ' · ' + p.duration_minutes + ' 分钟' }))}/>}
              <p>开始至截止时间（请核对日期）</p>
              {review ? <strong>{range[0].format(fmt)} 至 {range[1].format(fmt)}</strong>
                : <DatePicker.RangePicker value={range} allowClear={false} showTime={exam} format={fmt}
                  onChange={d => { if (d?.[0] && d[1]) setRange([d[0], d[1]]) }}/>}
            </>}
            {problem && <Alert type="warning" message={problem}/>}
          </div>
          <Evidence key={kind + '-' + oid + '-' + days + '-' + least} facts={facts} org={org.name} kind={kind} ids={ids} least={least}
            change={review ? undefined : setIds} paper={paper} range={range} minutes={source?.duration_minutes}/>
        </div>}
      </>}
    </div>
  </Modal>
}
