import { useState, useEffect, useRef } from 'react'
import {
  Input,
  Button,
  Spin, Statistic, Segmented,
  Empty,
  message,
  theme,
} from 'antd'
import {
  SendOutlined,
  HistoryOutlined,
  BulbOutlined,
  DeleteOutlined,
} from '@ant-design/icons'
import { duration } from './QueryChart'
import { QueryData, BoardControls } from './QueryData'
import assistantIcon from '../../assets/ai-assistant.png'
import welcomeIcon from '../../assets/ai-float.png'
import { aiAPI, download, type QueryHistory, type QuerySelection, type QueryResult } from '../../services/ai'

const { TextArea } = Input

const EXAMPLE_QUERIES = [
  { text: '微信小程序本周个人排行榜' },
  { text: '小程序本月支部榜' },
  { text: '小程序个人总榜前10名' },
  { text: '本月各支部学习完成率' },
  { text: '近30天自主练习正确率' },
  { text: '本月逾期未完成的必修任务' },
  { text: '近90天各支部六维画像' },
  { text: '各支部通过率对比' },
  { text: '本月活跃学员排名' },
  { text: '各支部学习时长统计' },
  { text: '近30天每天的学习时长趋势' },
  { text: '各支部学习时长占比' },
  { text: '本月学习时段热力图' },
  { text: '内容热度排名' },
  { text: '考试平均分排行' },
]

// Simple markdown-like text rendering
const renderFormattedText = (text: string) => {
  if (!text) return null
  // Split by newlines and handle basic formatting
  const lines = text.split('\n')
  return (
    <div>
      {lines.map((line, idx) => {
        // Bold text: **text** → <strong>
        const boldRegex = /\*\*(.*?)\*\*/g
        const parts: React.ReactNode[] = []
        let lastIndex = 0
        let match: RegExpExecArray | null
        let partIdx = 0
        const workingLine = line

        while ((match = boldRegex.exec(workingLine)) !== null) {
          if (match.index > lastIndex) {
            parts.push(
              <span key={partIdx++}>{workingLine.substring(lastIndex, match.index)}</span>
            )
          }
          parts.push(<strong key={partIdx++}>{match[1]}</strong>)
          lastIndex = match.index + match[0].length
        }
        if (lastIndex < workingLine.length) {
          parts.push(<span key={partIdx++}>{workingLine.substring(lastIndex)}</span>)
        }

        if (parts.length === 0) {
          return <div key={idx}>{line || ' '}</div>
        }
        return <div key={idx}>{parts}</div>
      })}
    </div>
  )
}

const { useToken } = theme

