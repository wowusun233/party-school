import { useState, useEffect } from 'react'
import { message, Switch, Button, Descriptions, Empty, Input, Modal, Pagination, Segmented, Select, Table } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { TableOutlined, TrophyOutlined } from '@ant-design/icons'
import type { QueryResult, QuerySelection } from '../../services/ai'
import { download } from '../../services/ai'
import { chartData, QueryChart, duration } from './QueryChart'

type Row = QueryResult['data'][number]
type OnQuery = (text: string, choice?: QuerySelection) => void
type Sort = { key: string; order: 'ascend' | 'descend' }
const periods: Record<string, string> = { day: '今日', week: '本周', month: '本月', all: '总榜' }

export function BoardControls({ config, onQuery, personalOnly = false }: {
  config: NonNullable<QueryResult['chart_config']>
  onQuery: OnQuery
  personalOnly?: boolean
}) {
  return (
    <section className="ai-answer board-tools">
      <div className="ai-block-head"><TrophyOutlined />{personalOnly ? '授权范围内的个人榜' : '小程序排行榜'}</div>
      {!personalOnly && <Segmented aria-label="榜单类型" value={config.board}
        options={[{ label: '个人榜', value: 'personal' }, { label: '支部榜', value: 'org' }]}
        onChange={value => onQuery(value === 'org' ? '查看支部榜' : '查看全部个人榜')} />}
      {config.scoped &&
        <Button onClick={() => onQuery(personalOnly ? '查看本支部个人榜' : '查看全部个人榜')}>
          {personalOnly ? '查看本支部个人榜' : '返回全部个人榜'}
        </Button>}
      <Segmented aria-label="统计周期" value={config.period}
        options={Object.entries(periods).map(([value, label]) => ({ value, label }))}
        onChange={value => onQuery(value === 'all' ? '查看总榜' : '查看' + periods[value] + '积分榜')} />
      <Select getPopupContainer={node => node.parentElement!} aria-label="查询名次范围" value={config.limit}
        options={Array.from(new Set([5, 10, 20, 50, 100, config.limit ?? 50])).sort((a, b) => a - b)
          .map(n => ({ value: n, label: '前 ' + n + ' 名' }))}
        onChange={n => onQuery('查看前' + n + '名')} />
    </section>
  )
}

function compare(a: Row, b: Row, { key, order }: Sort) {
  const x = a[key], y = b[key]
  if (x == null || y == null) return Number(x == null) - Number(y == null)
  const delta = typeof x === 'number' && typeof y === 'number' ? x - y
    : String(x).localeCompare(String(y), 'zh-CN', { numeric: true })
  return order === 'ascend' ? delta : -delta
}

