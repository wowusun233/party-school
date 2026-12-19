import dayjs from 'dayjs'
import { Alert, Button, Input, Popconfirm, Select, Space, Spin, message } from 'antd'
import { useEffect, useRef, useState } from 'react'
import { taskAPI } from '../../services/task'
import { paperAPI } from '../../services/paper'
import { testAPI } from '../../services/test'
import { useAuthStore } from '../../stores/authStore'
import request from '../../services/request'
import Evidence, { type EvidenceFacts } from './Evidence'
import { inScope, labels, planText, sameWork, scheduleError, type Kind, type Org, type RecordInfo, type Range } from './planRules'

const api = { task: taskAPI, exam: testAPI, paper: paperAPI }
const path = '/ai/assistant/options'

export type Draft = {
  id: number; title: string; orgId: number; ids: number[]; days: number; least: boolean; paper?: number
}

type Props = {
  kind: Kind
  query: string
  draft?: Draft
  arrange: (r: RecordInfo) => void
  close: () => void
  openList: () => void
  setBusy: (value: boolean) => void
}

// 服务端组卷会按题型重排，所以对照题目集合，不能依赖创建时的数组顺序。
function matchesDraft(kind: Kind, row: RecordInfo, draft: Draft) {
  if (row.id !== draft.id || row.title !== draft.title) return false
  if (kind === 'exam') return row.paper_id === draft.paper && row.assignments?.length === 1 &&
    row.assignments[0].assignee_id === draft.orgId && row.max_attempts === 1
  if (kind === 'task' && row.org_id !== draft.orgId) return false
  const ids = kind === 'task' ? row.content_items?.map(c => c.content_id) : row.questions?.map(q => q.question_id)
  const selected = new Set(ids)
  return selected.size === draft.ids.length && draft.ids.every(id => selected.has(id))
}

