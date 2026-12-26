import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Alert, App, Button, Empty, Input, Modal, Pagination, Spin } from 'antd'
import { ArrowLeftOutlined, CheckCircleOutlined, PlusOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import PageHeader from '../../components/PageHeader'
import StatusPill from '../../components/StatusPill'
import { questionAPI } from '../../services/question'
import { revisions, type Revision, type RevisionSummary, type Review } from '../../services/revisions'
import { ClauseComparison, types } from './Comparison'
import NewRevision from './NewRevision'
import GraphCandidates from './GraphCandidates'
import { ReviewPanel, Results } from './ReviewPanel'
import './revisions.css'

const changeLabels: Record<string, string> = {
  删除待核: '请核对是否删除',
  新增待核: '请核对是否新增',
  对应待核: '请核对两版是否为同一条',
}

function RevisionList() {
  const navigate = useNavigate()
  const [items, setItems] = useState<RevisionSummary[]>([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let live = true
    setBusy(true)
    setError('')
    revisions.list().then(rows => {
      if (!live) return
      if (!Array.isArray(rows)) throw new Error('暂时无法读取审核记录，请刷新重试。')
      setItems(rows)
    })
      .catch(err => { if (live) setError(err.message) })
      .finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [refresh])

  const rows = items.filter(r => (r.title + ' ' + r.source).includes(query.trim()))
  return <>
    <PageHeader eyebrow="题库管理" title="题目更新审核"
      subtitle="先对照新旧条文，再逐题审核题目和答案。批准的修改在生效日启用，之后可另行发布补学。"
      actions={<Button icon={<PlusOutlined />} type="primary" onClick={() => navigate('/revisions/new')}>对比新旧条文</Button>} />
    <div className="rev-panel">
      <div className="rev-spread">
        <h2>审核记录 · {rows.length}</h2>
        <div className="rev-tools">
          <Input allowClear prefix={<SearchOutlined />} style={{ width: 'min(100%, 250px)' }}
            placeholder="搜索条例名称或来源" onChange={e => { setQuery(e.target.value); setPage(1) }} />
          <Button icon={<ReloadOutlined />} loading={busy} onClick={() => setRefresh(n => n + 1)}>刷新</Button>
        </div>
      </div>
      {error ? <Alert message={error} type="error" showIcon /> : busy ? <Spin /> :
        !rows.length ? <Empty description={query ? '没有匹配的记录' : '还没有审核记录。可从内容库选择旧版原文，也可直接导入两版条文。'}>
          {!query && <Button onClick={() => navigate('/revisions/new')}>开始对比</Button>}
        </Empty> :
        rows.slice((page - 1) * 10, page * 10).map(r =>
          <article className="rev-list-row" key={r.id}>
            <div>
              <div className="rev-tools">
                <StatusPill tone={r.confirmed ? 'green' : 'gold'}>{r.confirmed ? '条文已确认' : '条文待确认'}</StatusPill>
                <Link className="rev-title-link" to={`/revisions/${r.id}`}>{r.title}</Link>
              </div>
              <div className="rev-muted">生效日 {r.effective_date} {r.source && ' · ' + r.source}</div>
            </div>
            <span>变更 {r.change_count} 条　涉及 {r.review_count} 题　<b>待处理 {r.pending_count} 题</b></span>
            <Button onClick={() => navigate('/revisions/' + r.id)}>查看详情</Button>
          </article>)}
      {rows.length > 10 && <Pagination current={page} total={rows.length} onChange={setPage} showSizeChanger={false} />}
    </div>
  </>
}

type Match = { id: number; stem: string; question_type: string }

function Associate({ item, index, close, saved }: {
  item: Revision; index: number; close: () => void; saved: (data: Revision, questionId: number) => void
}) {
  const [keyword, setKeyword] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [page, setPage] = useState(1)
  const [results, setResults] = useState<{ items: Match[]; total: number }>({ items: [], total: 0 })
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setLoading(true)
    setError('')
    const timer = setTimeout(() => {
      questionAPI.getList({ keyword: keyword.trim(), page, page_size: 6 })
        .then(data => { if (live) setResults(data) })
        .catch(err => { if (live) setError(err.message) })
        .finally(() => { if (live) setLoading(false) })
    }, 250)
    return () => { live = false; clearTimeout(timer) }
  }, [keyword, page])
  async function add(questionId: number) {
    setBusy(true)
    setError('')
    try {
      saved(await revisions.associate(item.id, questionId, index), questionId)
    } catch (err: any) {
      setError(err.message || '关联失败，请刷新后重试。')
    } finally { setBusy(false) }
  }
  return <Modal open title="从题库选择相关题目" width={860} footer={null} onCancel={() => !busy && close()}>
    <div className="rev-stack">
      <ClauseComparison change={item.changes[index]} />
      {item.confirmed && <Alert showIcon type="warning"
        message="条文已确认。加入审核后，若已到生效日，该题将立即暂停用于新练习和组卷。" />}
      <Input allowClear prefix={<SearchOutlined />} placeholder="搜索题干或答案" disabled={busy}
        onChange={e => { setPage(1); setKeyword(e.target.value) }} />
      {error && <Alert type="error" message={error} showIcon />}
      {loading ? <Spin /> : !results.items.length ? <Empty description="没有找到题目" /> :
        results.items.map(q => {
          const exists = item.reviews.some(r => r.question_id === q.id)
          return <div key={q.id} className="rev-list-row">
            <span>#{q.id} · {types[q.question_type]}</span>
            <span>{q.stem}</span>
            <Button disabled={exists || busy} onClick={() => add(q.id)}>{exists ? '已关联' : '加入审核'}</Button>
          </div>
        })}
      <Pagination size="small" current={page} total={results.total} pageSize={6} showSizeChanger={false}
        onChange={setPage} disabled={busy} />
    </div>
  </Modal>
}

