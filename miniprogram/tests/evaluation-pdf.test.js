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

test('修订补学作为独立章节导出，历史报告不补推数据', async () => {
  const canvas = fakeCanvas()
  const transferLines = ['完成初测 1 组，通过 0 组。']
  await buildReportPdf({...view, transferLines},canvas,()=>jpg)
  assert.ok(canvas.labels.includes('本期修订补学 · 迁移诊断'))
  assert.ok(canvas.labels.includes(transferLines[0]))
  const legacy = fakeCanvas()
  await buildReportPdf(view, legacy, ()=>jpg)
  assert.ok(!legacy.labels.includes('本期修订补学 · 迁移诊断'))
})

test('各页使用内嵌图像，无外部字体依赖，二进制流与交叉引用完整', async () => {
  const data = await buildReportPdf(view, fakeCanvas(), () => jpg)
  const pdf = Buffer.from(data).toString('latin1')
  assert.ok(pdf.startsWith('%PDF-') && pdf.endsWith('%%EOF\n'))
  assert.match(pdf, /\/Count 1 /)
  assert.doesNotMatch(pdf, /STSong|\/Font/)
  assert.equal(pdf.match(/\/DCTDecode/g).length, 1)
  assert.ok(Buffer.from(data).includes(Buffer.from(jpg)))
  const xref = Number(pdf.match(/startxref\n(\d+)/)[1])
  assert.equal(pdf.slice(xref, xref + 4), 'xref')
  const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n /gm)]
  assert.equal(offsets.length, 5)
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
  assert.equal(result.removed, 1)
  assert.match(result.opened, /\.pdf$/)
  assert.equal(result.path, result.opened)
})

test('拒绝授权、报告不存在或切换账号时禁止写文件', async () => {
  for (const result of [await simulate(403, []), await simulate(200, []), await simulate(200, [view.evaluation], true)]) {
    assert.equal(result.opened, undefined)
    assert.equal(result.path, undefined)
  }
})

test('大样本分类摘要、时长、缺项与两页上限', async () => {
  const {duration, summarizeSources} = require('../subpkg-ai/evaluation/report-pdf')
  assert.equal(duration(1014),'16 分 54 秒')
  const sources = Array(47).fill('2026-12-18 学习《内容 #27》 1014 秒').concat('任务 #12 每日阅读','2026-12-18 完成《阅读》 · 记录 #106')
  const summary = summarizeSources(sources)
  assert.equal(summary.length,6)
  assert.match(summary[0],/学习 47 条/)
  assert.doesNotMatch(summary.join(''),/#/)
  const canvas = fakeCanvas()
  const pdf = await buildReportPdf({...view, evaluation:{evidence:{sources}},
    details:view.dimensions.map(d=>({...d,score:d.percent,weight:15,effective_weight:20,contribution:10,status:'可评估'})),
    suggestions:Array.from({length:6},(_,i)=>i+'建议'.repeat(100)),weak:['甲','乙','丙']},canvas,()=>jpg)
  assert.match(Buffer.from(pdf).toString('latin1'), /\/Count 2 /)
})

test('进入默认七天，快速切换时晚返回的三十天报告不能覆盖九十天', async () => {
  const api = require('../services/api')
  const target = {...page,data:{...page.data},setData(v){Object.assign(this.data,v)}}
  let delayed
  const days=[]
  api.loadEvaluation = async ({start_date,end_date}) => {
    const n = 1+(Date.parse(end_date)-Date.parse(start_date))/86400000
    days.push(n)
    if(n===30) await new Promise(resolve=>{delayed=resolve})
    return {id:n,period_start:start_date,period_end:end_date,dimensions:{},composite_score:n}
  }
  api.getEvaluationHistory=async()=>({evaluations:[]})
  await target.loadLatestEvaluation()
  assert.equal(target.data.totalScore,7)
  const pending=target.chooseRange({detail:{value:'1'}})
  await target.chooseRange({detail:{value:'2'}})
  delayed()
  await pending
  assert.deepEqual(days,[7,30,90])
  assert.equal(target.data.totalScore,90)
})
