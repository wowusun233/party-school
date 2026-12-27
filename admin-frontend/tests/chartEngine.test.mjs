import assert from 'node:assert/strict'
import test from 'node:test'
import { SVGRenderer } from 'echarts/renderers'
import { echarts } from '../src/components/chartEngine.ts'

// Node 没有浏览器画布，测试时额外注册 ECharts 的服务端渲染器。
echarts.use(SVGRenderer)

function render(option, interact, dom = null) {
  const chart = echarts.init(dom, null, { renderer: 'svg', ssr: true, width: 640, height: 360 })
  try {
    chart.setOption({ animation: false, ...option })
    assert.match(chart.renderToSVGString(), /<path\b/)
    interact?.(chart)
    const result = chart.getOption()
    assert.deepEqual(result.series.map(s => s.type), option.series.map(s => s.type))
    return result
  } finally {
    chart.dispose()
  }
}

test('统计图表为读屏软件提供图片角色和数据说明', () => {
  const attrs = new Map()
  const dom = { setAttribute: (name, value) => attrs.set(name, value) }
  render({
    aria: { enabled: true },
    xAxis: { type: 'category', data: ['周一', '周二'] }, yAxis: { type: 'value' },
    series: [{ type: 'line', name: '活跃学员', data: [12, 35] }],
  }, undefined, dom)
  assert.equal(attrs.get('role'), 'img')
  assert.match(attrs.get('aria-label'), /活跃学员.*12.*35/)
})

test('仪表盘与统计页支持滚动条、图例、提示、柱形与折线', () => {
  const options = render({
    grid: {}, xAxis: { type: 'category', data: ['甲', '乙'] }, yAxis: { type: 'value' },
    dataZoom: [{ type: 'slider' }], legend: { type: 'scroll' }, tooltip: { trigger: 'axis' },
    series: [{ type: 'bar', data: [2, 3] }, { type: 'line', data: [4, 5] }],
  }, chart => chart.dispatchAction({ type: 'dataZoom', start: 10, end: 90 }))
  assert.equal(options.dataZoom[0].type, 'slider')
  assert.equal(options.dataZoom[0].start, 10)
  assert.equal(options.dataZoom[0].end, 90)
  assert.equal(options.legend[0].type, 'scroll')
  assert.equal(options.tooltip[0].trigger, 'axis')
})

test('助手图表仍能渲染热力、棒棒糖、雷达、仪表和环形图', () => {
  const axes = { xAxis: { type: 'category', data: ['甲'] }, yAxis: { type: 'category', data: ['乙'] } }
  const heatmap = render({ ...axes, visualMap: { min: 0, max: 10 },
    series: [{ type: 'heatmap', data: [[0, 0, 5]] }] })
  assert.deepEqual(heatmap.visualMap[0].range, [0, 10])
  render({ ...axes, xAxis: { type: 'value' }, series: [{ type: 'pictorialBar', data: [5] }] })
  render({ radar: { indicator: ['甲', '乙', '丙'].map(name => ({ name, max: 10 })) },
    series: [{ type: 'radar', data: [[1, 2, 3]] }] })
  render({ series: [{ type: 'gauge', data: [80] }] })
  const ring = render({ title: { text: '学习' }, graphic: { type: 'text', style: { text: '合计' } },
    series: [{ type: 'pie', radius: ['31%', '68%'], data: [1, 2] }] })
  assert.equal(ring.title[0].text, '学习')
  assert.equal(ring.graphic[0].elements[0].style.text, '合计')
})
