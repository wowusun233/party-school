import { useState } from 'react'
import { Alert, Button, Input, Modal, Radio, Select } from 'antd'
import type { Draft, Proposal, Quiz, Review } from '../../services/revisions'
import { choiceKeys, quizProblem } from './diff'
import { QuestionComparison } from './Comparison'

const roles = ['基本题', '改写题 · 换种说法', '条件变化题 · 改变关键条件', '7 天后复测']
const blankQuiz = (): Quiz => ({ stem: '', answer: '正确', analysis: '' })

export function QuizPreview({ group, delayed }: Pick<Proposal, 'group' | 'delayed'>) {
  if (!group.length && !delayed) return <p className="rev-muted">尚未编写补学题组。可在题目生效后单独补充。</p>
  return <div className="rev-inputs">
    {[...group, delayed].map((q, i) => q &&
      <section key={i} className="rev-quiz">
        <div className="rev-spread"><b>{roles[i]}</b><strong>答案 · {q.answer}</strong></div>
        <p>{q.stem}</p>
        <div className="rev-muted">解析　{q.analysis || '—'}</div>
      </section>)}
  </div>
}

function DraftFields({ value, type, update }: { value: Draft; type: string; update: (next: Draft) => void }) {
  const multi = type === 'multi_choice'
  const judging = type === 'true_false'
  const choices = value.options.map(o => ({ value: o.key, label: o.key === o.text ? o.key : o.key + ' · ' + o.text }))
  if (judging) {
    for (const key of ['正确', '错误']) {
      if (!choices.some(item => item.value === key)) choices.push({ value: key, label: key })
    }
  }
  return <>
    <label>题干<Input.TextArea rows={2} value={value.stem} onChange={e => update({ ...value, stem: e.target.value })} /></label>
    {!judging && <div className="rev-inputs">
      {value.options.map((o, i) => <label key={o.key}>选项 {o.key}
        <Input value={o.text} onChange={e => update({
          ...value, options: value.options.map((p, j) => i === j ? { ...p, text: e.target.value } : p),
        })} />
      </label>)}
    </div>}
    <div>
      <label htmlFor="rev-answer">正确答案</label>
      <Select id="rev-answer" style={{ width: '100%' }} options={choices}
        mode={multi ? 'multiple' : undefined} value={multi ? choiceKeys(value.answer, type) : value.answer}
        onChange={v => update({ ...value, answer: Array.isArray(v) ? v.join(',') : v })} />
    </div>
    <label>题目解析<Input.TextArea rows={2} value={value.analysis}
      onChange={e => update({ ...value, analysis: e.target.value })} /></label>
  </>
}

export default function QuizEditor({ item, close, save, busy }: {
  item: Review; close: () => void; save: (draft: Proposal) => void; busy: boolean
}) {
  const [proposal, setDraft] = useState(item.proposal)
  const [quizzes, setQuizzes] = useState<Quiz[]>(() => item.delayed ? [...item.group, item.delayed] : item.group)
  const [error, setError] = useState('')
  const active = item.status === 'active'

  function submit() {
    if (!proposal.stem.trim() || !proposal.answer.trim() || proposal.options.some(o => !o.text.trim())) {
      setError('请补充题干、选项和正确答案。')
      return
    }
    const problem = quizzes.length && quizProblem(quizzes)
    if (problem) { setError(problem); return }
    setError('')
    save({ proposal, group: quizzes.slice(0, 3), delayed: quizzes[3] || null })
  }
  function update(index: number, change: Partial<Quiz>) {
    setQuizzes(prev => prev.map((q, i) => i === index ? { ...q, ...change } : q))
  }
  return <Modal open title={active ? '编辑补学题组' : '编辑题目草稿'} width={960} maskClosable={false}
    onCancel={() => !busy && close()} confirmLoading={busy} onOk={submit} okText="保存草稿" cancelText="取消"
    styles={{ body: { maxHeight: '68vh', overflow: 'auto' } }}>
    <div className="rev-stack">
      {!active && <>
        <DraftFields value={proposal} type={item.question_type} update={setDraft} />
        <details className="rev-source">
          <summary>对比原题和草稿</summary>
          <QuestionComparison type={item.question_type} before={item.before} after={proposal} />
        </details>
      </>}
      <div className="rev-spread">
        <h3>补学题组</h3>
        {quizzes.length ? <Button onClick={() => setQuizzes([])}>清空题组</Button> :
          <Button onClick={() => setQuizzes(roles.map(blankQuiz))}>编写补学题组</Button>}
      </div>
      <p className="rev-muted">先写一道基本题，再换种说法，保持答案不变。第三题改一个关键条件，让答案相反。另写一道新情境题，供学员 7 天后复测。保存草稿不会发布补学。</p>
      <div className="rev-inputs">
        {quizzes.map((q, i) => <section className="rev-quiz rev-stack" key={i}>
          <div className="rev-spread">
            <h3>{roles[i]}</h3>
            <Radio.Group aria-label={roles[i] + '答案'} options={['正确', '错误']} value={q.answer}
              onChange={e => update(i, { answer: e.target.value })} />
          </div>
          <label>判断题题干<Input.TextArea rows={3} value={q.stem} onChange={e => update(i, { stem: e.target.value })} /></label>
          <label>解析<Input.TextArea rows={2} value={q.analysis} onChange={e => update(i, { analysis: e.target.value })} /></label>
        </section>)}
      </div>
    </div>
    {error && <Alert type="error" showIcon message={error} />}
  </Modal>
}
