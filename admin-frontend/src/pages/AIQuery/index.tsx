import AdminTools, { canUseTool, toolFor, type Tool } from './AdminTools'
import { useAuthStore } from '../../stores/authStore'
import Voice from './Voice'
import Planner from './Planner'
import { intent, type Kind } from './planRules'
import { useState, useEffect, useLayoutEffect, useRef, type ComponentRef } from 'react'
import {
  Input,
  Button,
  Spin, Statistic, Segmented,
  Empty,
  message,
  Popconfirm,
} from 'antd'
import {
  SendOutlined,
  HistoryOutlined,
  BulbOutlined,
  DeleteOutlined,
  BarChartOutlined,
  FormOutlined,
  AppstoreOutlined,
  ArrowUpOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { duration } from './QueryChart'
import { QueryData, BoardControls } from './QueryData'
import assistantIcon from '../../assets/ai-assistant.png'
import welcomeIcon from '../../assets/ai-float.png'
import { aiAPI, download, type QueryHistory, type QuerySelection, type QueryResult } from '../../services/ai'
import './assistant.css'

const { TextArea } = Input

function starters(privileged: boolean) {
  const org = privileged ? '指定支部' : '本支部'
  return [
    { title: '学习数据', icon: <BarChartOutlined />, examples: [
      privileged ? '本月各支部学习完成率' : '本月本支部学习完成率',
      privileged ? '小程序本月支部榜' : '本支部本周个人积分榜',
      privileged ? '近30天自主练习正确率' : '近30天本支部自主练习正确率',
      privileged ? '本月逾期未完成的必修任务' : '本月本支部逾期未完成的必修任务',
    ] },
    { title: '任务与考试', icon: <FormOutlined />, examples: [
      '根据' + org + '阅读人数最少的文章发布学习任务',
      '根据' + org + '错题组卷，再安排下周考试',
      '为' + org + '安排考试',
      '发布上次保存的试卷草稿',
    ] },
    { title: '管理工具', icon: <AppstoreOutlined />, examples: [
      '管理组织与人员',
      '打开数据统计',
      ...(privileged ? ['智能采集党章学习相关文章，放入学习内容库', '题库管理'] : ['学习任务管理', '考试管理']),
    ] },
  ]
}

function historyTime(value: string) {
  if (!value) return ''
  const date = new Date(/(Z|[+-]\d\d:\d\d)$/i.test(value) ? value : value + 'Z')
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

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

export default function AIQuery() {
  const [queryText, setQueryText] = useState('')
  const [queryError, setQueryError] = useState('')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<QueryResult | null>(null)
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [history, setHistory] = useState<QueryHistory[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyFailed, setHistoryFailed] = useState(false)
  const historyVersion = useRef(0)
  const inputRef = useRef<ComponentRef<typeof TextArea>>(null)
  const [indices, setIndices] = useState<number[]>()
  const [useFiltered, setUseFiltered] = useState(true)
  const [parent, setParent] = useState<number>()
  const [question, setQuestion] = useState('')
  const [selection, setSelection] = useState<QuerySelection>({})
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const user = useAuthStore(s => s.user)
  const role = user?.role
  const privileged = role === 'super_admin' || role === 'admin'
  const [tool, setTool] = useState<{tool: Tool; query: string}>()
  const [plan, setPlan] = useState<{query: string; initial: Kind}>()
  const [listening, setListening] = useState(false)
  const [reviewVoice, setReviewVoice] = useState(false)
  const [favoriting, setFavoriting] = useState(false)
  const queryLength = Array.from(queryText.trim()).length
  const locked = loading || listening
  const busy = useRef(false)
  const capture = useRef<(() => string | undefined) | null>(null)

  useLayoutEffect(() => {
    if (!reviewVoice) return
    const field = inputRef.current?.resizableTextArea?.textArea
    if (!field) return
    const revealEnd = () => { field.scrollTop = field.scrollHeight }
    revealEnd()
    // PanelMode 在字号切换后也会触发 resize，长草稿需要重新定位到回填处。
    window.addEventListener('resize', revealEnd)
    return () => window.removeEventListener('resize', revealEnd)
  }, [reviewVoice])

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

  const reset = (keepInput = false) => {
    setQueryError('')
    setIndices(undefined)
    setUseFiltered(true)
    setParent(undefined)
    setResult(null)
    if (!keepInput) setQueryText('')
    setQuestion('')
    setSuggestions([])
    setSelection({})
  }

  // ==================== Load History ====================

  const loadHistory = async () => {
    const version = ++historyVersion.current
    setHistoryLoading(true)
    try {
      const list = await aiAPI.getHistory()
      if (version === historyVersion.current) {
        setHistory(list)
        setHistoryFailed(false)
      }
    } catch {
      if (version === historyVersion.current) setHistoryFailed(true)
    } finally {
      if (version === historyVersion.current) setHistoryLoading(false)
    }
  }

  useEffect(() => {
    loadHistory()
  }, [])

  // ==================== Submit Query ====================

  // 只有主动发送才能打开管理界面。历史、图表和查询选项直接调用 runQuery。
  function sendInput() {
    if (busy.current || listening) return
    setReviewVoice(false)
    setQueryError('')
    const text = queryText.trim()
    if (!text) return message.warning('请输入您的问题')
    if (queryLength > 500) return message.warning('问题最多 500 字，请精简后再发送')
    if (/删除|撤回/.test(text)) return message.warning('请到对应管理页核对后操作，助手不会删除或撤回记录')
    const target = toolFor(text)
    if (target) {
      if (!canUseTool(role, target, text)) return message.warning('此操作请使用管理员账号')
      return setTool({tool: target, query: text})
    }
    const action = intent(text)
    if (action) return setPlan({query: text, initial: action})
    return runQuery(text)
  }

  async function runQuery(text: string, choice: QuerySelection = {}, replay?: number, snapshot?: number) {
    if (busy.current || listening) return
    const scope = !replay && !snapshot && useFiltered ? indices : undefined
    if (scope && !scope.length) return message.warning('筛选结果为空，请调整筛选或选择全部结果')
    busy.current = true
    setQueryError('')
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
      if (!snapshot && !replay) setQueryText('')
      if (!snapshot) loadHistory()
      requestAnimationFrame(() => {
        const el = container.current
        el?.scrollTo(0, 0)
        if (el && !document.fullscreenElement) el.scrollIntoView({ block: 'nearest' })
      })
    } catch (err) {
      const detail = err instanceof Error ? err.message : '请稍后重试'
      setQueryError(detail)
    } finally {
      busy.current = false
      setLoading(false)
    }
  }

  // ==================== Click Example ====================

  // 首页示例和结果区的管理建议都先填入，允许编辑后再发送。
  const handleExampleClick = (example: string) => {
    if (locked) return
    setReviewVoice(false)
    setQueryError('')
    setQueryText(example)
    requestAnimationFrame(() => inputRef.current?.focus({ cursor: 'end' }))
  }

  // ==================== Click History ====================

  const handleHistoryClick = (item: QueryHistory) => {
    if (locked) return
    if (item.available) return runQuery(item.query_text, {}, undefined, item.id)
    reset()
    handleExampleClick(item.query_text)
    message.info('旧记录没有快照，请核对问题后重新查询')
  }

  // ==================== Delete History ====================

  const handleDeleteHistory = async (id: number) => {
    if (!id || locked) return
    try {
      await aiAPI.deleteConversation(id)
      if (parent === id) reset(true)
      setHistory(prev => prev.filter(row => row.id !== id))
      message.success('已删除')
      loadHistory()
    } catch {
      message.error('删除失败')
    }
  }

  // ==================== Handle Enter ====================

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendInput()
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
          <Button type="link" aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(!favoritesOnly)}>
            {favoritesOnly ? '查看全部' : '只看收藏'}
          </Button>
        </div>
        <div className="ai-history-search">
          <Input allowClear prefix={<SearchOutlined />} aria-label="搜索查询历史" placeholder="搜索最近 50 条记录" value={historySearch}
            onChange={e => setHistorySearch(e.target.value)} />
        </div>
        <div className="ai-history-body" aria-busy={historyLoading}>
          {historyFailed && <div className="ai-history-retry" role="status">
            历史记录加载失败<Button type="link" loading={historyLoading} onClick={loadHistory}>重试</Button>
          </div>}
          {historyLoading && !history.length ? (
            <Spin style={{ display: 'block', textAlign: 'center', padding: 24 }} />
          ) : historyFailed && !history.length ? null
          : !visibleHistory.length ? (
            <Empty
              description={historySearch.trim() ? '没有匹配的问题' : favoritesOnly ? '暂无收藏' : '暂无查询历史'}
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              style={{ marginTop: 32 }}
            />
          ) : (
            Array.from(threads, ([root, items]) => (
            <div key={root}>
              {items.length > 1 && <div style={{padding:'8px 16px', color:'var(--c-primary)', background:'var(--c-bg)',fontSize:'var(--care-size, 12px)'}}>
                连续查询 · {items.length} 条</div>}
              {items.map((item) => (
              <div
                key={item.id}
                className="ai-history-item" aria-current={parent === item.id}
              >
                <button type="button" className="ai-history-item-main" disabled={locked} onClick={() => handleHistoryClick(item)}>
                  <b title={item.query_text}>{(item.turn || 1) > 1 && <small>第{item.turn}轮 · </small>}{item.favorite ? '★ ' : ''}{item.query_text}</b>
                  <span>{historyTime(item.created_at)}{!item.available && ' · 仅保留问题'}</span>
                </button>
                <Popconfirm title="删除这条查询记录？" description="删除后无法恢复，其他记录将保留。"
                  okText="删除" okButtonProps={{danger:true}} cancelText="取消"
                  onConfirm={() => handleDeleteHistory(item.id)}>
                  <button type="button" className="ai-history-del" disabled={locked}
                    title="删除这条记录" aria-label={'删除记录 ' + item.query_text}>
                    <DeleteOutlined />
                  </button>
                </Popconfirm>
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
            <img src={welcomeIcon} width={48} height={48} alt="" />
            <div>
              <h2>AI 助手</h2>
              <p>{parent && result?.id
                ? ['第 ' + (result.turn || 1) + ' 轮', ...(result.filters || []), result.basis].filter(Boolean).join(' · ')
                : '输入或说出你的需求。发送后自动识别，布置任务、组卷或安排考试时会先请你核对。'}</p>
            </div>
            {!privileged && <span className="ai-org">{user?.org_name || '本支部'}及下级组织</span>}
          </div>

          <TextArea
            ref={inputRef}
            className="ai-ask-input"
            value={queryText}
            onChange={(e) => { setReviewVoice(false); setQueryError(''); setQueryText(e.target.value) }}
            onKeyDown={handleKeyDown}
            aria-label="输入问题或管理需求"
            placeholder={parent ? '继续提问，或点击「新查询」重新开始' : privileged
              ? '例如，比较本月各支部的学习完成率' : '例如，根据本支部近 30 天的错题组卷'}
            autoSize={{minRows: 2, maxRows: 6}}
            disabled={loading}
            readOnly={listening}
          />
          {queryLength > 450 && <p className="ai-length" role="status">
            {queryLength > 500 ? '请再精简 ' + (queryLength - 500) + ' 字' : queryLength + ' / 500 字'}
          </p>}

          {tool && <AdminTools {...tool} close={()=>setTool(undefined)}/>}
          {plan && <Planner {...plan} close={()=>setPlan(undefined)} openList={list=>{
            setPlan(undefined);setTool({tool:list,query:plan.query||'查看管理列表'})
          }}/>}
          <div className="ai-ask-foot">
            {!loading && <Voice onBusy={busy => {
              if (busy) setReviewVoice(false)
              setListening(busy)
            }} onText={value => {
              setQueryError('')
              setQueryText(prev => prev + value)
              setReviewVoice(true)
            }} />}
            {reviewVoice && queryText && !locked && <div className="voice-feedback" role="status">
              录音已停止，文字已填入。请核对时间、对象和指标后再发送。
            </div>}
            <span className="hint" title={parent ? question : undefined}>
              {parent ? '基于「' + question + '」' : 'Enter 发送 · Shift+Enter 换行'}
            </span>
            <Button
              type="primary"
              icon={<SendOutlined />}
              onClick={sendInput}
              loading={loading}
              size="large"
              disabled={listening || !queryLength || queryLength > 500}
            >
              {loading ? '分析中…' : parent ? '继续追问' : '发送'}
            </Button>
          </div>
          {queryError && <div className="voice-feedback" role="alert">
            本次查询未完成。{queryError}
          </div>}
          {parent && <div className="ai-context">
            {indices && <Segmented value={useFiltered ? 'filtered' : 'all'} disabled={locked}
              onChange={v => setUseFiltered(v === 'filtered')} options={[
                {label:'筛选结果 ' + indices.length + ' 条',value:'filtered'},
                {label:'全部结果',value:'all'}]} />}
            {result?.parent_id && <Button disabled={locked} onClick={() =>
              runQuery(result.parent_question || '', {}, undefined, result.parent_id)}>返回上一步</Button>}
            <Button disabled={locked} onClick={() => reset()}>新查询</Button>
          </div>}
        </section>

        {!result && !loading && (
        <section className="ai-starters">
          <h3><BulbOutlined /> 试试这些问题 <small>点击填入，可编辑后发送</small></h3>
          <div className="ai-starter-grid">
            {starters(privileged).map(group => <section key={group.title}>
              <h4>{group.icon}{group.title}</h4>
              {group.examples.map(label =>
                <button type="button" key={label} disabled={listening} onClick={() => handleExampleClick(label)}>
                  {label}<ArrowUpOutlined aria-hidden />
                </button>
              )}
            </section>)}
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
          <div className="ai-result" ref={container} style={{display:loading?'none':undefined}}>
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
                    onClick={() => runQuery(question, {...selection, ...ids})}>{label}</Button>)}
                  {result.id && <>
                    <Button onClick={async () => {
                      try {
                        if (document.fullscreenElement) await document.exitFullscreen()
                        else await container.current?.requestFullscreen()
                      } catch { message.warning('当前浏览器不支持全屏') }
                    }}>切换全屏</Button>
                    {!result.basis?.includes('快照') && <Button onClick={() => runQuery(question, {}, result.id)}>按原条件重查</Button>}
                    <Button loading={favoriting} onClick={async () => {
                      setFavoriting(true)
                      try {
                        await aiAPI.favorite(result.id!)
                        await loadHistory()
                      } catch { message.error('收藏更新失败') }
                      finally { setFavoriting(false) }
                    }}>
                      {history.find(h => h.id === result.id)?.favorite ? '取消收藏' : '收藏'}
                    </Button>
                    {['xlsx','pdf'].map(format => <Button key={format} onClick={() => exportAll(format)}>导出全部 {format.toUpperCase()}</Button>)}
                  </>}
                </div>
              </section>
            )}

            {result.id && !!followups.length && (
              <section className="ai-suggest">
                <div className="ai-suggest-label" style={{color:'var(--c-primary)'}}>
                  <BulbOutlined />继续追问 · {scoped ? '筛选结果' : '当前结果'} {scopeRows.length} 条
                </div>
                <div className="ai-suggest-list">
                  {followups.map(q => {
                    const fill = intent(q) || toolFor(q)
                    return <button key={q} type="button" className="ai-chip"
                      disabled={locked || !scopeRows.length && scoped}
                      title={fill ? '填入输入框，确认后发送' : undefined}
                      onClick={() => fill ? handleExampleClick(q) : runQuery(q)}>
                      {q}{fill && <ArrowUpOutlined aria-label="填入输入框" />}
                    </button>
                  })}
                </div>
              </section>
            )}
            {result.chart_config?.board && result.id && (
              <BoardControls config={result.chart_config} onQuery={runQuery} personalOnly={!privileged} />
            )}
            {!!result.data.length && (
              <QueryData onScope={setIndices} capture={capture} key={result.id} result={result} onQuery={runQuery} />
            )}
            {result.analysis && <section className="ai-answer"><b>数据分析</b><p>{result.analysis}</p>
              {result.advice && <><b>培训建议</b><p>{result.advice}</p></>}</section>}
            {result.source && <section className="ai-answer"><b>统计口径</b><p>{result.source}</p></section>}
          </div>
        )}

      </div>
    </div>
  )
}
