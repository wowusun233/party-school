const api = require('../../services/api')
const speak = require('../../utils/speak-text')
const careModeUtil = require('../../utils/care-mode')

Page({
  behaviors: [require('../../behaviors/care-mode')],
  onShow() {
    careModeUtil.applyCare(this)
  },

  data: {
    evaluation: null,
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

  onLoad(options) {
    // If navigated from history list, load the cached evaluation
    if (options && options.from === 'history') {
      const app = getApp()
      const cached = app.globalData.selectedEvaluation
      if (cached) {
        this.setData({ isHistoryView: true })
        this.renderEvaluation(cached)
        return
      }
    }
    // Otherwise load latest evaluation from API
    this.loadLatestEvaluation()
  },

  async loadLatestEvaluation() {
    this.setData({ loading: true, error: '', isHistoryView: false })
    try {
      const res = await api.getMyEvaluation()
      const evalData = res.data || res
      if (evalData && Object.keys(evalData).length > 0) {
        this.renderEvaluation(evalData)
      } else {
        this.setData({ loading: false })
      }
    } catch (e) {
      this.setData({
        loading: false,
        error: '加载评估报告失败，请稍后重试'
      })
    }
  },

  renderEvaluation(evalData) {
    let totalScore = evalData.total_score || evalData.score || evalData.composite_score || 0
    // Normalize to 0-100
    if (totalScore > 1 && totalScore <= 10) {
      totalScore = totalScore * 10
    } else if (totalScore <= 1) {
      totalScore = Math.round(totalScore * 100)
    }

    const dimensions = this.parseBarData(evalData.dimensions || evalData.details || evalData.scores || [])
    const comments = this.parseTextData(evalData.comments || evalData.overall_assessment || evalData.summary || '')
    const suggestions = this.parseListData(evalData.suggestions || evalData.recommendations || evalData.advice || [])

    // Calculate gauge angle (180 degrees max, from -180 to 0)
    const scoreAngle = Math.min((totalScore / 100) * 180, 180) - 180

    // Precompute colour + level here: WXML {{ }} cannot call page methods,
    // so binding {{getScoreColor(...)}} would render empty.
    const scoreColor = this.getScoreColor(totalScore)
    const scoreLevel = this.getScoreLevel(totalScore)

    // Convert UTC dates to Beijing time for display
    if (evalData.evaluation_date) {
      const d = new Date(evalData.evaluation_date + 'Z')
      evalData.evaluation_date = d.getFullYear() + '-' +
        String(d.getMonth() + 1).padStart(2, '0') + '-' +
        String(d.getDate()).padStart(2, '0') + ' ' +
        String(d.getHours()).padStart(2, '0') + ':' +
        String(d.getMinutes()).padStart(2, '0')
    }

    this.setData({
      evaluation: evalData,
      totalScore,
      scoreAngle,
      scoreColor,
      scoreLevel,
      dimensions,
      comments,
      suggestions,
      loading: false,
      // 按模块朗读:0 分数卡 → 1 雷达图卡 → 2 建议卡。
      //  固定 3 个下标:缺数据的模块给空串(组件会跳过但不改下标),否则高亮会错位。
      speakParts: [
        { text: '综合评估' + totalScore + '分，等级' + scoreLevel + '。' },
        { text: dimensions.length > 0 ? '下面是六维能力雷达图。' : '' },
        {
          text: suggestions.length > 0
            ? '改进建议：' + suggestions.map((s) => s.title || s.content || s).join('；') + '。'
            : ''
        }
      ],
      // 关怀模式:播报文案(comments 是段落数组,join 成整段)
      speakText: speak.evaluationText({
        totalScore,
        scoreLevel,
        comments: comments.join('')
      })
    }, () => {
      // Draw radar chart after data is set
      if (dimensions.length > 0) this.drawRadarChart(dimensions)
    })
  },

  parseBarData(barData) {
    if (!barData) return []

    // Colour is precomputed per item: WXML cannot call page methods.
    // Handle dict format: {"学习投入度": 30, "知识掌握度": 20, ...}
    if (!Array.isArray(barData) && typeof barData === 'object') {
      return Object.keys(barData).map(key => {
        const percent = Math.round(barData[key] || 0)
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
      return barData.map(item => {
        const score = item.score || item.value || 0
        const maxScore = item.max_score || item.max || 100
        const percent = item.percent || Math.round(score / maxScore * 100)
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

  onGenerateReport() {
    wx.showModal({
      title: '生成评估报告',
      content: 'AI将根据您的学习记录、考试成绩等数据生成新的评估报告。确定生成吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            wx.showLoading({ title: 'AI评估中...' })
            await api.generateEvaluation()
            wx.hideLoading()
            wx.showToast({ title: '报告生成成功', icon: 'success' })
            this.loadLatestEvaluation()
          } catch (e) {
            wx.hideLoading()
            wx.showToast({ title: '生成失败，请重试', icon: 'none' })
          }
        }
      }
    })
  },

  drawRadarChart(dims) {
    const query = wx.createSelectorQuery()
    query.select('#radarChart').fields({ node: true, size: true }).exec((res) => {
      if (!res[0] || !res[0].node) return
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
    })
  },

  onViewHistory() {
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
