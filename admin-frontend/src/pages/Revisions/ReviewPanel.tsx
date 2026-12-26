import { useState } from 'react'
import { Link } from 'react-router-dom'
import { beijingTime } from '../Statistics/chartData'
import { Alert, App, Button, Empty, Input, Modal, Radio, Select } from 'antd'
import { EditOutlined, SendOutlined } from '@ant-design/icons'
import StatusPill, { type PillTone } from '../../components/StatusPill'
import { revisions, type Audience, type Decision, type Revision, type Review } from '../../services/revisions'
import Impact from './Impact'
import { QuestionComparison, types } from './Comparison'
import QuizEditor, { QuizPreview } from './QuizEditor'
import { quizProblem } from './diff'

const status: Record<Review['status'], [string, PillTone]> = {
  pending: ['待审核', 'gold'], conflict: ['版本冲突', 'red'], rejected: ['已驳回', 'red'],
  paused: ['已暂缓', 'gray'], approved: ['已批准，待生效', 'blue'], active: ['已生效', 'green'],
  dismissed: ['已解除关联', 'gray'],
}
const labels = {
  approve: '批准题目修改', pause: '暂缓', reject: '驳回', dismiss: '原题不受影响', resume: '恢复待审', publish: '发布补学',
}
const descriptions: Record<Decision, string> = {
  approve: '请对照条文，核对修改前后的题干、选项、正确答案和解析。批准后，新题在生效日启用，若已到生效日则立即启用。原题将归档，历史试卷和答卷仍保留原题。补学需另行发布。',
  pause: '暂缓后可恢复审核。若条文已确认，自生效日起，该题暂停用于新练习和组卷。',
  reject: '驳回后不会启用本次修改。若条文已确认，自生效日起，原题仍会暂停用于新练习和组卷。',
  dismiss: '请确认新条文不影响原题和答案。确认后将解除关联，本次条文变化不再限制原题使用。',
  resume: '恢复后可继续编辑和审核。若条文已确认，自生效日起，待审题目暂停用于新练习和组卷。',
}

