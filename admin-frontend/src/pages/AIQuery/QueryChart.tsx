import { useRef, useState, useEffect } from 'react'
import { Button, Tooltip } from 'antd'
import { DownloadOutlined, BarChartOutlined } from '@ant-design/icons'
import ReactECharts from '../../components/ReactECharts'
import type { QueryResult } from '../../services/ai'
import './chart.css'

type Row = QueryResult['data'][number]
const palette = ['#3475df', '#159f91', '#8561d8', '#e46b52', '#249ccb', '#cd5898', '#629c46', '#d48b20']
const medals = ['#dd8b12', '#6983a6', '#ca6940']
const dimensions = ['学习投入度', '知识掌握度', '任务完成度', '考试表现力', '学习持续性', '综合素养']
const types = {
  horizontal: '条形图', bar: '柱状图', dot: '棒棒糖图', line: '折线图', area: '面积图',
  grouped: '分组柱状图', stacked: '堆叠柱状图', heatmap: '热力图', ring: '环形图', pie: '饼图', rose: '玫瑰图', radar: '雷达图', gauge: '仪表盘',
}
type Mode = keyof typeof types
const numeric = (v: Row[string]) => typeof v === 'number' && Number.isFinite(v) ? v : null

export function duration(v: number) {
  const t = Math.round(Math.abs(v))
  return (v < 0 ? '−' : '') + [Math.floor(t/3600), Math.floor(t/60)%60, t%60]
    .map((n,i) => n ? n + ['小时','分','秒'][i] : '').join('') || '0秒'
}

