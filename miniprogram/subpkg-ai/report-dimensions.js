const { request } = require('../services/request')
const store = require('../stores/userStore')

const EXAM = '考试表现力'
function isExam(item) {
  return item && [EXAM, 'exam_performance'].includes(item.name || item.dimension || item.category)
}

function examCount(report) {
  const ev = report.evidence || {}
  const detail = (ev.details || []).find(isExam)
  for (const value of [ev.exam_count, report.exam_count, detail && detail.count]) {
    if (value != null && value !== '' && Number.isInteger(Number(value)) && Number(value) >= 0) return Number(value)
  }
  return null
}

function withoutExam(dims) {
  if (!dims) return dims
  if (Array.isArray(dims)) return dims.filter(d => !isExam(d))
  const copy = { ...dims }
  delete copy[EXAM]
  delete copy.exam_performance
  return copy
}

// 只修正视图，不覆盖存档、历史综合分或权重。
function displayReport(report) {
  const ev = report.evidence || {}
  const knowledge = (ev.details || []).find(d => d.name === '知识掌握度')
  if (knowledge && (knowledge.score == null || knowledge.count === 0) || report.knowledgeUnverified) {
    const dims = report.dimensions
    report = { ...report, dimensions: Array.isArray(dims)
      ? dims.filter(d => d.name !== '知识掌握度')
      : { ...dims, 知识掌握度: null } }
  }
  if (!ev.details && /主动性|自觉性|高度重视|学习习惯|组织内仅|大部分课程/.test(report.comments || '')) {
    report = { ...report, comments: '历史报告未保存完整评分依据，请结合原始记录查看。', suggestions: [], weak_areas: [] }
  }
  if (examCount(report) !== 0 && !report.examUnverified) return report
  const result = { ...report }
  for (const key of ['dimensions', 'details', 'scores']) {
    if (report[key]) result[key] = withoutExam(report[key])
  }
  if (report.evidence && report.evidence.details) {
    result.evidence = { ...report.evidence, details: withoutExam(report.evidence.details) }
  }
  if (typeof report.comments === 'string' && !report.examUnverified) {
    result.comments = report.comments.replace(/考试表现(?:力|维度)?(?:得分|分数)(?:为|是)?(?:零|0(?:\.0+)?)分?(?=[，。；！？\s]|$)/g,
      '本期无有效正式考试成绩，不评价考试表现')
  }
  return result
}

function timestamp(value) {
  if (!value) return NaN
  const iso = String(value).replace(' ', 'T')
  return Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + 'Z')
}

async function eachPage(path, visit, generation) {
  for (let page = 1; ; page++) {
    if (store.generation !== generation) throw new Error('账号已切换')
    const res = await request({ url: path, method: 'GET', data: {page, page_size: 50}, quiet: true })
    const rows = res.items || res.data || res
    if (!Array.isArray(rows)) throw new Error('无法核实考试记录')
    rows.forEach(visit)
    if (!rows.length || (res.total != null ? page * (res.page_size || 50) >= res.total : rows.length < 50)) break
  }
}

// 旧版历史接口只有维度分。只认报告生成前、周期内、已提交并有成绩的正式考试。
// 多份历史报告共用一轮查询，不靠总分、题目名称或评语猜测是否考过。
async function prepareReports(reports) {
  const legacy = reports.filter(r => {
    if (examCount(r) !== null) return false
    if (r.period_start && r.dimensions && r.dimensions.知识掌握度 === 0) return true
    const dims = r.dimensions || r.details || r.scores || {}
    return Array.isArray(dims) ? dims.some(isExam) : dims[EXAM] != null || dims.exam_performance != null
  })
  if (!legacy.length) return reports.map(displayReport)
  const generation = store.generation
  const results = [], types = new Map()
  let verified = true
  try {
    await eachPage('/tests/results/my', r => {
      if (!r.test_id || !r.submit_time || r.total_score == null || !(r.max_score > 0) ||
          !['submitted', 'graded'].includes(r.status)) return
      const time = timestamp(r.submit_time)
      if (Number.isFinite(time)) results.push({id:r.test_id, time, type:r.test_type})
    }, generation)
    if (results.some(r => !r.type)) {
      await eachPage('/tests/my/list', test => types.set(test.id, test.test_type), generation)
    }
  } catch (e) {
    verified = false
  }
  if (generation !== store.generation) throw new Error('账号已切换')
  const checked = new Map()
  for (const r of legacy) {
    const start = Date.parse(r.period_start + 'T00:00:00+08:00')
    const end = Date.parse(r.period_end + 'T00:00:00+08:00') + 86400000
    const created = timestamp(r.evaluation_date || r.created_at)
    const cutoff = created % 1000 === 0 ? created + 999 : created
    const attempts = results.filter(t => t.time >= start && t.time < end && t.time <= cutoff)
    const formal = attempts.filter(t => (t.type || types.get(t.id)) === 'formal_exam')
    const uncertain = !verified || !Number.isFinite(start + end + created) ||
      attempts.some(t => !t.type && !types.has(t.id))
    const knowledgeUnverified = r.dimensions && r.dimensions.知识掌握度 === 0 &&
      !attempts.some(t => (t.type || types.get(t.id)) === 'practice')
    checked.set(r, !formal.length && uncertain ? {...r, knowledgeUnverified, examUnverified:true} :
      {...r, knowledgeUnverified, exam_count:new Set(formal.map(t => t.id)).size})
  }
  return reports.map(r => displayReport(checked.get(r) || r))
}

module.exports = { displayReport, prepareReports, examCount }
