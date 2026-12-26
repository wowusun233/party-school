const credentials = require('../../services/session-credentials')
const { askTutor, related, beijingTime } = require('../../utils/study-links')
const api = require('../../services/api')
const { displayReport, prepareReports, examCount } = require('../report-dimensions')
const userStore = require('../../stores/userStore')
const { buildReportPdf, cleanText, duration } = require('./report-pdf')
const { sampleNotes, organizationNote } = require('./sample-notes')
const speak = require('../../utils/speak-text')
const careModeUtil = require('../../utils/care-mode')

const hasScore = value => (typeof value === 'number' ||
  (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value))

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    evaluation: null,
    ranges: ['近7天','近30天','近90天','自定义'], range: 0,
    start: '', end: '', detail: '', showSources: false,
    loading: false,
    error: '',
    totalScore: 0,
    scoreAngle: 0,
    scoreColor: '#B4791F',
    scoreLevel: '',
    dimensions: [],
    comments: [],
    suggestions: [],
    isHistoryView: false,  // true when viewing a past evaluation
    speakParts: [],
    speakIndex: -1,
    speakText: ''
  },

  onShow() {
    careModeUtil.applyCare(this)
    if (this._account != null && this._account !== userStore.generation) {
      this._reportId = 0
      this._fromHistory = true
      this.setData({ evaluation: null, speakParts: [], speakText: '', radarImage: '', trendImage: '' })
    }
    if (this._fromHistory) {
      this._fromHistory = false
      this.loadLatestEvaluation()
    }
  },

  onLoad(options) {
    this._reportId = options && options.from === 'history' ? Number(options.id) : 0
    this.loadLatestEvaluation()
  },

  periodDates() {
    const {range,start,end} = this.data
    const day = n => new Date(Date.now()+8*3600000-n*86400000).toISOString().slice(0,10)
    if (range === 3) return start && end && start <= end && end <= day(0)
      ? {start_date:start, end_date:end} : null
    return {start_date:day([6,29,89][range]), end_date:day(0)}
  },

  async loadLatestEvaluation(force = false) {
    const request = this._request = (this._request || 0) + 1
    const dates = this.periodDates()
    if (!this._reportId && !dates) {
      this.setData({loading:false, evaluation:null, error:'请选择有效日期范围', speakParts:[], speakText:''})
      return
    }
    const owner = this._account = userStore.generation
    const current = () => !this._closed && owner === userStore.generation && request === this._request
    this._chartVersion = (this._chartVersion || 0) + 1
    this.setData({ loading:true, evaluation:null, speakParts:[], speakText:'', error:'', isHistoryView:!!this._reportId })
    try {
      const report = this._reportId ? null : await (force === true ? api.generateEvaluation : api.loadEvaluation)(dates)
      if (!current()) return
      if (!this._reportId && (!report || report.period_start !== dates.start_date || report.period_end !== dates.end_date))
        throw new Error('报告周期不匹配')
      const res = await api.getEvaluationHistory()
      if (!current()) return
      const rows = res.evaluations || []
      const index = this._reportId ? rows.findIndex(r => r.id === this._reportId) : 0
      if (!report && (index < 0 || !rows[index])) {
        this.setData({ evaluation: null, loading: false, speakParts: [],
          error: index < 0 ? '这份报告已删除，请返回历史列表' : '' })
        return
      }
      const subset = report ? [report, ...rows.filter(r => r.id < report.id &&
        (!r.period_start || Date.parse(r.period_end)-Date.parse(r.period_start) ===
          Date.parse(report.period_end)-Date.parse(report.period_start))).slice(0,5)] : rows.slice(index,index+6)
      const checked = await prepareReports(subset.slice(0, 2))
      if (current()) this.renderEvaluation(checked[0], checked.concat(subset.slice(2)))
    } catch (e) {
      if (current()) this.setData({ loading: false, error: '加载评估报告失败，请稍后重试' })
    }
  },

  renderEvaluation(evalData, reports = [evalData]) {
    evalData = displayReport(evalData)
    this._reportGeneration = userStore.generation
    const version = this._chartVersion = (this._chartVersion || 0) + 1
    const scoreOf = r => {
      const n = r.composite_score !== undefined ? r.composite_score : r.total_score != null ? r.total_score : r.score
      return hasScore(n) ? Math.max(0, Math.min(100, Number(n))) : null
    }
    const totalScore = scoreOf(evalData)
    const prev = reports[1] && displayReport(reports[1])
    const delta = prev ? Math.round((totalScore - scoreOf(prev)) * 10) / 10 : 0
    const missing = totalScore == null
    const comparison = missing || (prev && scoreOf(prev) == null) ? "暂无可比数据" : !prev ? '首次评估' : !delta ? '与上次持平' :
      '较上次' + (delta > 0 ? '提升 ' : '下降 ') + Math.abs(delta) + ' 分'
    const trend = reports.filter(r=>scoreOf(r) != null).reverse().map(r => ({
      id: r.id, date: beijingTime(r.evaluation_date).slice(5, 10), score: scoreOf(r)
    }))
    const evidence = evalData.evidence && {...evalData.evidence}
    if (evidence) {
      evidence.sources = (evidence.sources || []).map(cleanText)
      evalData = {...evalData, evidence}
    }
    const weak = evidence && evidence.weak ? evidence.weak :
      (evalData.weak_areas || []).map(w => typeof w === 'string' ? { category: w } : w).filter(w => w && w.category)
    const basis = []
    if (evidence && evidence.completed != null && evidence.records != null)
      basis.push('完成 ' + evidence.completed + ' / ' + evidence.records + ' 条学习记录，完成率 ' + (evidence.completion_rate == null ? '暂无数据' : evidence.completion_rate + '%'))
    if (evidence && evidence.practice_count != null)
      basis.push('练习 ' + evidence.practice_count + ' 次' + (evidence.practice_count && evidence.practice_average != null ? '，平均 ' + evidence.practice_average + ' 分' : ''))
    if (evidence && evidence.exam_count != null)
      basis.push('正式考试 ' + evidence.exam_count + ' 次' + (evidence.exam_count && evidence.exam_average != null ? '，平均 ' + evidence.exam_average + ' 分' : ''))
    if (evidence && evidence.mastered_count != null) basis.push('期间复习后掌握 ' + evidence.mastered_count + ' 项')
    if (evalData.examUnverified) basis.push('无法核实本期正式考试记录，暂不展示考试表现。')
    else if (examCount(evalData) === 0 && !evidence) basis.push('本期无有效正式考试成绩，不展示考试表现。')
    const period = evalData.period_start && evalData.period_end ? evalData.period_start + ' 至 ' + evalData.period_end : ''

    const dimensions = this.parseBarData(evalData.dimensions || evalData.details || evalData.scores || [])
    const comments = this.parseTextData(evalData.comments || evalData.overall_assessment || evalData.summary || '')
      .map(line => cleanText(line).replace(/^\s*(?:本期)?(?:样本不足|数据较少|数据充分)(?:[。！？]|，[^。]*。|$)\s*/, '')).filter(Boolean)
    const suggestions = this.parseListData(evalData.suggestions || evalData.recommendations || evalData.advice || [])

    // Calculate gauge angle (180 degrees max, from -180 to 0)
    const scoreAngle = Math.min((totalScore / 100) * 180, 180) - 180

    // Precompute colour + level here: WXML {{ }} cannot call page methods,
    // so binding {{getScoreColor(...)}} would render empty.
    const scoreColor = this.getScoreColor(totalScore)
    const scoreLevel = evidence && evidence.grade || (missing ? '暂无数据' : this.getScoreLevel(totalScore))
    const raw = evidence && evidence.details || []
    const sum = raw.reduce((n,d) => n + (d.score == null ? 0 : d.weight), 0)
    const details = raw.map(d => ({...d, status: d.status === '样本不足' ? '仅供参考' : d.status,
      effective_weight: d.effective_weight != null ? d.effective_weight : d.score == null || !sum ? 0 :
      Number((100*d.weight/sum).toFixed(2))}))
    if (evidence && evidence.organization_note) basis.push(organizationNote(evidence))
    if (details.length) {
      if (evidence.eligible_days != null) basis.push('注册后本期可评估 ' + evidence.eligible_days + ' 天')
      basis.push('本次参与评分 ' + details.filter(d => d.weight && d.score != null).length + ' 个维度')
      const comparisons = []
      if (evidence.best != null) comparisons.push('个人最高 ' + evidence.best)
      if (evidence.average != null) comparisons.push('历史均分 ' + evidence.average)
      if (evidence.peer_average != null) comparisons.push('同期同组织其他学员均分 ' +
        evidence.peer_average + '（' + evidence.peer_count + '人）')
      if (comparisons.length) basis.push(comparisons.join('，'))
    }

    const sorted = dimensions.filter(d => !details.length || details.some(item => item.name === d.name && item.weight && item.score != null)).sort((a, b) => b.percent - a.percent)
    const top = sorted[0], low = sorted[sorted.length - 1]
    const insight = !top ? '暂无可评分的维度' : sorted.length === 1 ? top.name + ' ' + top.percent + '分' : top.percent === low.percent ? '各维度得分一致' :
      '优势是' + top.name + '（' + top.percent + '分），建议优先提升' + low.name + '（' + low.percent + '分）。'
    const previous = prev ? this.parseBarData(prev.dimensions) : []
    const prevValues = dimensions.map(d => previous.find(v => v.name === d.name))
    this._prevValues = prevValues.every(Boolean) ? prevValues : []
    const activity = [
      evidence && evidence.active != null && '活跃 ' + evidence.active + ' 天',
      evidence && evidence.seconds != null && '累计学习 ' + duration(evidence.seconds).replace(' 分', ' 分钟')
    ].filter(Boolean)
    const headline = activity.length ? '本期' + activity.join('，') + '。' : insight
    const sampleRows = sampleNotes(evidence)
    const sampleText = sampleRows.map(row => row.name + '，' + row.text).join('\n')
    this._basisSpeech = [insight, ...basis, weak.length && '可以复习' + weak.map(w => w.category).join('、')].filter(Boolean).join('。')

    this.setData({
      evaluation: evalData, details, missing, detail:"", showSources:false,
      trendImage: '', radarImage: '', radarFailed: false, trendFailed: false,
      comparison, trend, weak, basis, period, insight, headline, sampleRows, sampleText, showCriteria: false,
      showPrevious: !!this._prevValues.length,
      displayDate: beijingTime(evalData.evaluation_date || evalData.created_at),
      totalScore,
      scoreAngle,
      scoreColor,
      scoreLevel,
      dimensions,
      radarTitle: dimensions.length >= 3
        ? ('零一二三四五六'[dimensions.length] || dimensions.length) + '维能力雷达图' : '评估依据',
      comments,
      suggestions,
      loading: false,
      // 缺数据的模块给空串，保持分数、雷达图、建议的高亮下标。
      speakParts: [
        { text: (missing ? '暂无综合分' : '综合评估' + totalScore + '分，等级' + scoreLevel) + '。' + comparison + '。' + headline },
        { text: this._basisSpeech },
        {
          text: suggestions.length > 0
            ? '改进建议：' + suggestions.map((s) => s.title || s.content || s).join('；') + '。'
            : ''
        },
        ...details.map(d=>({text:d.name + (d.score==null?'暂无数据':d.score+'分') + '，实际权重百分之' + d.effective_weight + '。' + (d.metrics || []).join('。') + '。' + (d.advice || '')}))
      ],
      // 关怀模式:播报文案(comments 是段落数组,join 成整段)
      speakText: missing ? '暂无综合分。' + comments.join('') : speak.evaluationText({
        totalScore,
        scoreLevel,
        comments: headline
      })
    }, () => {
      if (this._closed || version !== this._chartVersion) return
      if (dimensions.length >= 3) this.drawRadarChart(dimensions)
      if (trend.length > 1) this.drawTrend(trend)
    })
  },

  parseBarData(barData) {
    if (!barData) return []

    // Colour is precomputed per item: WXML cannot call page methods.
    // Handle dict format: {"学习投入度": 30, "知识掌握度": 20, ...}
    if (!Array.isArray(barData) && typeof barData === 'object') {
      return Object.keys(barData).filter(key => hasScore(barData[key])).map(key => {
        const percent = Math.max(0, Math.min(100, Math.round(Number(barData[key]) || 0)))
        return {
          name: key,
          score: barData[key] || 0,
          maxScore: 100,
          percent,
          color: this.getScoreColor(percent)
        }
      })
    }

    // Handle array format: [{name: "xx", score: 80}, ...]
    if (Array.isArray(barData)) {
      return barData.filter(item => item && [item.score, item.value, item.percent].some(hasScore)).map(item => {
        const score = Number([item.score, item.value, item.percent].find(hasScore))
        const maxScore = item.max_score || item.max || 100
        const percent = Math.max(0, Math.min(100, hasScore(item.percent) ? Number(item.percent) : Math.round(score / maxScore * 100)))
        return {
          name: item.name || item.dimension || item.category || '',
          score,
          maxScore,
          percent,
          color: this.getScoreColor(percent)
        }
      })
    }

    return []
  },

  parseTextData(textData) {
    if (!textData) return []
    if (Array.isArray(textData)) return textData
    if (typeof textData === 'string') {
      // Try to split into paragraphs
      return textData.split('\n').filter(s => s.trim())
    }
    return [String(textData)]
  },

  parseListData(listData) {
    if (!listData) return []
    if (Array.isArray(listData)) return listData
    if (typeof listData === 'string') {
      return listData.split('\n').filter(s => s.trim())
    }
    return [String(listData)]
  },

  getScoreColor(score) {
    if (score >= 80) return '#3F7A4F'
    if (score >= 60) return '#B4791F'
    return '#B4791F'
  },

  getScoreLevel(score) {
    if (score >= 90) return '优秀'
    if (score >= 80) return '良好'
    if (score >= 60) return '合格'
    return '待提升'
  },

  chooseRange(e) { this.setData({ range: Number(e.detail.value) }); return this.loadLatestEvaluation() },
  chooseDate(e) { this.setData({ [e.currentTarget.dataset.key]: e.detail.value }); return this.loadLatestEvaluation() },
  toggleDetail(e) {
    const name = e.currentTarget.dataset.name
    this.setData({detail:this.data.detail===name?'':name})
  },
  toggleSources() { this.setData({showSources:!this.data.showSources}) },
  toggleCriteria() {
    const showCriteria = !this.data.showCriteria
    const speakParts = this.data.speakParts.slice()
    speakParts[1] = { text: this._basisSpeech + (showCriteria ? '。' + this.data.sampleText : '') }
    this.setData({ showCriteria, speakParts })
  },
  onUnload() {
    this._closed = true
    if (this._pdfPath) wx.getFileSystemManager().unlink({ filePath: this._pdfPath, fail() {} })
  },

  async exportReport() {
    if (this._exporting) return
    const view = {...this.data}
    const report = view.evaluation
    const generation = this._reportGeneration
    const current = () => !this._closed && generation === userStore.generation && this.data.evaluation === report && credentials.getAccess()
    const notify = title => wx.showToast({ title, icon: 'none' })
    if (!current()) return notify('请登录后重新打开报告')
    if (!report || view.loading) return notify('请先加载评估报告')
    this._exporting = true
    wx.showLoading({ title: '正在导出报告', mask: true })
    let error
    try {
      // 用登录态核对报告归属。导出当前快照，避免旧版服务器的网页或缺少中文字体的 PDF。
      if (report.id) {
        const history = await api.getEvaluationHistory()
        if (!current()) return
        if (!(history.evaluations || []).some(row => row.id === report.id)) {
          throw new Error('报告已删除或无权访问，请刷新')
        }
      }
      const canvas = await new Promise((resolve, reject) => {
        wx.createSelectorQuery().select('#reportExport').fields({ node: true }).exec(rows => {
          if (rows && rows[0] && rows[0].node) resolve(rows[0].node)
          else reject(new Error('导出画布未加载，请重新打开报告'))
        })
      })
      const capture = node => new Promise((resolve, reject) => {
        if (!current()) return reject(new Error('导出已取消'))
        const fail = () => reject(new Error('报告页面生成失败，请重试'))
        wx.canvasToTempFilePath({
          canvas: node, fileType: 'jpg', quality: 0.96,
          x: 0, y: 0, width: node.width, height: node.height,
          destWidth: node.width, destHeight: node.height,
          success: ({ tempFilePath }) => {
            const files = wx.getFileSystemManager()
            files.readFile({
              filePath: tempFilePath,
              success: result => resolve(result.data), fail,
              complete: () => files.unlink({ filePath: tempFilePath, fail() {} })
            })
          },
          fail
        })
      })
      let data
      try {
        data = await buildReportPdf(view, canvas, capture)
      } finally {
        canvas.width = canvas.height = 1
      }
      if (!current()) return
      const filePath = this._pdfPath || (wx.env.USER_DATA_PATH + '/AI评估报告-' + Date.now() + '.pdf')
      const fs = wx.getFileSystemManager()
      await new Promise((resolve, reject) => fs.writeFile({
        filePath, data, success: resolve, fail: () => reject(new Error('报告保存失败，请检查可用空间'))
      }))
      if (!current()) {
        fs.unlink({ filePath, fail() {} })
        return
      }
      this._pdfPath = filePath
      await new Promise((resolve, reject) => wx.openDocument({
        filePath, fileType: 'pdf', showMenu: true, success: resolve,
        fail: () => reject(new Error('PDF 打开失败，请检查文档阅读器'))
      }))
    } catch (e) {
      error = e.message || '导出失败，请检查网络后重试'
    } finally {
      this._exporting = false
      wx.hideLoading()
      if (error && !this._closed) notify(error)
    }
  },
  onGenerateReport() {
    const dates = this.periodDates()
    if (!dates) return wx.showToast({title:'请选择有效日期范围',icon:'none'})
    wx.showModal({
      title: '生成评估报告',
      content: dates.start_date+' 至 '+dates.end_date+'（北京时间），确定生成评估报告吗？',
      success: async (res) => {
        if (res.confirm) {
          await this.loadLatestEvaluation(true)
        }
      }
    })
  },

  onImprove(e) {
    const name = e.currentTarget.dataset.name
    if (name === '知识掌握度' || name === '考试表现力') wx.navigateTo({url:'/subpkg-exam/test-taking/index?mode=practice'})
    else if (name === '学习持续性') wx.navigateTo({url:'/subpkg-learning/review/index'})
    else wx.switchTab({url:'/pages/learning/learning'})
  },

  onReview(e) {
    const topic = e.currentTarget.dataset.topic || ''
    wx.navigateTo({ url: '/subpkg-learning/review/index' + (topic ? '?tab=quiz&topic=' + encodeURIComponent(topic) : '') })
  },

  onRelated(e) { related(e.currentTarget.dataset.topic) },

  onExplain(e) {
    const d = this.data
    const task = e.currentTarget.dataset.plan
      ? '请制定可执行的七天学习计划，每天列出学习主题、时长和复习任务。'
      : '请解读这份评估，指出最应提升的两点和今天可以做的事。'
    askTutor({ reportId: d.evaluation.id, text: task + " 评估周期：" + d.period })
  },

  // 原生 canvas 在部分微信环境会浮到固定导航栏之上。画布始终位于屏幕外，
  // 页面内只滚动普通图片，迟到的回调不能覆盖新报告。
  publishChart(node, kind, version) {
    const current = () => !this._closed && version === this._chartVersion
    const fail = () => { if (current()) this.setData({ [kind + 'Failed']: true }) }
    if (!node || !wx.canvasToTempFilePath) return fail()
    wx.canvasToTempFilePath({
      canvas: node, fileType: 'png', destWidth: node.width, destHeight: node.height,
      success: ({tempFilePath}) => {
        if (current()) this.setData({ [kind + 'Image']: tempFilePath })
      },
      fail
    })
  },

  drawTrend(points) {
    const version = this._chartVersion
    wx.createSelectorQuery().select('#scoreTrend').fields({ node: true, size: true }).exec(res => {
      if (this._closed || version !== this._chartVersion) return
      if (!res[0] || !res[0].node) return this.publishChart(null, 'trend', version)
      const { node, width, height } = res[0]
      const dpr = wx.getSystemInfoSync().pixelRatio || 1
      node.width = width * dpr
      node.height = height * dpr
      const ctx = node.getContext('2d')
      ctx.scale(dpr, dpr)
      ctx.textAlign = 'center'
      ctx.font = '12px sans-serif'
      const xy = points.map((p, i) => [22 + i * (width - 44) / (points.length - 1),
        22 + (100 - p.score) / 100 * (height - 50)])
      ctx.strokeStyle = '#E9DFCF'
      for (let i = 0; i <= 2; i++) {
        const y = 22 + i * (height - 50) / 2
        ctx.beginPath(); ctx.moveTo(12, y); ctx.lineTo(width - 12, y); ctx.stroke()
      }
      ctx.beginPath()
      xy.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))
      ctx.strokeStyle = '#B83530'; ctx.lineWidth = 2; ctx.stroke()
      xy.forEach(([x, y], i) => {
        ctx.fillStyle = '#A32A29'
        ctx.beginPath(); ctx.arc(x, y, 3, 0, 2 * Math.PI); ctx.fill()
        ctx.fillText(String(points[i].score), x, y - 8)
        ctx.fillStyle = '#695943'
        ctx.fillText(points[i].date, x, height - 6)
      })
      this.publishChart(node, 'trend', version)
    })
  },

  drawRadarChart(dims) {
    const version = this._chartVersion
    const query = wx.createSelectorQuery()
    query.select('#radarChart').fields({ node: true, size: true }).exec((res) => {
      if (this._closed || version !== this._chartVersion) return
      if (!res[0] || !res[0].node) return this.publishChart(null, 'radar', version)
      const canvas = res[0].node
      const ctx = canvas.getContext('2d')
      const dpr = wx.getSystemInfoSync().pixelRatio
      canvas.width = 300 * dpr
      canvas.height = 300 * dpr
      ctx.scale(dpr, dpr)

      const w = 300; const h = 300; const cx = w / 2; const cy = h / 2
      const r = 100; const count = dims.length
      const levels = [0.25, 0.5, 0.75, 1.0]

      // Grid
      levels.forEach(level => {
        ctx.beginPath()
        for (let i = 0; i < count; i++) {
          const angle = (Math.PI * 2 * i) / count - Math.PI / 2
          const x = cx + r * level * Math.cos(angle)
          const y = cy + r * level * Math.sin(angle)
          i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)
        }
        ctx.closePath()
        ctx.strokeStyle = '#E3DAC0'; ctx.lineWidth = 1; ctx.stroke()
      })

      // Axis
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count - Math.PI / 2
        ctx.beginPath()
        ctx.moveTo(cx, cy)
        ctx.lineTo(cx + r * Math.cos(angle), cy + r * Math.sin(angle))
        ctx.strokeStyle = '#E3DAC0'; ctx.lineWidth = 1; ctx.stroke()
      }

      if (this._prevValues.length) {
        ctx.save()
        ctx.setLineDash([4, 3])
        ctx.beginPath()
        this._prevValues.forEach((d, i) => {
          const a = 2 * Math.PI * i / count - Math.PI / 2
          const x = cx + r * d.percent / 100 * Math.cos(a)
          const y = cy + r * d.percent / 100 * Math.sin(a)
          i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)
        })
        ctx.closePath()
        ctx.strokeStyle = '#39766B'; ctx.lineWidth = 2; ctx.stroke()
        ctx.restore()
      }
      // Data polygon
      ctx.beginPath()
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count - Math.PI / 2
        const pct = dims[i].percent / 100
        const x = cx + r * pct * Math.cos(angle)
        const y = cy + r * pct * Math.sin(angle)
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)
      }
      ctx.closePath()
      ctx.fillStyle = 'rgba(217,66,52,0.2)'; ctx.fill()
      ctx.strokeStyle = '#D94234'; ctx.lineWidth = 2; ctx.stroke()

      // Dots
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count - Math.PI / 2
        const pct = dims[i].percent / 100
        const x = cx + r * pct * Math.cos(angle)
        const y = cy + r * pct * Math.sin(angle)
        ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2)
        ctx.fillStyle = '#D94234'; ctx.fill()
      }

      // Labels
      const labels = { '学习投入度': '投入度', '知识掌握度': '掌握度', '任务完成度': '完成度', '考试表现力': '表现力', '学习持续性': '持续性', '综合素养': '综合' }
      ctx.fillStyle = '#24211C'; ctx.font = '14px "Songti SC", STSong, SimSun, "宋体", serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count - Math.PI / 2
        const lx = cx + (r + 28) * Math.cos(angle)
        const ly = cy + (r + 28) * Math.sin(angle)
        ctx.fillText(labels[dims[i].name] || dims[i].name, lx, ly)
      }
      this.publishChart(canvas, 'radar', version)
    })
  },

  onViewHistory() {
    if (this.data.isHistoryView) { wx.navigateBack(); return }
    this._fromHistory = true
    wx.navigateTo({ url: '/subpkg-ai/evaluation-history/index' })
  },

  onDeleteReport() {
    const id = this.data.evaluation && this.data.evaluation.id
    if (!id) {
      wx.showToast({ title: '该报告无法删除', icon: 'none' })
      return
    }
    wx.showModal({
      title: '删除评估报告',
      content: '确定删除这份评估报告吗？删除后不可恢复。',
      confirmText: '删除',
      confirmColor: '#D94234',
      success: async (res) => {
        if (!res.confirm) return
        try {
          await api.deleteEvaluation(id)
          const app = getApp()
          if (app.globalData.selectedEvaluation && app.globalData.selectedEvaluation.id === id) {
            app.globalData.selectedEvaluation = null
          }
          wx.showToast({ title: '已删除', icon: 'success' })
          setTimeout(() => { wx.navigateBack() }, 600)
        } catch (e) {
          // request.js already surfaces the server message / 网络错误 toast
        }
      }
    })
  }
})