export default function SavedWork({ kind, query, draft, arrange, close, openList, setBusy }: Props) {
  const user = useAuthStore(s => s.user)
  const active = !draft && /结束|关闭|归档/.test(planText(query))
  const status = active ? (kind === 'task' ? 'active' : 'published') : 'draft'
  const action = active ? { task: '关闭', paper: '归档', exam: '结束' }[kind] : '发布'
  const service = api[kind]
  const [rows, setRows] = useState<RecordInfo[]>([])
  const [orgs, setOrgs] = useState<Org[]>([])
  const [selected, setSelected] = useState(draft?.id)
  const [item, setItem] = useState<RecordInfo>()
  const [paper, setPaper] = useState<RecordInfo>()
  const [title, setTitle] = useState('')
  const [ready, setReady] = useState(false)
  const [working, setWorking] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [scope, setScope] = useState<number>()
  const [facts, setFacts] = useState<EvidenceFacts>()
  const [notice, setNotice] = useState('')
  const lock = useRef(false)
  const days = draft?.days ?? 7
  const owner = (r: RecordInfo) => !!user && (user.role !== 'branch_secretary' || (r.created_by ?? r.assigned_by) === user.id)
  const allowed = (r: RecordInfo) => r.id === selected && owner(r) && r.status === status && inScope(kind, r, orgs)
    && (!draft || matchesDraft(kind, r, draft))

  useEffect(() => {
    let live = true
    setReady(false)
    setError('')
    Promise.all([
      draft ? Promise.resolve([]) : service.getList({ page: 1, page_size: 100, status }),
      request.get<unknown, Org[]>(path),
    ]).then(([res, groups]) => {
      if (!live) return
      setRows((res.items || res).filter((r: RecordInfo) => r.status === status && owner(r)))
      setOrgs(groups)
      setReady(true)
    }).catch(() => { if (live) setError('无法读取已有记录或授权组织。') })
    return () => { live = false }
  }, [service, status, draft, retry, user])

  useEffect(() => {
    setItem(undefined)
    setPaper(undefined)
    if (!ready || !selected) return
    let live = true
    setError('')
    async function load() {
      const row: RecordInfo = await service.getById(selected!)
      if (!live) return
      if (!allowed(row)) {
        setError('该记录的范围、状态或内容与当前要求不符，请到管理页核对。')
        return
      }
      if (kind === 'exam' && !active && row.paper_id) {
        const detail = await paperAPI.getById(row.paper_id)
        if (!live) return
        setPaper(detail)
      }
      setScope(draft?.orgId ?? (kind === 'task' ? row.org_id
        : kind === 'exam' && row.assignments?.length === 1 ? row.assignments[0].assignee_id : undefined))
      setItem(row)
      setTitle(row.title)
    }
    load().catch(() => { if (live) setError('无法读取记录详情，请重新加载后核对。') })
    return () => { live = false }
  }, [selected, ready, orgs, draft, kind, active, service])

  useEffect(() => {
    setFacts(undefined)
    setNotice('')
    if (!scope || !item || active || done) return
    let live = true
    request.get<unknown, EvidenceFacts>(path, { params: { org_id: scope, days } })
      .then(res => { if (live) setFacts(res) })
      .catch(() => { if (live) setNotice('当前学习数据无法加载，请核对上方记录明细。') })
    return () => { live = false }
  }, [scope, item, active, days, done])

  const range: Range = [dayjs(item?.start_date || item?.start_time || null), dayjs(item?.end_date || item?.end_time || null)]
  const rename = !!item && !active && title.trim() !== item.title
  const problem = !item || active || done || rename ? undefined
    : kind === 'exam' && item.paper_id && (paper?.status !== 'published' || !paper.questions?.length)
      ? '试卷尚未发布或没有试题，请在管理页核对。'
      : scheduleError(kind, range, paper?.duration_minutes)
  const target = orgs.filter(o => o.id === item?.org_id || item?.assignments?.some(a => a.assignee_id === o.id))
    .map(o => o.name + '（#' + o.id + '）').join('、')

  async function confirm() {
    if (!item || lock.current || done || !title.trim() || problem) return
    lock.current = true
    setBusy(true)
    setWorking(true)
    setError('')
    try {
      const [current, currentPaper] = await Promise.all([
        service.getById(item.id),
        paper ? paperAPI.getById(paper.id) : Promise.resolve(undefined),
      ])
      if (!allowed(current) || !sameWork(kind, item, current) || !sameWork('paper', paper, currentPaper)) {
        setItem(undefined)
        setError('记录或试卷已变化，本次未提交。请重新加载后核对。')
        return
      }
      if (rename) {
        await service.update(item.id, { title: title.trim() })
        setRetry(n => n + 1)
        message.success('草稿名称已保存')
        return
      }
      const timeError = !active && scheduleError(kind, range, paper?.duration_minutes)
      if (timeError) { setError(timeError); return }
      if (kind === 'task') await taskAPI.updateStatus(item.id, active ? 'closed' : 'active')
      else if (kind === 'paper') await paperAPI.updateStatus(item.id, active ? 'archived' : 'published')
      else await testAPI.updateStatus(item.id, active ? 'ended' : 'published')
      setDone(true)
    } catch (e) {
      setItem(undefined)
      setError((e instanceof Error ? e.message : '操作未完成') + '。请重新加载，核实状态后再操作。')
    } finally {
      setWorking(false)
      setBusy(false)
      lock.current = false
    }
  }

  return <>
    {draft ? <Alert type="success" showIcon message={done ? labels[kind] + '已发布' :
      '草稿 #' + draft.id + ' 已保存，尚未发布。可直接完成，或核对下方记录后发布。'}/> : <>
      <p>请选择最近 100 条记录中的{active ? '已发布项目' : '草稿'}。书记仅可操作本人创建的项目。</p>
      <Select showSearch optionFilterProp="label" disabled={working || done} loading={!ready && !error}
        aria-label={'选择' + labels[kind]} placeholder={'选择' + labels[kind]} value={selected}
        onChange={id => { setSelected(id); setItem(undefined); setError('') }}
        options={rows.map(r => ({ value: r.id, label: r.title + ' · #' + r.id }))}/>
      {ready && !rows.length && <Alert message="暂无符合条件的记录"/>}
    </>}
    {error && <Alert type="error" message={error} action={<Button size="small" onClick={() => setRetry(n => n + 1)}>重新加载</Button>}/>}
    {!error && (!ready || (selected && !item)) && <Spin/>}
    {item && <>
      {draft || done || active ? <strong>{item.title}</strong>
        : <Input aria-label="草稿名称" value={title} maxLength={200} disabled={working} onChange={e => setTitle(e.target.value)}/>}
      {kind === 'paper' ? <p>共 {item.questions?.length} 题，满分 {item.total_score} 分，及格 {item.pass_score} 分，答题时长 {item.duration_minutes} 分钟。</p> : <>
        <p><strong>发放组织</strong>　{target}</p>
        <p>{kind === 'task' ? (item.is_mandatory ? '必修' : '选修') + ' · ' + (item.description || '无任务说明')
          : (item.paper_title || item.paper_group_title || '平行试卷 ' + (item.paper_ids || []).join('、')) +
            ' · ' + (item.test_type === 'practice' ? '练习' : '正式考试') + ' · ' + (item.max_attempts ? '每人限考 ' + item.max_attempts + ' 次' : '不限次数')}</p>
        <p>{(item.start_date || item.start_time || '未设置').replace('T', ' ')} 至 {(item.end_date || item.end_time || '未设置').replace('T', ' ')}</p>
      </>}
      {kind !== 'exam' && <ol style={{ paddingInlineStart: '2em', maxHeight: 220, overflow: 'auto', overflowWrap: 'anywhere' }}>
        {item.questions?.map(q => <li key={q.question_id}>{q.stem} · {q.score} 分</li>)}
        {item.content_items?.map(c => <li key={c.content_id}>{c.title}</li>)}
      </ol>}
      {!active && !done && <>
        {!draft && <p>下方数据按最近 {days} 天重新统计。发布内容以上方草稿为准。</p>}
        {!draft && kind !== 'task' && <Select aria-label="复核组织" placeholder="选择组织查看近期数据图表" value={scope}
          onChange={value => { setFacts(undefined); setScope(value) }}
          options={orgs.filter(o => kind === 'paper' || item.assignments?.some(a => a.assignee_id === o.id))
            .map(o => ({ value: o.id, label: o.name + ' · #' + o.id }))}/>}
        {notice && <Alert type="warning" message={notice}/>}
        {scope && !facts && !notice && <p>正在读取学习记录…</p>}
        {facts && scope && <Evidence key={item.id + '-' + scope} facts={facts} org={orgs.find(o => o.id === scope)?.name || ''}
          kind={kind} least={draft?.least ?? true} scores={Object.fromEntries((item.questions || []).map(q => [q.question_id, q.score]))}
          maxAttempts={item.max_attempts} ids={kind === 'task' ? item.content_items?.map(c => c.content_id) || [] : item.questions?.map(q => q.question_id) || []}
          paper={item.paper_id} range={range} minutes={paper?.duration_minutes}/>}
      </>}
      {problem && <Alert type="warning" message={problem}/>}
      {done && !draft && <Alert type="success" message={'已' + action + labels[kind]}/>}
    </>}
    <Space wrap>
      <Button disabled={working} onClick={close}>{done || draft ? '完成' : '取消'}</Button>
      <Button disabled={working} onClick={openList}>进入{labels[kind]}管理</Button>
      {done && item && kind === 'paper' && !active && <Button type="primary" onClick={() => arrange(item)}>用这份卷安排考试</Button>}
      {item && !done && (rename ?
        <Button type="primary" loading={working} disabled={!title.trim()} onClick={confirm}>确认修改草稿名称</Button> :
        <Popconfirm title={action + '「' + item.title + '」？'} description={target ? '发放组织：' + target : '试卷 #' + item.id}
          okText={action} cancelText="返回核对" onConfirm={confirm} okButtonProps={{ danger: active }}>
          <Button type="primary" danger={active} loading={working} disabled={!title.trim() || !!problem}>确认{action}{labels[kind]}</Button>
        </Popconfirm>)}
    </Space>
  </>
}
