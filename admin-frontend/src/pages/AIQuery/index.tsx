import { useState, useEffect, useRef } from 'react'
import {
  Input,
  Button,
  Table,
  Spin, Segmented, Statistic, Modal, Descriptions,
  Empty,
  message,
  theme,
} from 'antd'
import {
  SendOutlined,
  HistoryOutlined,
  BulbOutlined,
  DeleteOutlined,
  BarChartOutlined,
  TableOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import ReactECharts from 'echarts-for-react'
import assistantIcon from '../../assets/ai-assistant.png'
import welcomeIcon from '../../assets/ai-float.png'
import { aiAPI, download, type QueryHistory, type QuerySelection, type QueryResult } from '../../services/ai'

const { TextArea } = Input

const EXAMPLE_QUERIES = [
  { text: '本月各支部学习完成率' },
  { text: '近30天自主练习正确率' },
  { text: '本月逾期未完成的必修任务' },
  { text: '近90天各支部六维画像' },
  { text: '各支部通过率对比' },
  { text: '本月活跃学员排名' },
  { text: '各支部学习时长统计' },
  { text: '内容热度排名' },
  { text: '考试平均分排行' },
]

/**
 * 图表色板 —— 与设计 token 保持一致（src/styles/tokens.css）。
 * buildChartOption 是模块级函数，拿不到 theme.useToken()，故在此以常量复用。
 */
const C = {
  primary: '#1B4F8A',
  primaryMid: '#2A6BA8',
  success: '#2E7D5B',
  warning: '#B8860B',
} as const

const buildChartOption = (config: any, queryData?: any[]) => {
  if (!config) return null
  const rows = queryData || []
  if (!rows.length) return null

  // Determine x/y fields: use config if available, otherwise auto-detect from first row
  let xField = config.x_field
  let yField = config.key || config.y_field
  const sample = rows[0]
  const cols = Object.keys(sample)

  // If specified fields don't exist in data, auto-detect
  if (!xField || !(xField in sample)) {
    xField = cols.find(c => typeof sample[c] === 'string') || cols[0]
  }
  if (!yField || !(yField in sample)) {
    yField = cols.find(c => typeof sample[c] === 'number' && c !== xField) || cols[1] || cols[0]
  }

  const categories = rows.map((r: any) => String(r[xField] ?? ''))
  const values = rows.map((r: any) => r[yField] == null ? null : Number(r[yField]))

  // Limit to top 20 for readability
  const sliced = categories.length > 20 ? categories.slice(0, 20) : categories
  const slicedValues = values.length > 20 ? values.slice(0, 20) : values

  if (config.type === 'radar') {
    const fields = ['学习投入度','知识掌握度','任务完成度','考试表现力','学习持续性','综合素养']
    const available = fields.filter(k => typeof sample[k] === 'number')
    if (!available.length) return null
    if (available.length === fields.length) {
      return { tooltip: {}, radar: { indicator: fields.map(name => ({ name, max: 100 })) },
        series: [{ type: 'radar', data: [{ name: categories[0], value: fields.map(k => sample[k]) }] }] }
    }
    return buildChartOption({ type: 'bar', key: '得分', title: '有数据的维度' },
      available.map(k => ({ 维度: k, 得分: sample[k] })))
  }
  if (!slicedValues.some(Number.isFinite)) return null
  if (rows.some(r => typeof r['对照期'] === 'number')) {
    return { tooltip: { trigger: 'axis' }, legend: {}, grid: { containLabel: true },
      xAxis: { type: 'category', data: sliced }, yAxis: { type: 'value' },
      series: [yField, '对照期'].map(name => ({ name, type: 'bar', data: rows.slice(0,20).map(r => r[name]) })) }
  }
  switch (config.type) {
    case 'bar':
      return {
        title: { text: config.title || '', left: 'center' },
        tooltip: { trigger: 'axis' },
        grid: { left: 60, right: 20, top: 50, bottom: 40 },
        xAxis: { type: 'category', data: sliced, axisLabel: { rotate: sliced.length > 5 ? 30 : 0 } },
        yAxis: { type: 'value' },
        series: [{
          type: 'bar', data: slicedValues,
          itemStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: C.primaryMid }, { offset: 1, color: C.primary }] }, borderRadius: [4, 4, 0, 0] },
          label: { show: true, position: 'top' },
        }],
      }
    case 'horizontal':
    case 'horizontal_bar': {
      const hLabels = categories.length > 20 ? categories.slice(0, 20) : categories
      const hValues = values.length > 20 ? values.slice(0, 20) : values
      return {
        title: { text: config.title || '', left: 'center' },
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: '{b}: {c}' },
        grid: { left: 100, right: 40, top: 40, bottom: 30 },
        xAxis: { type: 'value' },
        yAxis: { type: 'category', data: hLabels, axisLabel: { fontSize: 12 }, inverse: true },
        series: [{
          type: 'bar', data: hValues,
          itemStyle: {
            color: { type: 'linear', x: 0, y: 0, x2: 1, y2: 0, colorStops: [{ offset: 0, color: C.primary }, { offset: 1, color: C.primaryMid }] },
            borderRadius: [0, 4, 4, 0],
          },
          label: { show: true, position: 'right' },
        }],
      }
    }
    case 'pie': {
      const pieData = rows.slice(0, 20).map((r: any) => ({ name: String(r[xField] ?? ''), value: r[yField] == null ? null : Number(r[yField]) }))
      return {
        title: { text: config.title || '', left: 'center' },
        tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' },
        series: [{ type: 'pie', radius: ['40%', '70%'], data: pieData, label: { show: true, formatter: '{b}: {d}%' } }],
      }
    }
    case 'line':
      return {
        title: { text: config.title || '', left: 'center' },
        tooltip: { trigger: 'axis' },
        grid: { left: 60, right: 20, top: 50, bottom: 40 },
        xAxis: { type: 'category', data: sliced, boundaryGap: false },
        yAxis: { type: 'value' },
        series: [{ type: 'line', data: slicedValues, smooth: true, symbol: 'circle', symbolSize: 6, lineStyle: { color: C.primary, width: 2.2 }, itemStyle: { color: C.primary }, areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: 'rgba(27,79,138,0.20)' }, { offset: 1, color: 'rgba(27,79,138,0.01)' }] } } }],
      }
    case 'gauge': {
      // Gauge gets value from config.value (AI-provided) or from first row's yField
      const gaugeValue = Number(config.value) || Number(rows[0]?.[yField]) || 0
      const gaugeName = config.name || config.title || yField || ''
      return {
        series: [
          {
            type: 'gauge',
            data: [
              { value: gaugeValue, name: gaugeName },
            ],
            max: Number(config.max) || 100,
            detail: { formatter: '{value}%' },
            axisLine: {
              lineStyle: {
                color: [
                  [0.3, C.warning],
                  [0.7, C.primaryMid],
                  [1, C.success],
                ],
              },
            },
          },
        ],
      }
    }
    default:
      return null
  }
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
  const [parent, setParent] = useState<number>()
  const [question, setQuestion] = useState('')
  const [selection, setSelection] = useState<QuerySelection>({})
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const busy = useRef(false)
  const [search, setSearch] = useState('')
  const [view, setView] = useState('全部')
  const [detail, setDetail] = useState<QueryResult['data'][number]>()
  const container = useRef<HTMLDivElement>(null)
  const chart = useRef<ReactECharts>(null)
  const [historySearch, setHistorySearch] = useState('')

  const showDetail = (index: number) => {
    if (result?.data[index]) setDetail(result.data[index])
  }

  const exportImage = () => {
    const instance = chart.current?.getEchartsInstance()
    if (!instance) return
    const link = document.createElement('a')
    link.href = instance.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#fff' })
    link.download = `学习统计-${result?.id}.png`
    link.click()
  }

  const reset = () => {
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
    busy.current = true
    setLoading(true)
    try {
      const data = snapshot ? await aiAPI.snapshot(snapshot) : await aiAPI.nlQuery({
        query_text: text.trim(), parent_id: replay ? undefined : parent, replay_id: replay, ...choice,
      })
      setView('全部')
      setSearch('')
      setDetail(undefined)
      setResult(data)
      setQuestion(text)
      setSelection(choice)
      if (data.id) setParent(data.id)
      setSuggestions(data.suggested_questions || [])
      setQueryText('')
      if (!snapshot) loadHistory()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '查询失败，请稍后重试')
    } finally {
      busy.current = false
      setLoading(false)
    }
  }

  // ==================== Click Example ====================

  /**
   * 点示例问题 / 追问建议：只把问题填进输入框并聚焦，不自动发起查询。
   *
   * 原实现会立刻 setLoading(true) 并请求，导致「点一下就开始跑」，用户没有
   * 修改措辞的机会，也容易误触消耗 token。现在必须由用户显式点「开始查询」。
   */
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

  // ==================== Table columns from result ====================

  const resultTableColumns: ColumnsType<QueryResult['data'][number]> =
    Array.from(new Set(result?.data.flatMap(row => Object.keys(row)))).map(key => ({
      title: key, dataIndex: key, key, width: key === '评分依据' ? 360 : 135,
      sorter: (a,b) => {
        const x = a[key], y = b[key]
        return typeof x === 'number' && typeof y === 'number' ? x - y :
          String(x ?? '').localeCompare(String(y ?? ''), 'zh-CN', {numeric:true})
      },
      ...(key === '组织' || key === '必修' || key === '数据量' ? {
        filters: Array.from(new Set(result?.data.map(row => String(row[key] ?? '暂无数据'))))
          .map(value => ({text:value, value})),
        onFilter: (value: React.Key | boolean, row: QueryResult['data'][number]) =>
          String(row[key] ?? '暂无数据') === value,
      } : {}),
      render: value => value ?? '暂无数据',
    }))

  // ==================== Chart option ====================

  const chartOption = result?.chart_config
    ? buildChartOption(result.chart_config, result.data)
    : null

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
          ) : history.length === 0 ? (
            <Empty
              description="暂无查询历史"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              style={{ marginTop: 32 }}
            />
          ) : (
            history.filter(item => (!favoritesOnly || item.favorite) && item.query_text.includes(historySearch.trim())).map((item) => (
              <div
                key={item.id}
                className="ai-history-item"
                onClick={() => handleHistoryClick(item)}
              >
                <div className="ai-history-item-main">
                  <b title={item.query_text}>{item.favorite ? '★ ' : ''}{item.query_text}</b>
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
            ))
          )}
        </div>
      </aside>

      {/* ── 右：提问 + 结果 ──────────────────────────── */}
      <div className="ai-main">
        <section className="ai-ask">
          <div className="ai-ask-head">
            <h2>AI 智能查询</h2>
            <p>用自然语言提问，系统自动生成数据分析、图表与结论</p>
          </div>

          <TextArea
            ref={inputRef}
            className="ai-ask-input"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="输入您的问题，如：今年三支部的学习完成率是多少？"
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
              {loading ? '分析中…' : '开始查询'}
            </Button>
            <span className="hint">{parent ? '沿用上次查询条件' : 'Enter 发送 · Shift+Enter 换行'}</span>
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

        {!loading && result && (
          <div className="ai-result" ref={container} style={{overflow:'auto', background:token.colorBgLayout}}>
            <Modal title="记录明细" getContainer={false} open={!!detail} footer={null} onCancel={()=>setDetail(undefined)}>
              <Descriptions column={1} bordered items={Object.entries(detail || {}).map(([key,value]) =>
                ({ key, label:key, children:value ?? '暂无数据' }))} />
            </Modal>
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
                    <Statistic key={key} title={key} value={value} />)}
                </div>
                <div style={{display:'flex', flexWrap:'wrap', gap:8, marginTop:12}}>
                  {result.choices?.map(({label, ...ids}) => <Button key={label}
                    onClick={() => handleSubmit(question, {...selection, ...ids})}>{label}</Button>)}
                  {result.id && <>
                    {chartOption && <Segmented options={['全部','图表','表格']} value={view} onChange={setView} />}
                    <Button onClick={async () => {
                      try {
                        if (document.fullscreenElement) await document.exitFullscreen()
                        else await container.current?.requestFullscreen()
                      } catch { message.warning('当前浏览器不支持全屏') }
                    }}>切换全屏</Button>
                    <Button onClick={() => handleSubmit(question, {}, result.id)}>按原条件重查</Button>
                    <Button onClick={() => aiAPI.favorite(result.id!).then(loadHistory).catch(() => message.error('收藏更新失败'))}>
                      {history.find(h => h.id === result.id)?.favorite ? '取消收藏' : '收藏'}
                    </Button>
                    {['xlsx','pdf'].map(format => <Button key={format} onClick={() =>
                      download(`/ai/nl-query/history/${result.id}/export?format=${format}`, `学习统计-${result.id}.${format}`)
                        .catch(() => message.error('导出失败'))}>导出 {format.toUpperCase()}</Button>)}
                  </>}
                </div>
              </section>
            )}

            {chartOption && view !== '表格' && (
              <section className="ai-answer" style={{ padding: '20px 20px 12px' }}>
                <div className="ai-block-head" style={{ marginBottom: 4 }}>
                  <BarChartOutlined style={{ fontSize: 13, color: 'var(--c-primary)' }} />
                  数据图表 · {result.chart_config?.key} {result.data.length > 20 && "（前20条）"}
                </div>
                <Button size="small" onClick={exportImage}>保存图表 PNG</Button>
                <ReactECharts ref={chart} option={{...chartOption, tooltip:{...chartOption.tooltip, renderMode:'richText'}}}
                  onEvents={{click: ({dataIndex}: {dataIndex:number}) =>
                    showDetail(result.chart_config?.type === 'radar' ? 0 : dataIndex)}}
                  style={{ height: result.chart_config?.type === 'horizontal' ? Math.max(380, Math.min(result.data.length,20)*32) : 380 }} notMerge />
              </section>
            )}

            {view !== '图表' && result.data && result.data.length > 0 && (
              <div className="table-card">
                <div
                  className="ai-block-head"
                  style={{ padding: '20px 24px 16px' }}
                >
                  <TableOutlined style={{ fontSize: 13, color: 'var(--c-primary)' }} />
                  查询数据
                  <span
                    style={{
                      fontWeight: 400,
                      fontSize: 12,
                      color: 'var(--c-text-faint)',
                    }}
                  >
                    共 {result.data.length} 条
                  </span>
                </div>
                <Input.Search allowClear placeholder="搜索表格，点击行查看明细" value={search}
                  style={{maxWidth:360, margin:'0 20px 12px'}} onChange={e => setSearch(e.target.value)} />
                <Table key={result.id}
                  onRow={row => ({style:{cursor:'pointer'}, onClick:()=>setDetail(row)})}
                  rowKey={(_record, idx) => String(idx)}
                  columns={resultTableColumns}
                  dataSource={result.data.filter(row => Object.values(row).some(v =>
                    String(v ?? '').toLowerCase().includes(search.trim().toLowerCase())))}
                  pagination={
                    result.data.length > 10
                      ? {
                          defaultPageSize: 10,
                          showSizeChanger: true,
                          showTotal: (t) => `共 ${t} 条`,
                        }
                      : false
                  }
                  scroll={{ x: 'max-content' }}
                />
              </div>
            )}
            {result.analysis && <section className="ai-answer"><b>数据分析</b><p>{result.analysis}</p>
              {result.advice && <><b>培训建议</b><p>{result.advice}</p></>}</section>}
            {!!suggestions.length && (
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