export default function AIQuery() {
  const { token } = useToken()
  const [queryText, setQueryText] = useState('')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<QueryResult | null>(null)
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [history, setHistory] = useState<QueryHistory[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const inputRef = useRef<any>(null)
  const [indices, setIndices] = useState<number[]>()
  const [useFiltered, setUseFiltered] = useState(true)
  const [parent, setParent] = useState<number>()
  const [question, setQuestion] = useState('')
  const [selection, setSelection] = useState<QuerySelection>({})
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const busy = useRef(false)
  const capture = useRef<(() => string | undefined) | null>(null)

  function exportAll(format: string) {
    if (!result?.id) return
    const png = format === 'pdf' ? capture.current?.() : undefined
    const base = '/ai/nl-query/history/' + result.id
    const path = base + (png ? '/view' : '/export') + '?format=' + format
    download(path, '学习统计-' + result.id + '.' + format,
      png ? {png,indices:result.data.map((_,i)=>i)} : undefined).catch(()=>message.error('导出失败'))
  }
  const container = useRef<HTMLDivElement>(null)
  const [historySearch, setHistorySearch] = useState('')

  const reset = () => {
    setIndices(undefined)
    setUseFiltered(true)
    setParent(undefined)
    setResult(null)
    setQueryText('')
    setQuestion('')
    setSuggestions([])
    setSelection({})
  }

  // ==================== Load History ====================

  const loadHistory = async () => {
    setHistoryLoading(true)
    try {
      setHistory(await aiAPI.getHistory())
    } catch {
      // Silently fail - history is not critical
    } finally {
      setHistoryLoading(false)
    }
  }

  useEffect(() => {
    loadHistory()
  }, [])

  // ==================== Submit Query ====================

  const handleSubmit = async (text = queryText, choice: QuerySelection = {}, replay?: number, snapshot?: number) => {
    if (busy.current) return
    if (!text.trim()) return message.warning('请输入您的问题')
    const scope = !replay && !snapshot && useFiltered ? indices : undefined
    if (scope && !scope.length) return message.warning('筛选结果为空，请调整筛选或选择全部结果')
    busy.current = true
    setLoading(true)
    try {
      const data = snapshot ? await aiAPI.snapshot(snapshot) : await aiAPI.nlQuery({
        query_text: text.trim(), indices: scope, parent_id: replay ? undefined : parent, replay_id: replay, ...choice,
      })
      if (data.id) {
        setIndices(undefined)
        setUseFiltered(true)
      }
      setResult(data)
      setQuestion(text.trim())
      setSelection(choice)
      if (data.id) setParent(data.id)
      setSuggestions(data.suggested_questions || [])
      setQueryText('')
      if (!snapshot) loadHistory()
      requestAnimationFrame(() => container.current?.scrollTo(0, 0))
    } catch (err) {
      message.error(err instanceof Error ? err.message : '查询失败，请稍后重试')
    } finally {
      busy.current = false
      setLoading(false)
    }
  }

  // ==================== Click Example ====================

  // 首页示例可编辑，结果区的追问直接提交。
  const handleExampleClick = (example: string | { text: string; icon?: string }) => {
    if (loading) return
    const q = typeof example === 'string' ? example : example.text
    setQueryText(q)
    inputRef.current?.focus?.()
  }

  // ==================== Click History ====================

  const handleHistoryClick = (item: QueryHistory) => {
    if (loading) return
    if (item.available) return handleSubmit(item.query_text, {}, undefined, item.id)
    reset()
    handleExampleClick(item.query_text)
    message.info('旧记录没有快照，请核对问题后重新查询')
  }

  // ==================== Delete History ====================

  const handleDeleteHistory = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation()
    if (!id) return
    try {
      await aiAPI.deleteConversation(id)
      if (parent === id) reset()
      message.success('已删除')
      loadHistory()
    } catch {
      message.error('删除失败')
    }
  }

  // ==================== Handle Enter ====================

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSubmit()
    }
  }

  const visibleHistory = history.filter(item =>
    (!favoritesOnly || item.favorite) && item.query_text.toLowerCase().includes(historySearch.trim().toLowerCase()))

  const threads = new Map<number, QueryHistory[]>()
  for (const item of visibleHistory) {
    const root = item.root_id || item.id
    if (!threads.has(root)) threads.set(root, [])
    threads.get(root)!.push(item)
  }
  const scoped = useFiltered && indices !== undefined
  const scopeRows = scoped ? indices.map(i => result?.data[i]) : result?.data || []
  const validValues = scopeRows.map(r => r?.[result?.chart_config?.key || '']).filter(v => typeof v === 'number')
  const followups = suggestions.filter(q => {
    if (!scoped) return true
    if (/哪个支部最/.test(q)) return new Set(validValues).size > 1
    if (q.includes('暂无数据')) return validValues.length < scopeRows.length
    if (q.includes('低于60')) return validValues.some(v => typeof v === 'number' && v < 60)
    if (q.includes('未完成') && result?.chart_config?.key === '任务完成率%')
      return scopeRows.some(r => Number(r?.已分配) > Number(r?.已完成))
    return true
  })
  // Suggestions shown in the "试试这些问题" block: dynamic after a query,
  // fixed examples before the first query or when no suggestions came back.
  const displayQueries: (string | { text: string })[] =
    suggestions.length > 0 ? suggestions : EXAMPLE_QUERIES

  // ==================== Render ====================

  return (
    <div className="ai-page page-enter">
      {/* ── 左：查询历史 ─────────────────────────────── */}
      <aside className="ai-history">
        <div className="ai-history-head">
          <h3>
            <HistoryOutlined style={{ fontSize: 13 }} />
            查询历史
          </h3>
          <Button type="link" onClick={() => setFavoritesOnly(!favoritesOnly)}>
            {favoritesOnly ? '查看全部' : '只看收藏'} · 最近 50 条
          </Button>
        </div>
        <Input allowClear placeholder="搜索最近的问题" value={historySearch}
          onChange={e => setHistorySearch(e.target.value)} />
        <div className="ai-history-body">
          {historyLoading ? (
            <Spin style={{ display: 'block', textAlign: 'center', padding: 24 }} />
          ) : !visibleHistory.length ? (
            <Empty
              description={historySearch.trim() ? '没有匹配的问题' : favoritesOnly ? '暂无收藏' : '暂无查询历史'}
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              style={{ marginTop: 32 }}
            />
          ) : (
            Array.from(threads, ([root, items]) => (
            <div key={root}>
              {items.length > 1 && <div style={{padding:'8px 16px', color:'var(--c-primary)', background:'var(--c-bg)',fontSize:12}}>
                连续查询 · {items.length} 条</div>}
              {items.map((item) => (
              <div
                key={item.id}
                className="ai-history-item" aria-current={parent === item.id}
                onClick={() => handleHistoryClick(item)}
              >
                <div className="ai-history-item-main">
                  <b title={item.query_text}>{(item.turn || 1) > 1 && <small>第{item.turn}轮 · </small>}{item.favorite ? '★ ' : ''}{item.query_text}</b>
                  <span>
                    {item.created_at
                      ? new Date(item.created_at + 'Z').toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
                      : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className="ai-history-del"
                  title="删除这条记录"
                  onClick={(e) => handleDeleteHistory(item.id, e)}
                >
                  <DeleteOutlined style={{ fontSize: 12 }} />
                </button>
              </div>
              ))}
            </div>
            ))
          )}
        </div>
      </aside>

      {/* ── 右：提问 + 结果 ──────────────────────────── */}
      <div className="ai-main">
        <section className="ai-ask">
          <div className="ai-ask-head">
            <h2>AI 智能查询</h2>
            {parent && result?.id ? <p style={{color:'#fff'}}>
              第 {result.turn || 1} 轮　{result.filters?.join(' · ')}　{result.basis}
            </p> : <p>用自然语言提问，系统自动生成数据分析、图表与结论</p>}
          </div>

          <TextArea
            ref={inputRef}
            className="ai-ask-input"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="输入您的问题，如：微信小程序本周积分排行榜前10名"
            rows={2}
            disabled={loading}
          />

          <div className="ai-ask-foot">
            <Button
              type="primary"
              icon={<SendOutlined />}
              onClick={() => handleSubmit()}
              loading={loading}
              size="large"
              style={{ background: '#fff', color: 'var(--c-primary)', border: 'none', fontWeight: 600 }}
            >
              {loading ? '分析中…' : parent ? '继续追问' : '开始查询'}
            </Button>
            <span className="hint" style={{color:'white',flex:1,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
              {parent ? '基于「' + question + '」' : 'Enter 查询 · Shift+Enter 换行'}
            </span>
            {indices && <Segmented value={useFiltered ? 'filtered' : 'all'} disabled={loading}
              onChange={v => setUseFiltered(v === 'filtered')} options={[
                {label:'筛选结果 ' + indices.length + ' 条',value:'filtered'},
                {label:'全部结果',value:'all'}]} />}
            {result?.parent_id && <Button disabled={loading} onClick={() =>
              handleSubmit(result.parent_question || '', {}, undefined, result.parent_id)}>返回上一步</Button>}
            {parent && <Button disabled={loading} onClick={reset}>新查询</Button>}
          </div>
        </section>

        {!result && (
        <section className="ai-suggest">
          <div className="ai-suggest-label">
            <BulbOutlined />
            {suggestions.length > 0 ? '继续追问' : '试试这些问题'}
          </div>
          <div className="ai-suggest-list">
            {displayQueries.map((q) => {
              const label = typeof q === 'string' ? q : q.text
              return (
                <button
                  key={label}
                  type="button"
                  className="ai-chip"
                  onClick={() => handleExampleClick(q)}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </section>

        )}
        {loading && (
          <div className="ai-empty" role="status">
            <div className="ai-empty-icon is-analyzing">
              <img src={assistantIcon} alt="" />
            </div>
            <b>AI 正在分析…</b>
            <span>正在核对查询条件和学习记录</span>
          </div>
        )}

        {result && (
          <div className="ai-result" ref={container} style={{overflow:'auto', display:loading?'none':undefined, background:token.colorBgLayout}}>
            {result.answer_text && (
              <section className="ai-answer">
                <div className="ai-block-head" style={{ marginBottom: 14 }}>
                  <img className="ai-answer-avatar" src={assistantIcon} alt="" />
                  分析结果
                </div>
                <b>{question}</b>
                <p>{result.filters?.join(' · ')}</p>
                {renderFormattedText(result.answer_text)}
                <div style={{display:'flex', gap:28, flexWrap:'wrap'}}>
                  {Object.entries(result.stats || {}).map(([key,value]) =>
                    <Statistic key={key} title={key} value={key!=='有效记录' && result.chart_config?.key.endsWith('有效秒数') ? duration(value) : value} />)}
                </div>
                <div style={{display:'flex', flexWrap:'wrap', gap:8, marginTop:12}}>
                  {result.choices?.map(({label, ...ids}) => <Button key={label}
                    onClick={() => handleSubmit(question, {...selection, ...ids})}>{label}</Button>)}
                  {result.id && <>
                    <Button onClick={async () => {
                      try {
                        if (document.fullscreenElement) await document.exitFullscreen()
                        else await container.current?.requestFullscreen()
                      } catch { message.warning('当前浏览器不支持全屏') }
                    }}>切换全屏</Button>
                    {!result.basis?.includes('快照') && <Button onClick={() => handleSubmit(question, {}, result.id)}>按原条件重查</Button>}
                    <Button onClick={() => aiAPI.favorite(result.id!).then(loadHistory).catch(() => message.error('收藏更新失败'))}>
                      {history.find(h => h.id === result.id)?.favorite ? '取消收藏' : '收藏'}
                    </Button>
                    {['xlsx','pdf'].map(format => <Button key={format} onClick={() => exportAll(format)}>导出全部 {format.toUpperCase()}</Button>)}
                  </>}
                </div>
              </section>
            )}

            {result.id && !!suggestions.length && (
              <section className="ai-suggest">
                <div className="ai-suggest-label" style={{color:'var(--c-primary)'}}>
                  <BulbOutlined />继续追问 · {scoped ? '筛选结果' : '当前结果'} {scopeRows.length} 条
                </div>
                <div className="ai-suggest-list">
                  {followups.map(q => <button key={q} type="button" className="ai-chip"
                    disabled={loading || !scopeRows.length && scoped} onClick={() => handleSubmit(q)}>{q}</button>)}
                </div>
              </section>
            )}
            {result.chart_config?.board && result.id && (
              <BoardControls config={result.chart_config} onQuery={handleSubmit} />
            )}
            {!!result.data.length && (
              <QueryData onScope={setIndices} capture={capture} key={result.id} result={result} onQuery={handleSubmit} />
            )}
            {result.analysis && <section className="ai-answer"><b>数据分析</b><p>{result.analysis}</p>
              {result.advice && <><b>培训建议</b><p>{result.advice}</p></>}</section>}
            {result.source && <section className="ai-answer"><b>统计口径</b><p>{result.source}</p></section>}
          </div>
        )}

        {!loading && !result && (
          <div className="ai-empty">
            <div className="ai-empty-icon">
              <img src={welcomeIcon} alt="" />
            </div>
            <b>今天想了解哪些学习情况？</b>
            <span>
              可以查询学员进度、任务完成率或考试成绩，也可以选择上方的示例问题。
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