function RevisionDetail({ id }: { id: number }) {
  const { message } = App.useApp()
  const navigate = useNavigate()
  const [data, setData] = useState<Revision>()
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [params] = useSearchParams()
  const requested = Number(params.get('question'))
  const [tab, setTab] = useState(requested ? 'reviews' : 'changes')
  const [question, setQuestion] = useState<number>()
  const [confirming, setConfirming] = useState(false)
  const [match, setMatch] = useState<number>()
  const [graph, setGraph] = useState(false)
  const [page, setPage] = useState(1)
  useEffect(() => {
    let live = true
    setBusy(true)
    setError('')
    revisions.detail(id).then(result => { if (live) setData(result) })
      .catch(err => { if (live) setError(err.message) })
      .finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [id, refresh])

  const requestedReview = data?.reviews.find(r => r.question_id === requested)
  async function confirm() {
    setBusy(true)
    try {
      setData(await revisions.confirm(id))
      setConfirming(false)
      message.success('条文已确认，请在“审核题目”中逐题核对题目和答案。')
    } catch (err: any) {
      message.error(err.message)
    } finally { setBusy(false) }
  }
  function openReview(review?: Review) {
    setQuestion(review?.id)
    setTab('reviews')
  }

  const tools = <>
    <Button onClick={() => navigate('/revisions')} icon={<ArrowLeftOutlined />}>返回审核记录</Button>
    <Button icon={<ReloadOutlined />} onClick={() => setRefresh(n => n + 1)} loading={busy}>刷新</Button>
    {data && !data.confirmed && <Button type="primary" icon={<CheckCircleOutlined />} disabled={busy}
      onClick={() => setConfirming(true)}>确认条文和生效日期</Button>}
  </>
  return <>
    <PageHeader eyebrow="题库管理 / 题目更新审核" title={data?.title || '审核详情'}
      subtitle={data && <>{data.source || '未填写来源'} · 生效日 {data.effective_date}
        {data.content_id ? ` · 关联原文 #${data.content_id}` : ' · 未关联原文'}</>}
      actions={tools} />
    {error ? <Alert type="error" showIcon message={error} /> : !data ? <Spin /> :
      <section className="rev-panel">
        <div className="rev-tools">
          <StatusPill tone={data.confirmed ? 'green' : 'gold'}>{data.confirmed ? '条文已确认' : '条文待确认'}</StatusPill>
          <span className="rev-muted">{data.confirmed
            ? '请逐题审核。自生效日起，待审、暂缓、已驳回或有冲突的题目暂停用于新练习和组卷。'
            : '请核对新旧条文和生效日期。确认条文不会改题，题目和答案需逐题批准。'}</span>
        </div>
        <div className="rev-nav" role="group" aria-label="审核详情栏目">
          {[
            ['changes', `对照条文 (${data.changes.length})`],
            ['reviews', `审核题目 (${data.reviews.length})`],
            ['results', '补学情况'],
          ].map(([key, label]) => <Button key={key} type="text" aria-pressed={tab === key} onClick={() => setTab(key)}>
            {label}
          </Button>)}
        </div>
        {tab === 'changes' && <>
          <div className="rev-spread">
            <Button onClick={() => setGraph(true)} disabled={busy || !data.changes.length}>按知识点查找相关题目</Button>
            <span className="rev-key"><del>删去</del> <ins>新增</ins></span>
          </div>
          {!data.changes.length && <Empty description="没有识别到条文变化" />}
          {data.changes.slice((page - 1) * 8, page * 8).map((c, n) => {
            const index = (page - 1) * 8 + n
            const reviews = data.reviews.filter(r => r.change_index === index)
            return <article key={index} className="rev-entry">
              <div className="rev-spread">
                <div className="rev-tools">
                  <StatusPill noDot tone="blue">{changeLabels[c.kind] ?? c.kind}</StatusPill>
                  {c.old_text && c.new_text && <span className="rev-muted">条文相似度 {Math.round(c.score * 100)}%</span>}
                </div>
                <div className="rev-tools">
                  {reviews.length > 0 && <Button onClick={() => openReview(reviews[0])}>查看相关题目 ({reviews.length})</Button>}
                  <Button disabled={busy} onClick={() => setMatch(index)}>从题库选题</Button>
                </div>
              </div>
              <ClauseComparison change={c} />
            </article>
          })}
          {data.changes.length > 8 && <Pagination current={page} total={data.changes.length} pageSize={8} onChange={setPage} showSizeChanger={false} />}
          <details className="rev-source">
            <summary>查看两版完整原文</summary>
            <div className="rev-inputs">
              <section><h3>旧版全文</h3><div>{data.old_text}</div></section>
              <section><h3>新版全文</h3><div>{data.new_text}</div></section>
            </div>
          </details>
          <details className="rev-source">
            <summary>查看条文对比方法</summary>
            <p>系统按条文顺序和正文相似度查找对应条款。相似度高时，也请核对数字、否定词和例外条件。</p>
            <span className="rev-muted">本次使用 {data.method}</span>
          </details>
        </>}
        {tab === 'reviews' && (!data.reviews.length ?
          <Empty description="还没有待审核的题目。请在“对照条文”中按知识点查找，或从题库选题。">
            <Button onClick={() => setTab('changes')}>选择条文</Button>
          </Empty> :
          requested && !requestedReview && !question ?
            <Alert type="warning" showIcon message={`本次审核不包含原题 #${requested}，请返回题库刷新。`} /> :
            <ReviewPanel data={data} selected={question ?? requestedReview?.id} select={setQuestion} saved={setData} loading={busy} />)}
        {tab === 'results' && <Results data={data} openReview={openReview} />}
      </section>}
    {data && graph && <GraphCandidates data={data} close={() => setGraph(false)}
      saved={(result, questionId) => {
        setGraph(false)
        setData(result)
        openReview(result.reviews.find(r => r.question_id === questionId))
      }} />}
    {data && match !== undefined && <Associate item={data} index={match} close={() => setMatch(undefined)}
      saved={(result, questionId) => {
        setMatch(undefined)
        setData(result)
        openReview(result.reviews.find(r => r.question_id === questionId))
      }} />}
    <Modal open={confirming} title="确认新旧条文和生效日期？" onOk={confirm} confirmLoading={busy}
      okText="确认条文和生效日期" cancelText="继续核对" onCancel={() => !busy && setConfirming(false)} maskClosable={false}>
      <div className="rev-stack">
        <strong>《{data?.title}》 · 生效日 {data?.effective_date}</strong>
        <p>共 {data?.change_count} 处变更，涉及 {data?.review_count} 道题。确认条文不会修改题目和答案，也不会覆盖内容库原文。</p>
        <Alert type="warning" showIcon message="确认后，自生效日起，待审、暂缓、已驳回或有冲突的题目暂停用于新练习和组卷。若已到生效日，立即暂停。" />
        <p>请逐题批准修改。新版题目生效后，可另行发布补学，学员将在补学中看到新旧条文。</p>
      </div>
    </Modal>
  </>
}

export default function RevisionsPage() {
  const { id } = useParams()
  return <div className="rev-page page-enter">
    {!id ? <RevisionList /> : id === 'new' ? <NewRevision /> :
      /^\d+$/.test(id) ? <RevisionDetail id={Number(id)} key={id} /> : <Link to="/revisions">返回审核记录</Link>}
  </div>
}