type Command = Decision | 'publish'
function ReviewCard({ data, item, saved, loading }: {
  data: Revision; item: Review; saved: (updated: Revision) => void; loading: boolean
}) {
  const { message } = App.useApp()
  const [editing, setEditing] = useState(false)
  const [command, setCommand] = useState<Command>()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [audience, setAudience] = useState<Audience>('affected')
  const [error, setError] = useState('')
  const pending = item.status === 'pending'
  const active = item.status === 'active'
  const approved = item.status === 'approved'
  const conflict = item.status === 'conflict'
  const unchanged = ['stem', 'answer', 'analysis', 'options'].every(field => {
    const key = field as keyof Review['proposal']
    return JSON.stringify(item.before[key]) === JSON.stringify(item.proposal[key])
  })
  const quizError = quizProblem(item.delayed ? [...item.group, item.delayed] : item.group)
  const comparison = <QuestionComparison change={data.changes[item.change_index]}
    type={item.question_type} before={item.before} after={item.proposal} />

  function ask(which: Command) {
    setError('')
    setNote('')
    setAudience('affected')
    setCommand(which)
  }
  async function perform(action: () => Promise<Revision>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const next = await action()
      saved(next)
      setEditing(false)
      setCommand(undefined)
      message.success(command ? '操作已完成' : '草稿已保存')
    } catch (err: any) {
      const reason = err.message || '操作失败，请刷新后重新核对。'
      if (editing) message.error(reason)
      else setError(reason)
    } finally {
      setBusy(false)
    }
  }
  function confirm() {
    if (!command) return
    perform(() => command === 'publish'
      ? revisions.publish(data.id, item, audience)
      : revisions.decide(data.id, item, command, note.trim()))
  }
  const blocked = loading || busy
  return <article className="rev-stack">
    <div className="rev-spread">
      <div className="rev-tools">
        <h2>{types[item.question_type]} #{item.question_id}</h2>
        <StatusPill tone={status[item.status][1]}>{status[item.status][0]}</StatusPill>
        {item.active_question_id && <b>新版题目 #{item.active_question_id}</b>}
        <Link to={'/adaptive?question=' + (item.active_question_id || item.question_id)}>查看知识点关联</Link>
      </div>
    </div>
    <Impact item={item} date={data.effective_date} />
    {item.reason && <Alert showIcon type="info" message="系统建议，请对照条文核实" description={item.reason} />}
    {conflict && <Alert showIcon type="error" message="原题或关联原文已更改，本次修改未生效。请解除关联后，用最新内容重新对比。" />}
    {comparison}
    {unchanged && pending && <p className="rev-muted">草稿与原题相同。需要修改时请先编辑草稿，确认无影响时请选择“原题不受影响”。</p>}
    {item.note && <p>审核意见　{item.note}</p>}
    {approved && <p>预计 {data.effective_date} 生效，届时刷新可查看状态。重新保存草稿将撤回批准，需再次审核。</p>}
    <div className="rev-tools">
      {pending && <Button type="primary" disabled={blocked || !data.confirmed || unchanged} onClick={() => ask('approve')}>批准题目修改</Button>}
      {(pending || approved) && <>
        <Button disabled={blocked} icon={<EditOutlined />} onClick={() => setEditing(true)}>编辑草稿</Button>
        <Button disabled={blocked} onClick={() => ask('pause')}>暂缓</Button>
        <Button disabled={blocked} danger onClick={() => ask('reject')}>驳回</Button>
      </>}
      {['paused', 'rejected', 'dismissed'].includes(item.status) && <Button disabled={blocked} onClick={() => ask('resume')}>恢复待审</Button>}
      {!active && item.status !== 'dismissed' && <Button disabled={blocked} onClick={() => ask('dismiss')}>
        {conflict ? '解除关联' : '原题不受影响'}
      </Button>}
      {!data.confirmed && pending && <span className="rev-muted">批准前，请先在页首确认条文和生效日期。</span>}
    </div>
    <div className="rev-spread">
      <h2>补学题组</h2>
      {item.published ? <StatusPill tone="green">已发布 · 已完成 {item.stats.completed}/{item.stats.assigned} 人</StatusPill> :
        active ? <div className="rev-tools">
          <Button disabled={blocked} onClick={() => setEditing(true)}>编辑补学题组</Button>
          <Button disabled={blocked || !!quizError} type="primary" icon={<SendOutlined />} onClick={() => ask('publish')}>发布补学</Button>
        </div> : <span className="rev-muted">题目生效后，可选择学员并另行发布补学</span>}
    </div>
    {active && quizError && <Alert type="warning" message={quizError} />}
    <QuizPreview group={item.group} delayed={item.delayed} />
    {!!item.history?.length && <details className="rev-source">
      <summary>操作记录（{item.history.length}）· 北京时间</summary>
      {item.history.map((h, i) => <div key={i} className="rev-list-row">
        <span>{h.action} · {h.actor}</span>
        <span>{h.note}</span>
        <span className="rev-muted">{beijingTime(h.at)}</span>
      </div>)}
    </details>}
    {editing && <QuizEditor item={item} close={() => setEditing(false)} busy={busy}
      save={draft => perform(() => revisions.save(data.id, item, draft))} />}
    <Modal open={!!command} title={command && `${conflict ? '解除关联' : labels[command]} · 原题 #${item.question_id}`}
      width={command === 'approve' || command === 'publish' ? 960 : 560}
      onCancel={() => !busy && setCommand(undefined)} maskClosable={false}
      okText={command && `确认${conflict ? '解除关联' : labels[command]}`} cancelText="返回核对" onOk={confirm}
      confirmLoading={busy} okButtonProps={{ danger: command === 'reject' }}
      styles={{ body: { maxHeight: '67vh', overflow: 'auto' } }}>
      <div className="rev-stack">
        {command === 'publish' ? <>
          <Alert showIcon type="warning" message="请先确认学员端支持「修订补学」"
            description="已移除该入口的小程序版本无法完成题组，请勿向使用这些版本的学员下发。每组只能发布一次，发布后不能修改。请核对学员范围和四道判断题，前三题完成 7 天后再答复测题。" />
          <Radio.Group className="rev-stack" aria-label="发布对象" value={audience} onChange={e => setAudience(e.target.value)}>
            <Radio value="affected">仅限答过旧题{data.content_id ? '或学过关联原文的学员（须有原文阅读权限）' : '的学员'}</Radio>
            <Radio value="all">{data.content_id ? '全部有权查看关联原文的学员' : '所有账号已启用的学员（未关联原文，不限组织）'}</Radio>
          </Radio.Group>
          <QuizPreview group={item.group} delayed={item.delayed} />
        </> : command && <>
          <p>{conflict ? '解除后，本次条文变化不再限制原题使用。请用最新题目或条文重新对比。' : descriptions[command]}</p>
          {command === 'approve' && <>
            <Impact item={item} date={data.effective_date} />
            {comparison}
          </>}
          <label>审核意见<Input.TextArea rows={2} value={note} maxLength={2000} onChange={e => setNote(e.target.value)} /></label>
        </>}
        {error && <Alert showIcon type="error" message={error} />}
      </div>
    </Modal>
  </article>
}

