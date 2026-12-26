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

test('导出历史报告时忽略旧的修订补学章节，保留评语和建议', async () => {
  const canvas = fakeCanvas()
  const transferLines = ['完成初测 1 组，通过 0 组。']
  await buildReportPdf({...view, transferLines},canvas,()=>jpg)
  assert.doesNotMatch(canvas.labels.join(''), /修订补学|迁移诊断|完成初测/)
  assert.ok(canvas.labels.includes('测试评语'))
  assert.match(canvas.labels.join(''), /分段学习/)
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

function render(evidence, comments = '样本不足。期间有效学习 30 分。') {
  const target = {...page, data: {...page.data}, setData(v) { Object.assign(this.data, v) }}
  target.renderEvaluation({composite_score: 30.1, evidence, comments})
  return target.data
}
const sample = (name, count, score = 0, weight = 10) =>
  ({name, count, score, weight, status: '样本不足', metrics: [], advice: '继续学习'})

test('近七天评估按计分维度合并活跃天数，首答按题计，朗读和 PDF 都能解释差额', async () => {
  const data = render({
    version: 2, sufficiency: '样本不足', seconds: 1800, active: 2, completed: 1, records: 2,
    practice_count: 0, exam_count: 0, details: [
      sample('学习投入度', 2, 24, 24), sample('知识掌握度', 3, 33, 31),
      sample('学习持续性', 2, 41, 5), sample('任务完成度', 1, 80, 0),
      sample('综合素养', 0, null, 40)
    ]
  })
  assert.equal(data.totalScore, 30.1)
  assert.equal(data.details[0].effective_weight, 40)
  assert.equal(data.headline, '本期活跃 2 天，累计学习 30 分钟。')
  assert.doesNotMatch([data.headline, data.speakParts[0].text, data.speakText, ...data.comments].join(''), /样本不足|仅供参考|还差|扣分/)
  assert.equal(data.showCriteria, false)
  assert.ok(data.details.every(d => d.status !== '样本不足'))
  const markup = require('node:fs').readFileSync(require.resolve('../subpkg-ai/evaluation/index.wxml'), 'utf8')
  assert.doesNotMatch(markup.slice(markup.indexOf('class="hero-card'), markup.indexOf('<!-- Radar Chart')), /sampleRows|sampleText|还差|样本不足/)
  assert.equal(data.sampleRows.length, 2)
  const canvas = fakeCanvas()
  await buildReportPdf(data, canvas, () => jpg)
  const p = {...page, data, setData(patch) { Object.assign(this.data, patch) }}
  p.toggleCriteria()
  assert.equal(data.showCriteria, true)
  for (const text of [data.speakParts[1].text, canvas.labels.join('')]) {
    assert.doesNotMatch(text, /样本不足/)
    assert.match(text, /学习投入度.*学习持续性.*活跃 2 天.*3 天.*还差 1 天/)
    assert.match(text, /今日复习.*同一天只算一次/)
    assert.match(text, /普通练习.*不增加活跃天数/)
    assert.match(text, /知识掌握度.*普通练习.*原题微测.*首答.*3 题.*5 题.*还差 2 题/)
    assert.equal((text.match(/还差 1 天/g) || []).length, 1)
  }
  p.toggleCriteria()
  assert.doesNotMatch(data.speakParts[1].text, /还差/)
})

test('评估依据只解释当前可见、有权重的项目，不恢复已隐藏的考试维度', () => {
  const data = render({version: 2, sufficiency: '数据较少', details: [
    {...sample('学习投入度', 3), status: '可评估'},
    {...sample('任务完成度', 0, null), status: '暂无数据'},
    {...sample('考试表现力', 0, null), status: '暂无数据'},
    {...sample('综合素养', 0, null, 0), status: '暂无数据'}
  ]}, '数据较少。')
  assert.doesNotMatch(data.headline, /数据较少|样本不足/)
  assert.match(data.sampleText, /任务完成度.*3 项.*本期未计分/)
  assert.doesNotMatch(data.sampleText, /综合素养|考试表现力/)
})

test('其余样本不足按任务、正式考试、综合素养各自的口径展示，零分仍计入', () => {
  const data = render({version: 2, details: [
    sample('任务完成度', 1), sample('考试表现力', 2), sample('综合素养', 1),
    {...sample('学习投入度', 3), status: '可评估'}
  ]})
  const text = data.sampleText
  assert.match(text, /任务完成度.*1 项.*还差 2 项/)
  assert.match(text, /考试表现力.*2 场.*还差 1 场/)
  assert.match(text, /综合素养.*1 项.*还差 2 项/)
  assert.doesNotMatch(text, /学习投入度/)
})

test('组织排名按可比较人数说明，不能把报告数、其他学员数或组织人数当作样本数', () => {
  const data = render({
    version: 2, sufficiency: '数据充分', evaluation_count: 6, comparable_count: 1, peer_count: 0,
    organization_note: '所在组织共有9名成员，本期有6名成员生成有效评估报告。可比较样本不足，暂不展示评估排名。'
  }, '数据充分。')
  assert.doesNotMatch(data.speakParts[0].text, /样本不足|仅供参考/)
  assert.match(data.basis.join(''), /排名.*1 人.*至少.*2 人.*不影响.*综合分/)
  const note = '同口径可比较3人（含本人），排名第2。'
  assert.ok(render({organization_note: note, comparable_count: 3}, '数据充分。').basis.includes(note))
  const legacy = render({organization_note: '可比较样本不足', evaluation_count: 6}, '数据充分。')
  assert.match(legacy.basis.join(''), /排名.*至少.*2 人/)
  assert.doesNotMatch(legacy.basis.join(''), /6 人/)
})

test('旧报告无明细、缺少首答数或评分版本变化时不猜测还差几题', () => {
  for (const evidence of [undefined, {practice_count: 3},
    {version: 2, details: [{name: '知识掌握度', status: '样本不足', score: 0, weight: 20}]},
    {version: 3, details: [sample('知识掌握度', 1)]}]) {
    const data = render(evidence)
    assert.doesNotMatch(data.headline, /样本不足|仅供参考|扣分/)
    assert.doesNotMatch(data.speakParts.map(p => p.text).join(''), /还差|undefined|NaN/)
  }
})

test('旧报告只有部分统计时 PDF 仍展示已有依据，不把缺失指标当成零', async () => {
  const data = render({seconds: 1800, practice_count: 3, sufficiency: '样本不足'})
  const canvas = fakeCanvas()
  await buildReportPdf(data, canvas, () => jpg)
  const text = canvas.labels.join('')
  assert.match(text, /30 分.*练习 3 次/)
  assert.doesNotMatch(text, /样本不足/)
  assert.doesNotMatch(text, /undefined|NaN|活跃 0 天|正式考试 0 次|还差/)
})

test('历史报告不再展示或朗读补学，评分明细紧跟建议段', () => {
  const target = {...page, data: {...page.data}, setData(v) { Object.assign(this.data, v) }}
  target.renderEvaluation({
    composite_score: 72,
    suggestions: ['分段学习'],
    evidence: {
      completed: 1, records: 1, practice_count: 0, exam_count: 0,
      transfer_diagnostic: {completed: 3, passed: 1, paraphrase: 2, condition: 1, retested: 1, retained: 0},
      details: [{name: '学习投入度', score: 72, weight: 20, metrics: ['已学习'], advice: '继续学习'}]
    }
  })
  const {totalScore, speakParts, transferLines} = target.data
  assert.equal(totalScore, 72)
  assert.equal(transferLines, undefined)
  assert.doesNotMatch(speakParts.map(p => p.text).join(''), /修订补学|初测|复测/)
  assert.match(speakParts[2].text, /分段学习/)
  assert.match(speakParts[3].text, /学习投入度72分/)
})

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
