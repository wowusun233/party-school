import { useRef, useState } from 'react'
import { Button } from 'antd'
import { DownloadOutlined, BarChartOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import type { QueryResult } from '../../services/ai'
import './chart.css'

type Row = QueryResult['data'][number]
const palette = ['#3475df', '#159f91', '#8561d8', '#e46b52', '#249ccb', '#cd5898', '#629c46', '#d48b20']
const medals = ['#dd8b12', '#6983a6', '#ca6940']
const dimensions = ['学习投入度', '知识掌握度', '任务完成度', '考试表现力', '学习持续性', '综合素养']
const types = {
  horizontal: '条形图', bar: '柱状图', dot: '棒棒糖图', line: '折线图', area: '面积图',
  pie: '环形图', rose: '玫瑰图', radar: '雷达图', gauge: '仪表盘',
}
type Mode = keyof typeof types
const numeric = (v: Row[string]) => typeof v === 'number' && Number.isFinite(v) ? v : null

export function chartData({ data, chart_config: config, filters, id }: QueryResult, range = '') {
  if (!config || !data.length) return null
  const sample = data[0]
  const x = config.x_field || Object.keys(sample).find(k => typeof sample[k] === 'string') || ''
  const profile = config.type === 'radar'
  const key = profile ? '维度得分' : config.key
  const points = profile
    ? dimensions.filter(d => numeric(sample[d]) !== null).map(d =>
        ({ name: d, value: numeric(sample[d]), previous: null, row: sample }))
    : data.map((row, i) => ({
        name: (row.名次 ? String(row.名次).padStart(2, '0') + '  ' : '') + (row[x] || '记录 ' + (i + 1)),
        value: numeric(row[key]), previous: numeric(row.对照期), row,
      }))
  const valid = points.filter(p => p.value !== null)
  const compare = points.some(p => p.previous !== null)
  if (!valid.length && !compare) return null

  const modes: Mode[] = ['horizontal', 'bar']
  if (!compare) modes.push('dot')
  if (points.length > 1 && !profile) modes.push('line', 'area')
  // Only additive quantities have meaningful shares. Do not silently remove missing rows.
  if (!compare && ['积分', '总积分', '学习分钟', '完成篇数', '人数', '有效秒数', '逾期项'].includes(key) && valid.length === points.length &&
      valid.every(p => p.value! >= 0) && valid.filter(p => p.value! > 0).length >= 2) {
    modes.push('pie', 'rose')
  }
  if (profile && points.length === dimensions.length) modes.unshift('radar')
  if (!compare && points.length === 1 && (key.endsWith('%') || config.type === 'gauge')) modes.unshift('gauge')
  const preferred = config.type as Mode
  const initial = modes.includes(preferred) && modes[0] !== 'gauge' ? preferred : modes[0]
  const scope = config.title || (profile ? String(sample[x]) : filters?.[0])
  const caption = [scope, range,
    profile && points.length < dimensions.length ? '仅显示有数据的维度' : ''].filter(Boolean).join('  ·  ')
  return { points, compare, key, modes, initial, caption, id, max: config.max || 100, ranked: !!sample.名次 }
}

type Plot = NonNullable<ReturnType<typeof chartData>>

function gradient(color: string, horizontal = false, fade = false) {
  return { type: 'linear', x: 0, y: 0, x2: horizontal ? 1 : 0, y2: horizontal ? 0 : 1,
    colorStops: [{ offset: 0, color: color + (fade ? '66' : 'ff') }, { offset: 1, color: color + (fade ? '03' : 'ab') }] }
}

function buildChart({ points, key, compare, ranked, caption, max }: Plot, mode: Mode) {
  const names = points.map(p => p.name)
  const values = points.map(p => p.value)
  const colors = palette
  const color = (i: number) => {
    if (!ranked) return palette[i % palette.length]
    const rank = Number(points[i].row.名次)
    return medals[rank - 1] ?? palette[(rank - 4) % palette.length]
  }
  const unit = key.endsWith('%') ? '%' : ({
    积分: '分', 人均积分: '分', 总积分: '分', 学习分钟: '分钟', 完成篇数: '篇', 人数: '人', 有效秒数: '秒',
  } as Record<string, string>)[key] || ''
  const circular = mode === 'pie' || mode === 'rose'
  const base = {
    color: colors,
    animationDuration: 420,
    textStyle: { fontFamily: 'Microsoft YaHei, sans-serif', color: '#52647c' },
    title: { text: key.replace('%', '') + (circular ? '占比' : ''), subtext: caption, left: 4, top: 6,
      textStyle: { fontSize: 17, color: '#162f50' }, subtextStyle: { color: '#62768d' } },
    tooltip: { renderMode: 'richText', confine: true },
  }
  if (mode === 'radar') return {
    ...base, radar: { center: ['50%', '57%'], radius: '64%', splitNumber: 4,
      splitArea: { areaStyle: { color: ['#fafcff', '#eff5ff'] } },
      indicator: names.map(name => ({ name, max: 100 })) },
    series: [{ type: 'radar', data: [{ name: key, value: values }], symbol: 'diamond', symbolSize: 9,
      lineStyle: { width: 3 }, areaStyle: { color: gradient(palette[0], false, true) } }],
  }
  if (mode === 'gauge') return {
    ...base, series: [{ type: 'gauge', max, center: ['50%', '59%'], radius: '72%',
      startAngle: 210, endAngle: -30, axisLine: { lineStyle: { width: 17, color: [[1, '#eaf0fa']] } },
      progress: { show: true, roundCap: true, width: 17, itemStyle: { color: palette[1] } },
      pointer: { show: false }, axisTick: { show: false }, splitLine: { show: false },
      axisLabel: { distance: 22 }, detail: { formatter: '{value}' + unit, offsetCenter: [0, '0%'] },
      title: { offsetCenter: [0, '38%'] }, data: [{ name: names[0], value: values[0] }] }],
  }
  if (circular) {
    const total = values.reduce<number>((sum, v) => sum + (v ?? 0), 0)
    return { ...base, tooltip: { ...base.tooltip, formatter: '{b}   {c}' + unit + '  ({d}%)' },
      graphic: { type: 'text', left: 'center', top: '51%', silent: true,
        style: { text: total.toLocaleString() + '\n图中合计', font: 'bold 15px Microsoft YaHei',
          lineHeight: 23, textAlign: 'center', fill: '#244269' } },
      series: [{ type: 'pie', name: key, radius: ['31%', '68%'], center: ['50%', '56%'],
        roseType: mode === 'rose' ? 'radius' : false, minShowLabelAngle: 2,
        itemStyle: { borderColor: '#fff', borderWidth: 3, borderRadius: 6 },
        label: { formatter: '{b}  {d}%', overflow: 'truncate', width: 135 },
        data: points.map((p, i) => ({ name: p.name, value: p.value,
          itemStyle: { color: color(i) }, label: { show: !!p.value } })) }],
    }
  }
  const dot = mode === 'dot'
  const horizontal = mode === 'horizontal' || dot
  const line = mode === 'area' || mode === 'line'
  const category = {
    type: 'category', data: names, inverse: horizontal, axisTick: { show: false },
    axisLine: { show: !horizontal, lineStyle: { color: '#dee6f0' } },
    axisLabel: { color: '#344960', margin: 14, interval: horizontal ? 0 : 'auto',
      rotate: !horizontal && names.length > 5 ? 30 : 0, width: horizontal ? 132 : 92, overflow: 'truncate' },
  }
  const value = { type: 'value', splitNumber: 5, max: unit === '%' ? 100 : undefined,
    axisLabel: { formatter: '{value}' + unit, hideOverlap: true },
    splitLine: { lineStyle: { type: 'dashed', color: '#e2e9f3' } } }
  const series = (compare ? [key, '对照期'] : [key]).map((name, index) => {
    const data = index ? points.map(p => p.previous) : values
    const label = { show: !compare && (horizontal || names.length <= 10), position: horizontal ? 'right' : 'top',
      distance: dot ? 14 : 8, fontWeight: 600, color: '#304666', formatter: '{c}' + unit }
    if (line) return {
      type: 'line', name, data, symbol: index ? 'diamond' : 'circle', symbolSize: index ? 11 : 8,
      lineStyle: { width: 3, type: index ? 'dashed' : 'solid' }, itemStyle: { color: palette[index] },
      areaStyle: mode === 'area' ? { color: gradient(palette[index], false, true) } : undefined,
      label, labelLayout: { hideOverlap: true },
    }
    return {
      type: 'bar', name, barMaxWidth: dot ? 4 : horizontal ? 18 : 38,
      showBackground: !compare && !dot, backgroundStyle: { color: '#f2f6fb', borderRadius: 10 },
      label, labelLayout: { hideOverlap: true },
      data: data.map((v, i) => ({
        value: v, itemStyle: { borderRadius: 8, color: gradient(compare ? palette[index] : color(i), horizontal) },
      })),
    }
  })
  const markers = dot ? [{ type: 'pictorialBar', silent: false, symbolPosition: 'end',
    symbolSize: 14, z: 4, tooltip: { show: false },
    data: points.map((p, i) => ({ value: p.value, symbol: ['circle', 'diamond', 'roundRect'][i % 3],
      itemStyle: { color: color(i), borderWidth: 2, borderColor: '#fff' } })) }] : []
  return { ...base,
    tooltip: { ...base.tooltip, trigger: 'axis', axisPointer: { type: line ? 'line' : 'shadow' } },
    legend: compare ? { top: 60, left: 5, itemGap: 24 } : undefined,
    grid: { containLabel: true, top: compare ? 108 : 84, bottom: 14, left: 10, right: horizontal ? 96 : 30 },
    xAxis: horizontal ? value : category, yAxis: horizontal ? category : value,
    series: [...series, ...markers],
  }
}

export function QueryChart({ plot, onDetail }: { plot: Plot; onDetail: (row: Row) => void }) {
  const chart = useRef<ReactECharts>(null)
  const [selectedMode, setMode] = useState(plot.initial)
  const mode = plot.modes.includes(selectedMode) ? selectedMode : plot.initial
  const horizontal = mode === 'horizontal' || mode === 'dot'
  const height = horizontal ? Math.max(300, plot.points.length * 44 + (plot.compare ? 150 : 120)) : 400

  function save() {
    const instance = chart.current?.getEchartsInstance()
    if (!instance) return
    const link = document.createElement('a')
    link.href = instance.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#fff' })
    link.download = plot.key + (plot.ranked ? '-名次' + plot.points[0].row.名次 + '等' : '') + '-' + types[mode] + '-' + plot.id + '.png'
    link.click()
  }

  return (
    <section className="ai-answer query-chart">
      <div className="query-chart-tools">
        <div className="ai-block-head"><BarChartOutlined />数据图表</div>
        <div className="query-chart-modes" role="group" aria-label="切换图表类型">
          {plot.modes.map(m => <button type="button" key={m} aria-pressed={mode === m}
            onClick={() => setMode(m)}>{types[m]}</button>)}
        </div>
        <Button icon={<DownloadOutlined />} onClick={save}>保存 PNG</Button>
      </div>
      <ReactECharts ref={chart} option={buildChart(plot, mode)} style={{ height }} notMerge
        onEvents={{ click: ({ dataIndex }: { dataIndex: number }) => {
          const point = plot.points[dataIndex]
          if (point) onDetail(point.row)
        } }} />
      <div className="query-chart-note">
        {mode === 'rose' || mode === 'pie' ? '占比按图中数据合计计算，零值不占扇区。' : ''}
        {plot.ranked && (mode === 'line' || mode === 'area') ? '横轴显示原榜名次。' : ''}
        点击图中数据查看明细 · PNG 保存当前页
      </div>
    </section>
  )
}