export function ReviewPanel({ data, selected, select, saved, loading }: {
  data: Revision; selected?: number; select: (id: number) => void; saved: (next: Revision) => void; loading: boolean
}) {
  const [filter, setFilter] = useState('all')
  const matches = data.reviews.filter(r => filter === 'all' || r.status === filter)
  const item = matches.find(r => r.id === selected) ?? matches[0]
  const i = matches.indexOf(item)
  return <>
    <div className="rev-picker">
      <Select aria-label="按审核状态筛选" value={filter} onChange={setFilter} options={[
        { value: 'all', label: '全部状态' },
        ...Object.entries(status).map(([value, [label]]) => ({ value, label })),
      ]} />
      <Select aria-label="选择关联题目" value={item?.id} onChange={select} showSearch optionFilterProp="label"
        placeholder="暂无符合条件的题目"
        options={matches.map(r => ({
          value: r.id, label: `#${r.question_id} · ${status[r.status][0]} · ${r.before.stem}`,
        }))} />
      <div className="rev-tools">
        <Button disabled={i <= 0} onClick={() => select(matches[i - 1].id)}>上一题</Button>
        <span>{i + 1} / {matches.length}</span>
        <Button disabled={i + 1 >= matches.length} onClick={() => select(matches[i + 1].id)}>下一题</Button>
      </div>
    </div>
    {item ? <ReviewCard item={item} key={item.id} data={data} saved={saved} loading={loading} /> :
      <Empty description="当前状态没有题目" />}
  </>
}

function ratio(value: number, base: number) {
  return base ? `${value}/${base} 人 · ${Math.round(value / base * 100)}%` : '暂无数据'
}

export function Results({ data, openReview }: { data: Revision; openReview: (review: Review) => void }) {
  const published = data.reviews.filter(r => r.published)
  if (!published.length) return <Empty description="还没有发布补学。题目生效后，请在“审核题目”中核对补学题组，选择学员并发布。">
    <Button onClick={() => openReview(data.reviews.find(r => r.status === 'active') || data.reviews[0])}>前往审核题目</Button>
  </Empty>
  return <>
    <p className="rev-muted">每组单独统计。首次测试的答对比例按完成三题的人数计算。学员完成后 7 天可复测，复测答对比例只统计参加复测的人。</p>
    {published.map(r => {
      const s = r.stats
      return <article key={r.id} className="rev-entry">
        <div className="rev-spread">
          <h3>#{r.active_question_id || r.question_id} · {r.proposal.stem}</h3>
          <div className="rev-tools">
            <Link to={'/adaptive?question=' + (r.active_question_id || r.question_id)}>查看知识点关联</Link>
            <Button onClick={() => openReview(r)}>查看题组</Button>
          </div>
        </div>
        <dl className="rev-metrics">
          {[
            ['完成首次测试 / 收到补学', ratio(s.completed, s.assigned)],
            ['基本题和改写题都答对', ratio(s.paraphrase, s.completed)],
            ['基本题和条件变化题都答对', ratio(s.condition, s.completed)],
            ['首次测试三题全对', ratio(s.passed, s.completed)],
            ['已参加复测', s.retested + ' 人'],
            ['复测答对', ratio(s.retained, s.retested)],
          ].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
        </dl>
      </article>
    })}
  </>
}
