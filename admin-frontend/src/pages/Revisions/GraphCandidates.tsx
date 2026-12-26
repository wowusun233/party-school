import { useEffect, useState } from 'react'
import { Alert, Button, Empty, Modal, Pagination, Radio, Select, Spin } from 'antd'
import { adaptive, type Suggestion } from '../../services/adaptive'
import { revisions, type Revision } from '../../services/revisions'
import { ClauseComparison } from './Comparison'

/** 由管理员指定条文与题目。知识图谱中的邻接关系只能作为线索。 */
export default function GraphCandidates({ data, close, saved }: {
  data: Revision
  close: () => void
  saved: (next: Revision, questionId: number) => void
}) {
  const [rows, setRows] = useState<Suggestion[]>()
  const [chosen, setChosen] = useState<Suggestion>()
  const [index, setIndex] = useState<number>()
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const request = new AbortController()
    adaptive.suggestions(data.id, request.signal)
      .then(s => { if (!request.signal.aborted) setRows(s) })
      .catch(err => { if (!request.signal.aborted) setError(err.message) })
    return () => request.abort()
  }, [data.id])

  async function associate() {
    if (busy || !chosen || index === undefined) return
    setBusy(true)
    setError('')
    try {
      saved(await revisions.associate(data.id, chosen.id, index), chosen.id)
    } catch (err: any) {
      setError(err.message || '关联失败，请刷新后重试。')
    } finally { setBusy(false) }
  }
  return <Modal open title="按知识点查找相关题目" width={900} maskClosable={false}
    onCancel={() => !busy && close()} okText="加入审核" cancelText="取消" onOk={associate}
    okButtonProps={{ disabled: !chosen || index === undefined }} confirmLoading={busy}
    styles={{ body: { maxHeight: '67vh', overflow: 'auto' } }}>
    <div className="rev-stack">
      <p className="rev-muted">以下题目与原文或已关联的题目有共同知识点。请选择一道题和对应的条文，核对后加入审核。修改仍需逐题批准。</p>
      {error && <Alert type="error" message={error} showIcon />}
      {!rows ? !error && <Spin /> : !rows.length ?
        <Empty description="没有找到更多相关题目。可在“知识点关联”中添加原文和题目，也可返回“对照条文”从题库选题。" /> : <>
        <Radio.Group value={chosen?.id} className="rev-stack" aria-label="选择相关题目" disabled={busy}>
          {rows.slice((page - 1) * 5, page * 5).map(q =>
            <Radio key={q.id} value={q.id} onChange={() => setChosen(q)}>
              #{q.id}　{q.stem}
              <div className="rev-muted">相关知识点　{q.topics.join('、')}</div>
            </Radio>)}
        </Radio.Group>
        {rows.length > 5 && <Pagination simple current={page} total={rows.length} pageSize={5}
          onChange={n => { setPage(n); setChosen(undefined) }} disabled={busy} showSizeChanger={false} />}
        <Select placeholder="选择这道题依据的条文" aria-label="选择对应条文" showSearch optionFilterProp="label"
          value={index} onChange={setIndex} disabled={busy} style={{ width: '100%' }}
          options={data.changes.map((c, i) => ({ value: i, label: [
            c.old_label || '新增', '→', c.new_label || '删除', (c.new_text || c.old_text).slice(0, 36),
          ].join(' ') }))} />
        {index !== undefined && <ClauseComparison change={data.changes[index]} />}
        {data.confirmed && chosen && <Alert showIcon type="warning"
          message="条文已确认。加入审核后，若已到生效日，该题将立即暂停用于新练习和组卷。" />}
      </>}
    </div>
  </Modal>
}
