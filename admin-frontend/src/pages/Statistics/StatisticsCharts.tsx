import { useState, type ReactNode } from 'react'
import { Segmented, Table, Tag, type TableColumnsType } from 'antd'
import { RightOutlined } from '@ant-design/icons'
import ReactECharts from '../../components/ReactECharts'
import { MetricFailure, MetricPanel } from '../../components/MetricFeedback'
import { useMetricResource } from '../../hooks/useMetricResource'
import { statisticsAPI, type ExamStats, type OverviewStats } from '../../services/statistics'
import { activitySeries, beijingTime, duration, scoreBands } from './chartData'
import ContentLearning from './ContentLearning'

type PanelProps = { orgId?: number; inspect: (id: number) => void }
type Status = { loading: boolean; failed: boolean }
type Exam = ExamStats['test_stats'][number]
type BarRow = { name: string; value: number; text: string; extra?: string; orgId?: number }

function ChartPanel({ state, title, note, tools, hasRows, empty, children }: {
  state: Status; title: string; note: ReactNode; tools?: ReactNode
  hasRows: boolean; empty: string; children: ReactNode
}) {
  return <section className="card-flat statistics-panel">
    <header><div><h2>{title}</h2><div className="statistics-note">{note}</div></div>{tools}</header>
    <MetricPanel loading={state.loading} failed={state.failed} hasRows={hasRows} height={260} empty={empty}>
      {children}
    </MetricPanel>
  </section>
}

function Bars({ rows, rate, inspect }: { rows: BarRow[]; rate?: boolean; inspect?: PanelProps['inspect'] }) {
  const max = rate ? 100 : Math.max(1, ...rows.map(r => r.value))
  return <ol className="statistics-bars">
    {rows.map((row, i) => <li key={row.orgId ?? i}>
      <span>{i + 1}</span>
      <div>
        {inspect && row.orgId != null
          ? <button type="button" title={'查看' + row.name + '的学员明细'} onClick={() => inspect(row.orgId!)}>
              <span>{row.name}</span><RightOutlined />
            </button>
          : <span title={row.name}>{row.name}</span>}
        <div className="statistics-track"><div style={{ width: (100 * row.value / max) + '%' }} /></div>
      </div>
      <strong>{row.text}{row.extra && <small>{row.extra}</small>}</strong>
    </li>)}
  </ol>
}

function chart(categories: string[], name: string, values: number[], unit: string, bars = false, counts?: number[]) {
  const score = unit === '分'
  const color = score ? '#207c70' : '#2467ab'
  return {
    aria: { enabled: true },
    animationDuration: 350,
    grid: { left: 5, right: 18, top: 28, bottom: 6, containLabel: true },
    tooltip: { trigger: 'axis', confine: true, axisPointer: { type: bars ? 'shadow' : 'line' },
      valueFormatter: (v: number, i: number) => v + ' ' + unit + (counts?.[i] == null ? '' : ' · ' + counts[i] + ' 人次') },
    xAxis: {
      type: 'category', data: categories, boundaryGap: bars || values.length === 1,
      axisTick: { show: false }, axisLine: { lineStyle: { color: '#cadcec' } },
      axisLabel: { color: '#46617a', margin: 14, hideOverlap: true,
        formatter: (v: string) => v.length === 10 ? v.slice(5).replace('-', '/') : v },
    },
    yAxis: {
      type: 'value', min: 0, max: score ? 100 : undefined, minInterval: 1, splitNumber: 4,
      axisLabel: { color: '#46617a', formatter: '{value}' + unit },
      splitLine: { lineStyle: { color: '#e5edf4', type: 'dashed' } },
    },
    series: [bars ? {
      type: 'bar', name, barMaxWidth: 50,
      label: { show: true, position: 'top', color: '#284e70', fontWeight: 600 },
      data: values.map((value, i) => ({ value, itemStyle: {
        color: ['#c58a3b', '#90b9df', '#609acb', '#3375b1', '#207c70'][i], borderRadius: [5, 5, 0, 0],
      } })),
    } : {
      type: 'line', name, data: values, showSymbol: values.length <= 12, symbol: 'circle', symbolSize: 7,
      lineStyle: { width: 2.5, color }, itemStyle: { color, borderColor: '#fff', borderWidth: 1.5 },
      label: { show: values.length === 1, position: 'top', formatter: '{c}' + unit },
      areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
        colorStops: [{ offset: 0, color: color + '55' }, { offset: 1, color: color + '05' }] } },
    }],
  }
}