export function chartData({ data, chart_config: config, filters, id }: QueryResult, range = '') {
  if (!config || !data.length) return null
  const sample = data[0]
  const x = config.x_field || Object.keys(sample).find(k => typeof sample[k] === 'string') || ''
  const profile = config.profile || config.type === 'radar'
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

  const heat = sample.时段 != null && sample.日期 != null
  const modes: Mode[] = heat ? ['heatmap'] : ['horizontal', 'bar']
  if (compare) modes.unshift('grouped')
  if (!compare && sample.待完成 != null) modes.push('stacked')
  if (!compare && !heat && !config.temporal) modes.push('dot')
  if (points.length > 1 && !profile && !heat && (config.temporal || !config.allowed)) modes.push('line', 'area')
  // Only additive quantities have meaningful shares. Do not silently remove missing rows.
  if (!heat && !config.temporal && points.length <= 8 && !compare && ['参与学习','积分', '总积分', '学习分钟', '完成篇数', '人数', '有效秒数', '逾期项'].includes(key) && valid.length === points.length &&
      valid.every(p => p.value! >= 0) && valid.filter(p => p.value! > 0).length >= 2) {
    modes.push('pie', 'ring', 'rose')
  }
  if (profile && points.length >= 3) modes.unshift('radar')
  if (!compare && points.length === 1 && (key.endsWith('%') || config.type === 'gauge')) modes.unshift('gauge')
  if (config.temporal && points.length > 32 && !heat) modes.splice(modes.indexOf('horizontal'),1)
  const preferred = config.type as Mode
  const initial = modes.includes(preferred) ? preferred : modes[0]
  const disabled = [
    !modes.includes('pie') && '占比图需要 2 至 8 个完整、可相加的非负类别，至少两项为正。',
    !modes.includes('line') && '趋势图需要多个时间点。',
    !modes.includes('radar') && '雷达图需要同一对象的三个以上有效维度。',
    !modes.includes('gauge') && '仪表盘需要单项百分比。',
    !compare && '分组柱状图需要对照期数值。',
    !modes.includes('stacked') && '堆叠图需要互斥的任务状态统计。',
    !heat && '热力图需要星期和时段数据。',
  ].filter(Boolean).join(' ')
  const scope = config.title || (profile ? String(sample[x]) : filters?.[0])
  const caption = [scope, range,
    profile && points.length < dimensions.length ? '仅显示有数据的维度' : ''].filter(Boolean).join('  ·  ')
  return { points, compare, key, modes, initial, caption, disabled, id, max: config.max || 100, ranked: !!sample.名次 }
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
  const circular = ['pie','ring','rose'].includes(mode)
  const seconds = key.endsWith('有效秒数')
  const peak = Math.max(...points.flatMap(p => [p.value ?? 0, p.previous ?? 0]))
  const scale = peak >= 3600 ? 3600 : peak >= 60 ? 60 : 1
  const axisLabel = (v:number) => seconds ? +(v/scale).toFixed(2) + (scale===3600?'小时':scale===60?'分':'秒') : v + unit
  const fmt = (v:number | null) => v == null ? '暂无数据' : seconds ? duration(v) : v + unit
  const base = {
    color: colors,
    animationDuration: 420,
    textStyle: { fontFamily: 'SimSun, Microsoft YaHei, sans-serif', color: '#52647c' },
    title: { text: (seconds ? key.replace('有效秒数','学习时长') : key.replace('%', '')) + (circular ? '占比' : ''), subtext: caption, left: 4, top: 6,
      textStyle: { fontSize: 17, color: '#162f50' }, subtextStyle: { color: '#62768d' } },
    tooltip: { renderMode: 'richText', confine: true, valueFormatter: fmt },
  }
  if (mode === 'heatmap') {
    const days = Array.from(new Set(points.map(p=>String(p.row.日期))))
    const hours = Array.from({length:24},(_,i)=>String(i).padStart(2,'0')+':00')
    return {...base, grid:{top:80,left:54,right:22,bottom:78},
      tooltip:{...base.tooltip,formatter:({dataIndex:i}:{dataIndex:number})=>{
        const p=points[i]
        return p.row.日期+' '+p.row.时段+'  '+fmt(p.value)
      }},
      xAxis:{type:'category',data:hours}, yAxis:{type:'category',data:days,inverse:true},
      visualMap:{min:0,max:Math.max(peak,1),orient:'horizontal',left:'center',bottom:5,
        formatter:axisLabel,inRange:{color:['#eff6ff','#78bae9','#194e94']}},
      series:[{type:'heatmap',data:points.map(p=>[hours.indexOf(String(p.row.时段)),days.indexOf(String(p.row.日期)),p.value])}]}
  }
  if (mode === 'stacked') return {...base,legend:{top:60},grid:{top:105,bottom:55,containLabel:true},
    xAxis:{type:'category',data:names,axisLabel:{rotate:names.length>5?30:0}},yAxis:{type:'value',minInterval:1},
    tooltip:{...base.tooltip,trigger:'axis',valueFormatter:(v:number)=>v+'人次'},
    title:{...base.title,text:'学习任务状态（人次）'},
    series:['已完成','待完成','已逾期'].map((name,i)=>({name,type:'bar',stack:'tasks',barMaxWidth:48,
      itemStyle:{color:[palette[1],palette[0],palette[3]][i]},data:points.map(p=>p.row[name])}))}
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
    return { ...base, tooltip: { ...base.tooltip, formatter: ({name,value,percent}:{name:string;value:number;percent:number}) => name+'  '+fmt(value)+'  ('+percent+'%)' },
      graphic: mode === 'pie' ? undefined : { type: 'text', left: 'center', top: '51%', silent: true,
        style: { text: fmt(total) + '\n图中合计', font: 'bold 15px Microsoft YaHei',
          lineHeight: 23, textAlign: 'center', fill: '#244269' } },
      series: [{ type: 'pie', name: key, radius: [mode==='pie'?'0%':'31%', '68%'], center: ['50%', '56%'],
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
    axisLabel: { formatter: axisLabel, hideOverlap: true },
    splitLine: { lineStyle: { type: 'dashed', color: '#e2e9f3' } } }
  const series = (compare ? [key, '对照期'] : [key]).map((name, index) => {
    const data = index ? points.map(p => p.previous) : values
    const label = { show: !compare && (horizontal || names.length <= 10), position: horizontal ? 'right' : 'top',
      distance: dot ? 14 : 8, fontWeight: 600, color: '#304666', formatter: ({value}:{value:number})=>fmt(value) }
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
    grid: { containLabel: true, top: compare ? 108 : 84, bottom: 14, left: 10, right: horizontal ? 132 : 30 },
    xAxis: horizontal ? value : category, yAxis: horizontal ? category : value,
    series: [...series, ...markers],
  }
}

export function QueryChart({ plot, onDetail, exportPdf, capture }: {
  capture?: React.MutableRefObject<(() => string | undefined) | null>
  plot: Plot
  onDetail: (row: Row) => void
  exportPdf?: (png:string)=>void
}) {
  const chart = useRef<ReactECharts>(null)
  const [selectedMode, setMode] = useState(plot.initial)
  const mode = plot.modes.includes(selectedMode) ? selectedMode : plot.initial
  const horizontal = mode === 'horizontal' || mode === 'dot'
  const height = horizontal ? Math.min(1800, Math.max(300, plot.points.length * 44 + (plot.compare ? 150 : 120))) : 400

  function png() {
    const instance = chart.current?.getEchartsInstance()
    if (!instance) return
    const ratio = Math.min(1.5, 3000 / Math.max(instance.getWidth(),instance.getHeight()))
    return instance.getDataURL({ type: 'png', pixelRatio: ratio, backgroundColor: '#fff' })
  }

  useEffect(() => {
    if (!capture) return
    capture.current = png
    return () => { capture.current = null }
  }, [capture])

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
        {plot.disabled && <Tooltip title={plot.disabled}><Button size="small" type="link">可用图表说明</Button></Tooltip>}
        {mode !== plot.initial && <Button onClick={()=>setMode(plot.initial)}>恢复推荐</Button>}
        {exportPdf && <Button onClick={()=>{const image=png(); if(image) exportPdf(image)}}>导出当前图表 PDF</Button>}
        <Button icon={<DownloadOutlined />} onClick={save}>保存 PNG</Button>
      </div>
      <ReactECharts ref={chart} option={buildChart(plot, mode)} style={{ height }} notMerge
        onEvents={{ click: ({ dataIndex }: { dataIndex: number }) => {
          const point = plot.points[dataIndex]
          if (point) onDetail(point.row)
        } }} />
      <div className="query-chart-note">
        {mode === 'rose' || mode === 'pie' || mode === 'ring' ? '占比按图中数据合计计算，零值不占扇区。' : ''}
        {plot.ranked && (mode === 'line' || mode === 'area') ? '横轴显示原榜名次。' : ''}
        点击图中数据查看明细 · PNG 保存当前图表
      </div>
    </section>
  )
}