export function QueryData({ result, onQuery, capture, onScope }: {
  onScope?: (indices: number[] | undefined) => void
  capture?: React.MutableRefObject<(() => string | undefined) | null>
  result: QueryResult
  onQuery: OnQuery
}) {
  const { data, chart_config: config } = result
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState<Record<string, string[]>>({})
  const [sort, setSort] = useState<Sort>()
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [view, setView] = useState(config?.reason ? '智能视图' : '全部')
  const [chosen,setChosen] = useState<string[]>([])
  const [pin,setPin] = useState(true)
  const [expanded,setExpanded] = useState(!!config?.reason?.match(/指定图形|占比图需要/))
  const [detail, setDetail] = useState<Row>()
  const [metric, setMetric] = useState(config?.key ?? '')
  const ranked = data[0].名次 != null
  const keys = Array.from(new Set(data.flatMap(Object.keys)))
  const metrics = ranked ? keys.filter(k => k !== '名次' && typeof data[0][k] === 'number') : []
  const term = search.trim().toLowerCase()
  const rows = data.filter(row =>
    (!term || Object.values(row).some(v => String(v ?? '').toLowerCase().includes(term))) &&
    Object.entries(filters).every(([k, values]) => !values.length || values.includes(String(row[k] ?? '暂无数据'))))
  if (sort) rows.sort((a, b) => compare(a, b, sort))
  const scope = rows.length === data.length ? '' : rows.map(row => data.indexOf(row)).join(',')
  const filtered = rows.length !== data.length
  useEffect(() => {
    onScope?.(filtered ? (scope ? scope.split(',').map(Number) : []) : undefined)
  }, [onScope, scope, filtered])
  const start = (page - 1) * size
  const visible = rows.slice(start, start + size)
  const range = (start + 1) + '–' + (start + visible.length) + ' / ' + rows.length + ' 条'
  const temporal = config?.temporal
  const chartRows = temporal ? data.filter(r=>rows.includes(r)) : visible
  const plot = chartData({ ...result, data: chartRows, chart_config: config && { ...config, key: metric } },
    temporal ? '筛选范围共 ' + rows.length + ' 条' : rows.length > size || rows.length !== data.length ? range : '')
  const smart = view === '智能视图'
  const card = smart && config?.type === 'card'
  const tableOnly = view === '表格' || smart && config?.type === 'table'
  const pinned = (k:string)=>pin && ['学员','组织','名次'].includes(k)
  const shown = keys.filter(k=>!chosen.length || chosen.includes(k)).sort((a,b)=>Number(pinned(b))-Number(pinned(a)))
  const display = (k:string, v:Row[string]) => typeof v==='number' && (k.endsWith('有效秒数') ||
    (metric.endsWith('有效秒数') && ['对照期','变化'].includes(k))) ? duration(v) : v ?? '暂无数据'
  const exportRows = (format:string,png?:string) => download('/ai/nl-query/history/'+result.id+'/view?format='+format,
    '学习统计-'+result.id+'.'+format,{indices:(png ? chartRows : rows).map(r=>data.indexOf(r)),png})
    .catch(()=>message.error('导出失败，请重试'))
  const summary = (k:string) => {
    const nums = rows.map(r=>r[k]).filter((v):v is number=>typeof v==='number')
    if (!nums.length || k==='名次') return null
    const sum=nums.reduce((a,b)=>a+b,0)
    const total=['有效秒数','已完成','已分配','待完成','已逾期','积分','完成篇数','学习分钟'].includes(k)
    return <div className="query-explanation">
      {total && <>合计 {display(k,sum)}<br/></>}
      均值 {display(k,Number((sum/nums.length).toFixed(2)))}<br/>
      最高 {display(k,Math.max(...nums))}<br/>最低 {display(k,Math.min(...nums))}
    </div>
  }
  const orgId = detail && config?.org_by_rank?.[String(detail.名次)]
  const columns: ColumnsType<Row> = shown.map(key => ({
    fixed: pinned(key) ? 'left' : undefined,
    title: key.replace('有效秒数','学习时长'), dataIndex: key, key, width: key === '评分依据' ? 360 : key === '名次' ? 86 : 132,
    sorter: true, sortOrder: sort?.key === key ? sort.order : null,
    render: value => key === '名次' ? <span className="query-rank" data-rank={value}>{value}</span>
      : display(key,value),
  }))
  const active = term || Object.values(filters).some(values => values.length) || sort
  return (
    <>
      <Modal title="记录明细" getContainer={false} open={!!detail} footer={null}
        onCancel={() => setDetail(undefined)}>
        <Descriptions column={1} bordered items={Object.entries(detail || {}).map(([key, value]) =>
          ({ key, label: key.replace('有效秒数','学习时长'), children: display(key,value) }))} />
        {orgId && <Button type="primary" style={{ marginTop: 16 }} onClick={() => {
          setDetail(undefined)
          onQuery('查看' + detail?.组织 + '个人榜', { org_id: orgId })
        }}>查看该支部个人榜</Button>}
      </Modal>
      <section className="ai-answer query-controls">
        <div className="query-fields">
          <Input allowClear placeholder={ranked ? '搜索榜单记录' : '搜索查询结果'}
            value={search} onChange={e => { setSearch(e.target.value); setPage(1) }} />
          {['组织', '必修', '数据量'].filter(k => keys.includes(k)).map(k => (
            <Select key={k} aria-label={k} mode="multiple" allowClear maxTagCount="responsive"
              placeholder={'全部' + k} value={filters[k] || []} getPopupContainer={node => node.parentElement!}
              options={Array.from(new Set(data.map(row => String(row[k] ?? '暂无数据'))))
                .map(value => ({ value, label: value }))}
              onChange={(values: string[]) => { setFilters({ ...filters, [k]: values }); setPage(1) }} />
          ))}
          {active && <Button type="link" onClick={() => {
            setFilters({}); setSearch(''); setSort(undefined); setPage(1)
          }}>重置筛选和排序</Button>}
          {config && <Segmented options={['智能视图','全部', '图表', '表格']} value={view} onChange={setView} />}
        </div>
        <div className="query-fields">
          {metrics.length > 1 && view !== '表格' &&
            <Segmented aria-label="图表指标" options={metrics} value={metric} onChange={setMetric} />}
          {result.id && <Button disabled={!rows.length} onClick={()=>exportRows('xlsx')}>导出筛选结果 XLSX</Button>}
          {view !== '图表' && <>
            <Select mode="multiple" allowClear maxTagCount={1} placeholder="显示全部列" style={{width:185}}
              value={chosen} options={keys.map(value=>({value,label:value.replace('有效秒数','学习时长')}))} onChange={setChosen}/>
            <Switch checked={pin} onChange={setPin} checkedChildren="已固定标识列" unCheckedChildren="固定标识列"/>
          </>}
          <span aria-live="polite">{rows.length ? range : '无匹配记录'}</span>
          {rows.length > 0 && data.length > 10 && <Pagination size="small" current={page} pageSize={size}
            total={rows.length} showSizeChanger={{ getPopupContainer: node => node.parentElement! }} pageSizeOptions={[5, 10, 20]}
            onChange={(p, s) => { setPage(size === s ? p : 1); setSize(s) }} />}
        </div>
        {config?.reason && <div className="query-explanation">
          <Button type="link" size="small" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
            智能推荐 · {expanded?'收起原因':'查看原因'}</Button>
          {expanded && config.reason}
          {smart && config.type==='table' && ' 已优先显示明细表格。'}
          {temporal && ' 图表按时间顺序展示筛选范围，表格分页。'}
        </div>}
        {ranked && <div className="query-explanation">
          名次按小程序{config?.key}排名保留。图表和表格显示同一页，筛选导出包含全部匹配记录。
        </div>}
      </section>
      {!visible.length ? <Empty description="没有匹配的记录，请调整筛选条件" /> : <>
        {card && <section className="ai-answer"><div className="ai-block-head">{metric.replace('有效秒数','学习时长')}</div>
          <strong style={{fontSize:28}}>{display(metric,visible[0][metric])}</strong></section>}
        {!tableOnly && !card && (plot
          ? <QueryChart capture={capture} key={metric+'-'+plot.initial} plot={plot} exportPdf={result.id ? png=>exportRows('pdf',png) : undefined} onDetail={setDetail} />
          : view === '图表' && <Empty description="本页没有可绘图的数值" />)}
        {view !== '图表' && (
          <div className="table-card">
            <div className="ai-block-head" style={{ padding: '18px 20px' }}>
              <TableOutlined />查询数据 <span className="query-explanation">点击行查看明细</span>
            </div>
            <Table<Row> summary={()=> <Table.Summary.Row>{shown.map((k,i)=>
              <Table.Summary.Cell key={k} index={i}>{i===0 && '筛选汇总'}{summary(k)}</Table.Summary.Cell>)}</Table.Summary.Row>}
              columns={columns} dataSource={visible} pagination={false} scroll={{ x: 'max-content' }}
              rowKey={row => data.indexOf(row)}
              onRow={row => ({ style: { cursor: 'pointer' }, onClick: () => setDetail(row) })}
              onChange={(_, __, sorter) => {
                const current = Array.isArray(sorter) ? sorter[0] : sorter
                setSort(current.order ? { key: String(current.columnKey), order: current.order } : undefined)
                setPage(1)
              }} />
          </div>
        )}
      </>}
    </>
  )
}