export function LearningPanel({ orgId, overview, global, inspect }: PanelProps & { overview: OverviewStats | null; global: boolean }) {
  const [days, setDays] = useState(30)
  const [compare, setCompare] = useState('rate')
  const state = useMetricResource(statisticsAPI.getLearning, orgId)
  const data = state.data
  const points = activitySeries(data?.daily_active ?? [], days)
  const peak = Math.max(...points.map(x => x.count))
  const average = (points.reduce((sum, x) => sum + x.count, 0) / days).toFixed(1)
  const unit = global ? '浏览量' : '学习人数'
  const top = (data?.top_contents ?? []).map(row => {
    const n = (global ? row.view_count : row.learner_count) ?? 0
    return { name: row.title, value: n, text: n + (global ? ' 次' : ' 人') }
  }).filter(row => row.value > 0)
  const byRate = compare === 'rate'
  const organizations = (byRate
    ? (data?.completion_by_org ?? []).map(r => ({
        name: r.org_name, orgId: r.org_id, value: r.rate, text: r.rate.toFixed(1) + '%',
        extra: r.completed + ' / ' + r.total + ' 条',
      }))
    : (data?.duration_by_org ?? []).map(r => {
        const seconds = r.seconds ?? r.hours * 3600
        return { name: r.org_name, orgId: r.org_id, value: seconds, text: duration(seconds) }
      })).sort((a, b) => b.value - a.value)

  return <>
    {state.failed && <MetricFailure title="学习统计加载失败" retry={state.retry} />}
    <div className="statistics-grid">
      <ChartPanel state={state} title="每日活跃学员" hasRows={peak > 0} empty={'近 ' + days + ' 天暂无有效学习时长'}
        note={peak ? '日均 ' + average + ' 人 · 单日最高 ' + peak + ' 人' : '按北京时间统计，每日人数去重'}
        tools={<Segmented value={days} onChange={setDays} options={[{ label: '近 7 天', value: 7 }, { label: '近 30 天', value: 30 }]} />}>
        <ReactECharts notMerge option={chart(points.map(p => p.date), '活跃学员', points.map(p => p.count), '人')} style={{ height: 260 }} />
      </ChartPanel>
      <ChartPanel state={state} title="热门学习内容" hasRows={!!top.length} empty="当前范围暂无内容热度数据"
        note={'按累计' + unit + '排序 · 前 10 项'}>
        <Bars rows={top} />
      </ChartPanel>
    </div>
    {orgId == null && <ChartPanel state={state} title="组织学习对比" hasRows={!!organizations.length} empty="暂无组织学习记录"
      note={byRate ? '已完成记录 / 全部记录，点击组织名称查看学员明细' : '点击组织名称查看学员明细'}
      tools={<Segmented value={compare} onChange={setCompare} options={[{ label: '记录完成率', value: 'rate' }, { label: '累计学习时长', value: 'time' }]} />}>
      <Bars rows={organizations} rate={byRate} inspect={inspect} />
    </ChartPanel>}
    {overview && <div className="statistics-footnote">
      <span>已发布内容 <b>{overview.total_contents} 项</b></span>
      <span>人均累计学习时长 <b>{overview.learning_record_count ? duration(overview.avg_study_seconds ?? overview.avg_study_hours * 3600) : '—'}</b></span>
    </div>}
    <ContentLearning orgId={orgId} />
  </>
}

