const test = require('node:test')
const assert = require('node:assert/strict')
const { buildReportPdf } = require('../subpkg-ai/evaluation/report-pdf')
const view = {
  evaluation: { id: 12, evidence: { sources: Array.from({ length: 70 }, (_, i) => '学习记录 ' + i) } },
  period: '2026-12-01 至 2026-12-07', totalScore: 0, scoreLevel: '待提升',
  dimensions: ['学习投入度','知识掌握度','任务完成度','考试表现力','学习持续性','综合素养']
    .map((name, i) => ({name, percent: i * 10})),
  comments: ['测试评语'], suggestions: ['分段学习'], details: [], basis: ['评估依据']
}

// 模拟画布以验证绘制指令与二进制封装，不依赖测试机安装图形库。
function fakeCanvas() {
  const labels = [], points = []
  const ctx = {
    scale() {}, fillRect() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
    fill() {}, stroke() {}, arc(x, y) { points.push([x, y]) },
    fillText(value) { labels.push(value) }, measureText() { return {width: 11} }
  }
  return {getContext: () => ctx, labels, points}
}
const jpg = Uint8Array.from([255,216,0,10,200,255,217]).buffer

test('中文、真实零分、6/5维雷达图及不足3维的降级', async () => {
  for (const n of [6, 5, 2, 0]) {
    const canvas = fakeCanvas()
    await buildReportPdf({...view,dimensions:view.dimensions.slice(0,n)},canvas,()=>jpg)
    assert.equal(canvas.points.length, n < 3 ? 0 : n)
    assert.ok(canvas.labels.includes('测试评语'))
    assert.equal(canvas.labels.includes('综合素养'), n === 6)
    if (n) assert.ok(canvas.labels.includes('0 分'))
    if (n >= 3) assert.deepEqual(canvas.points[0], [162,240])
  }
})

test('各页使用内嵌图像，无外部字体依赖，二进制流与交叉引用完整', async () => {
  const data = await buildReportPdf(view, fakeCanvas(), () => jpg)
  const pdf = Buffer.from(data).toString('latin1')
  assert.ok(pdf.startsWith('%PDF-') && pdf.endsWith('%%EOF\n'))
  assert.match(pdf, /\/Count 3 /)
  assert.doesNotMatch(pdf, /STSong|\/Font/)
  assert.equal(pdf.match(/\/DCTDecode/g).length, 3)
  assert.ok(Buffer.from(data).includes(Buffer.from(jpg)))
  const xref = Number(pdf.match(/startxref\n(\d+)/)[1])
  assert.equal(pdf.slice(xref, xref + 4), 'xref')
  const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n /gm)]
  assert.equal(offsets.length, 11)
  offsets.forEach(([_, pos], i) => assert.ok(pdf.slice(Number(pos)).startsWith((i + 1) + ' 0 obj')))
  await assert.rejects(buildReportPdf(view, fakeCanvas(), () => new ArrayBuffer(0)), /生成失败/)
})

let page
global.Page = p => { page = p }
global.Behavior = b => b
global.getApp = () => ({globalData:{}})
global.wx = {getStorageSync: () => 'test'}
require('../subpkg-ai/evaluation/index')
const store = require('../stores/userStore')

async function simulate(statusCode, records, switchAccount = false) {
  const events = {removed:0}
  const fs = {
    writeFile({ data, filePath, success }) { events.data = data; events.path = filePath; success() },
    readFile({ success, complete }) { success({data:jpg}); complete() },
    unlink() { events.removed++ }
  }
  global.wx = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getStorageSync: () => 'test', getFileSystemManager: () => fs,
    showLoading() {}, hideLoading() { events.done = true },
    showToast({title}) { events.error = title },
    createSelectorQuery: () => ({
      select() { return this }, fields() { return this },
      exec(cb) { cb([{node:fakeCanvas()}]) }
    }),
    canvasToTempFilePath(options) {
      assert.equal(options.fileType, 'jpg')
      assert.equal(options.destWidth, 1785)
      options.success({tempFilePath:'temp.jpg'})
    },
    request(options) {
      assert.match(options.url, /\/ai\/evaluation\/history$/)
      assert.equal(options.header.Authorization,'Bearer test')
      if (switchAccount) store.generation++
      options.success({statusCode, data: {evaluations:records}})
    },
    openDocument({filePath, success}) { events.opened = filePath; success() }
  }
  await page.exportReport.call({data:view, _reportGeneration:store.generation})
  assert.ok(events.done)
  return events
}

test('验证归属后导出当前报告并清理每页临时文件', async () => {
  const result = await simulate(200, [view.evaluation])
  assert.ok(Buffer.from(result.data).includes(Buffer.from('/Subtype /Image')))
  assert.equal(result.removed, 3)
  assert.match(result.opened, /\.pdf$/)
  assert.equal(result.path, result.opened)
})

test('拒绝授权、报告不存在或切换账号时禁止写文件', async () => {
  for (const result of [await simulate(403, []), await simulate(200, []), await simulate(200, [view.evaluation], true)]) {
    assert.equal(result.opened, undefined)
    assert.equal(result.path, undefined)
  }
})
