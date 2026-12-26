import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Alert, Button, Empty, Form, Input, InputNumber, Modal, Select } from 'antd'
import { adaptive, type Overview, type PaperDetails, type PaperTarget, type Preview } from '../../services/adaptive'
import { ItemList } from './Items'
import { difficultyLabel, irtValue, kinds, kindsList, pct, revisionLimit, selectPool, validateTarget } from './data'

function ConfirmDraft({ preview, close, saved }: {
  preview: Preview; close: () => void; saved: (paper: { id: number; title: string }) => void
}) {
  const [extra] = Form.useForm<PaperDetails>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const score = Form.useWatch('score', extra)
  const total = preview.items.length * (score ?? 1)

  async function confirm(fields: PaperDetails) {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      saved(await adaptive.confirm(preview.id, { ...fields, title: fields.title.trim() }))
    } catch (err: any) {
      setError(err.message || '未能保存草稿，请重新预览后再试。')
    } finally { setSaving(false) }
  }
  return <Modal open title="确认创建试卷草稿" okText="确认创建草稿" cancelText="返回核对"
    maskClosable={false} onCancel={() => !saving && close()} confirmLoading={saving}
    onOk={() => extra.submit()} styles={{ body: { maxHeight: '66vh', overflowY: 'auto' } }}>
    <div className="ad-stack ad-editor">
      <p>{preview.items.length} 道题，共 {total} 分，其中 {preview.plan.revised_count} 道题已更新。确认后保存到试卷列表，学员暂时看不到。发布试卷和安排考试需另行操作。</p>
      <Form layout="vertical" form={extra} onFinish={confirm} disabled={saving} initialValues={{
        duration_minutes: 30, score: 1, pass_score: Math.ceil(total * .6),
      }}>
        <Form.Item label="试卷名称" name="title" rules={[{ required: true, whitespace: true, message: '请输入试卷名称' }]}>
          <Input maxLength={200} />
        </Form.Item>
        <Form.Item label="答题时间（分钟）" name="duration_minutes" rules={[{ required: true, message: '请填写时长' }]}>
          <InputNumber min={1} max={600} precision={0} />
        </Form.Item>
        <Form.Item label="每题分值" name="score" rules={[{ required: true, message: '请填写分值' }]}>
          <InputNumber min={1} max={100} precision={0} />
        </Form.Item>
        <Form.Item label="及格分" name="pass_score" dependencies={['score']}
          rules={[{ type: 'number', required: true, min: 0, max: total, message: '及格分应在 0 和 ' + total + ' 分之间' }]}>
          <InputNumber min={0} max={total} precision={2} />
        </Form.Item>
      </Form>
      {error && <Alert showIcon message={error} type="error" />}
    </div>
  </Modal>
}

function suggestedCounts(counts: PaperTarget['counts']) {
  return {
    single_choice: Math.min(4, counts.single_choice),
    multi_choice: Math.min(2, counts.multi_choice),
    true_false: Math.min(4, counts.true_false),
  }
}

function defaults(data: Overview, topicId: string | null): PaperTarget {
  const topic_ids = topicId ? [topicId] : []
  return {
    topic_ids, target_difficulty: 0, seed: 42, min_revised: 0,
    counts: suggestedCounts(selectPool(data.items, topic_ids).counts),
  }
}