const mean = (v: number | null) => v == null ? '—' : v.toFixed(1)
const rate = (v: number | null) => v == null ? '—' : v.toFixed(1) + '%'
const examColumns: TableColumnsType<Exam> = [
  { title: '考试名称', dataIndex: 'title', ellipsis: true, width: 230 },
  { title: '类型', dataIndex: 'test_type', width: 120,
    filters: [{ text: '正式考试', value: 'formal_exam' }, { text: '自主练习', value: 'practice' }],
    onFilter: (value, row) => row.test_type === value,
    render: v => v === 'practice' ? <Tag color="gold">自主练习</Tag> : <Tag color="blue">正式考试</Tag> },
  { title: '使用试卷', dataIndex: 'paper_title', ellipsis: true, width: 180 },
  { title: '创建时间', dataIndex: 'created_at', render: beijingTime, width: 156 },
  { title: '应考人数', dataIndex: 'expected', align: 'right', width: 100, render: v => v ?? '—' },
  { title: '计分人数', dataIndex: 'participants', align: 'right', width: 105, sorter: (a,b) => a.participants - b.participants },
  { title: '平均分', dataIndex: 'avg_score', align: 'right', width: 92, render: mean },
  { title: '通过率', dataIndex: 'pass_rate', align: 'right', width: 110,
    render: (v, row) => row.test_type === 'practice' ? '不适用' :
      <span title={'已有通过判定 ' + row.graded + ' 人'}>{rate(v)}</span> },
]

export function ExamPanel({ orgId, inspect }: PanelProps) {
  const state = useMetricResource(statisticsAPI.getExams, orgId)
  const data = state.data
  const bands = scoreBands(data?.score_distribution ?? [])
  const count = bands.reduce((sum, item) => sum + item.count, 0)
  const months = data?.score_trend ?? []
  const organizations = (data?.pass_rate_by_org ?? []).map(r => ({
    orgId: r.org_id, name: r.org_name, value: r.rate, text: rate(r.rate), extra: r.passed + ' / ' + r.total + ' 人次',
  })).sort((a, b) => b.value - a.value)
  if (state.failed) return <MetricFailure title="考试统计加载失败" retry={state.retry} />
  return <>
    <div className="statistics-grid">
      <ChartPanel state={state} title="个人均分分布" hasRows={count > 0} empty="暂无正式考试成绩"
        note={'按正式考试个人均分分段，共 ' + count + ' 人'}>
        <ReactECharts notMerge option={chart(bands.map(r => r.label), '学员人数', bands.map(r => r.count), '人', true)} style={{ height: 260 }} />
      </ChartPanel>
      <ChartPanel state={state} title="月度平均成绩" hasRows={!!months.length} empty="暂无正式考试成绩"
        note="按每人每场最高分的交卷月份统计，仅列有成绩的月份">
        <ReactECharts notMerge option={chart(months.map(r => r.month), '正式考试均分', months.map(r => r.score), '分', false, months.map(r => r.count))} style={{ height: 260 }} />
      </ChartPanel>
    </div>
    <section className="card-flat statistics-panel">
      <h2>考试列表</h2>
      <p className="statistics-note">每人每场取最高分，统一折算为百分制。通过率仅统计已有判定的正式考试，练习单独列示。</p>
      <Table<Exam> rowKey="test_id" size="middle" scroll={{ x: 1093 }}
        loading={state.loading} dataSource={data?.test_stats} columns={examColumns}
        pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }} />
    </section>
    <div className="statistics-grid">
      {orgId == null && <ChartPanel state={state} title="组织考试通过率" hasRows={!!organizations.length} empty="暂无已判定的正式考试成绩"
        note="通过人次 / 已判定人次，点击组织名称查看学员明细">
        <Bars rows={organizations} rate inspect={inspect} />
      </ChartPanel>}
      <section className="card-flat statistics-panel">
        <h2>试卷统计</h2>
        <p className="statistics-note">仅含正式考试，按每位学员使用同一试卷的最高分统计。</p>
        <Table<ExamStats['paper_stats'][number]> size="small" rowKey="paper_id" scroll={{ x: 460 }}
          loading={state.loading} dataSource={data?.paper_stats}
          pagination={{ pageSize: 6, hideOnSinglePage: true, showSizeChanger: false }}
          columns={[
            { title: '试卷名称', dataIndex: 'name', ellipsis: true },
            { title: '平均分', dataIndex: 'avg_score', align: 'right', width: 84, render: mean },
            { title: '通过率', dataIndex: 'pass_rate', align: 'right', width: 88, render: rate },
            { title: '计分人数', dataIndex: 'participants', align: 'right', width: 92 },
          ]} />
      </section>
    </div>
  </>
}