export default function Optimizer({ data, topicId }: { data: Overview; topicId: string | null }) {
  const [target, setTarget] = useState<PaperTarget>(() => defaults(data, topicId))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [confirming, setConfirming] = useState(false)
  const [paper, setPaper] = useState<{ id: number; title: string }>()
  const heading = useRef<HTMLHeadingElement>(null)
  const names = new Map(data.topics.map(t => [t.id, t.name]))
  const pool = selectPool(data.items, target.topic_ids)
  const total = kindsList.reduce((sum, k) => sum + target.counts[k], 0)
  const maxRevised = revisionLimit(target.counts, pool)
  const warning = !pool.total ? '这个范围暂时没有可选试题，请换一个知识点或清空选择。' : validateTarget(target, pool)
  const plan = preview?.plan
  const missing = plan ? target.topic_ids.filter(id => !plan.topic_ids.includes(id)) : []
  const byDefault = preview?.items.filter(q => !q.calibrated).length ?? 0
  const difficulty = target.target_difficulty
  const levels = [-1, 0, 1].map(value => ({ value, label: difficultyLabel(value) }))
  if (!levels.some(l => l.value === difficulty)) {
    levels.push({ value: difficulty, label: difficultyLabel(difficulty) + '（自定 ' + irtValue(difficulty) + '）' })
  }

  useEffect(() => {
    if (preview) {
      heading.current?.focus({ preventScroll: true })
      heading.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [preview])

  function change(updates: Partial<PaperTarget>) {
    setTarget({ ...target, ...updates })
    setPreview(undefined)
    setError('')
  }
  async function generate() {
    if (busy || warning) return
    setBusy(true)
    setError('')
    setPreview(undefined)
    try {
      setPreview(await adaptive.preview(target))
    } catch (err: any) {
      setError(err.message || '组卷失败，请核对题量后再试。')
    } finally { setBusy(false) }
  }

  if (paper) return <section className="ad-stack">
    <Alert showIcon type="success" message={'已创建草稿 #' + paper.id + '　' + paper.title}
      description="请在试卷列表核对内容并按需发布。" />
    <div className="ad-tools">
      <Link to="/exam-papers">前往试卷列表</Link>
      <Button onClick={() => setPaper(undefined)}>继续组卷</Button>
    </div>
  </section>
  if (!data.items.some(q => !q.held)) return <Empty description="还没有可用于组卷的题目，请先添加题目或完成题目更新审核。">
    <Link to="/question-bank">前往题库管理</Link>
  </Empty>

  return <>
    <div className="ad-field">
      <h2>选哪些题？</h2>
      <p className="ad-note">每种题型填入需要的题数，不考的题型填 0。核对预览后再填写卷名、时间和分值。</p>
    </div>
    <div className="ad-field">
      <label htmlFor="ad-scope">知识点 · 范围内有 {pool.total} 道题</label>
      <Select id="ad-scope" mode="multiple" allowClear optionFilterProp="label" placeholder="不限知识点"
        disabled={busy} maxCount={500} value={target.topic_ids} onChange={topic_ids => change({ topic_ids })}
        options={data.topics.map(t => ({ value: t.id, label: t.name }))} />
      <span className="ad-note">可多选，题目关联其中任意一个知识点即可入选。待审核的题目不参与组卷。</span>
    </div>
    <div className="ad-fields">
      {kindsList.map(kind => <div className="ad-field" key={kind}>
        <label htmlFor={'ad-count-' + kind}>{kinds[kind]}（道）</label>
        <InputNumber id={'ad-count-' + kind} min={0} max={100} precision={0} disabled={busy}
          value={target.counts[kind]} onChange={v => change({ counts: { ...target.counts, [kind]: v ?? 0 } })} />
        <span className="ad-note">共有 {pool.counts[kind]} 道，其中 {pool.revised[kind]} 道已更新</span>
      </div>)}
      <div className="ad-field">
        <label htmlFor="ad-level">希望试卷有多难？</label>
        <Select id="ad-level" value={difficulty} options={levels} disabled={busy}
          onChange={value => change({ target_difficulty: value })} />
        <span className="ad-note">按全校作答情况估计难度，尽量接近所选难度。</span>
      </div>
      <div className="ad-field">
        <label htmlFor="ad-minimum">至少选几道更新后的题？</label>
        <InputNumber id="ad-minimum" min={0} max={100} precision={0} disabled={busy}
          value={target.min_revised} onChange={v => change({ min_revised: v ?? 0 })} />
        <span className="ad-note">填 0 表示不限制。按上面的题数，最多可选 {maxRevised} 道经审核生效的修订题。</span>
      </div>
    </div>
    <details className="ad-explain">
      <summary>高级设置和选题方法</summary>
      <div className="ad-fields">
        <div className="ad-field">
          <label htmlFor="ad-difficulty">目标平均难度（IRT）</label>
          <InputNumber id="ad-difficulty" min={-2} max={2} step={0.1} precision={2} value={difficulty}
            disabled={busy} onChange={v => change({ target_difficulty: v ?? 0 })} />
          <span>可填 −2 至 2，数值越大越难。较易、适中、较难的默认值分别为 −1、0、1。</span>
        </div>
        <div className="ad-field">
          <label htmlFor="ad-seed">随机种子</label>
          <InputNumber min={0} max={2147483647} precision={0} id="ad-seed" disabled={busy}
            value={target.seed} onChange={v => change({ seed: v ?? 0 })} />
          <span>修改这个整数可以尝试其他组合。候选题少时，结果可能相同。</span>
        </div>
      </div>
      <p>遗传算法先满足各题型数量和修订题数量要求，再比较多组试题，尽量接近目标难度、多覆盖知识点、少用其他试卷已用过的题。</p>
    </details>
    {warning && <Alert message={warning} showIcon type="warning" action={
      pool.total > 0 && (!total || total > 100 || kindsList.some(k => target.counts[k] > pool.counts[k]))
        ? <Button onClick={() => change({ counts: suggestedCounts(pool.counts) })}>按现有题目重填题数</Button>
        : undefined
    } />}
    {error && <Alert message={error} showIcon type="error" />}
    <div className="ad-split">
      <strong>共 {total} 道题 · 每份试卷 1 至 100 道</strong>
      <Button type={preview ? 'default' : 'primary'} disabled={!!warning} loading={busy}
        onClick={generate}>{preview ? '重新预览' : '生成组卷预览'}</Button>
    </div>
    {preview && plan && <>
      <div className="ad-split ad-bar">
        <h2 ref={heading} tabIndex={-1}>试卷预览 · {preview.items.length} 道题</h2>
        <Button type="primary" onClick={() => setConfirming(true)}>创建草稿</Button>
      </div>
      <dl className="ad-measures">
        <div><dt>预计整卷难度</dt><dd>{difficultyLabel(plan.mean_difficulty)}</dd></div>
        <div><dt>已更新的题目</dt><dd>{plan.revised_count} 道</dd></div>
        <div><dt>其他试卷已用过的题</dt><dd>{plan.repeated_count} 道</dd></div>
      </dl>
      <div className="ad-field">
        <p><b>{target.topic_ids.length ? '所选知识点中，已考到' : '考到的知识点'}　</b>
          {plan.topic_ids.map(id => names.get(id) ?? '知识点已变更').join('、') || '试题还没有关联知识点'}</p>
        {!!missing.length && <Alert type="warning" showIcon
          message={'还没考到 ' + missing.map(id => names.get(id) ?? '已变更的知识点').join('、') + '。可调整题型或增加题数后重新预览。'} />}
        {!!byDefault && <p className="ad-note">{byDefault} 道题的作答记录还不足以判断难度，暂按题库设置估计。</p>}
        <details className="ad-explain">
          <summary>查看组卷计算结果</summary>
          <dl className="ad-grid-data">
            <div><dt>平均难度 / 目标（IRT）</dt><dd>{irtValue(plan.mean_difficulty)} / {irtValue(difficulty)}</dd></div>
            <div><dt>{target.topic_ids.length ? '所选知识点覆盖率' : '相对当前题量上限的覆盖率'}</dt><dd>{pct(plan.coverage)}</dd></div>
            <div><dt>参考水平下的预计答对率</dt><dd>{pct(plan.expected_accuracy)}</dd></div>
            <div><dt>适应度 · 初始至第 {plan.generations} 轮</dt><dd>{pct(plan.initial_fitness)} → {pct(plan.fitness)}</dd></div>
          </dl>
          <p>预计答对率按 IRT 能力值 0 计算，仅供比较难度。适应度说明试题组合与组卷要求的匹配程度。这两项都不能代表学员的实际成绩。</p>
          {!target.topic_ids.length && <p>未指定知识点时，覆盖率按当前题型和数量能覆盖的知识点理论上限计算。</p>}
        </details>
      </div>
      <ItemList items={preview.items} topics={data.topics} link={false} />
      {confirming && <ConfirmDraft preview={preview} close={() => setConfirming(false)}
        saved={created => { setConfirming(false); setPreview(undefined); setPaper(created) }} />}
    </>}
  </>
}
