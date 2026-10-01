const api = require('../../services/api')
const careModeUtil = require('../../utils/care-mode')
const { formatTime } = require('../../utils/util')

// Module-level cache — shared with detail page to avoid redundant API calls
let evaluationCache = []

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    speakParts: [],
    speakIndex: -1,
    history: [],
    loading: false,
    error: ''
  },

  onLoad() {
    this.loadHistory()
  },

  onShow() {
    careModeUtil.applyCare(this)
    // Reload when coming back to this page (e.g. after deleting from the detail page)
    if (this.hasShown) this.loadHistory()
    this.hasShown = true
  },

  async loadHistory() {
    this.setData({ loading: true, error: '' })
    try {
      const res = await api.getEvaluationHistory()
      const items = res.evaluations || res.items || res.data || []

      const mapped = (Array.isArray(items) ? items : []).map(item => {
        const totalScore = this.normalizeScore(item.composite_score || item.total_score || item.score || 0)
        const level = this.getScoreLevel(totalScore)
        return {
          ...item,
          displayDate: formatTime(item.evaluation_date || item.created_at || item.date),
          totalScore,
          level,
          // Colours must be precomputed: WXML {{ }} cannot call page methods
          levelColor: this.getLevelColor(level),
          dimensions: this.normalizeDimensions(item.dimensions)
        }
      })

      evaluationCache = mapped  // update shared cache
      this.setData({ history: mapped, loading: false })
      // 关怀模式:0 概览 → 1..N 每份报告(与页面的卡一一对应),最多念前 10 份
      const parts = [{ text: '共有' + mapped.length + '份历史评估报告。' }]
      mapped.slice(0, 10).forEach((h) => {
        parts.push({
          text: (h.displayDate || '') + '，综合评估' + h.totalScore + '分，等级' + h.level + '。'
        })
      })
      this.setData({ speakParts: parts.map((text) => ({ text })) })
    } catch (e) {
      this.setData({
        loading: false,
        error: '加载评估历史失败'
      })
    }
  },

  normalizeScore(score) {
    if (score > 1 && score <= 10) return score * 10
    if (score <= 1) return Math.round(score * 100)
    return score
  },

  getScoreLevel(score) {
    const s = this.normalizeScore(score)
    if (s >= 90) return '优秀'
    if (s >= 80) return '良好'
    if (s >= 60) return '合格'
    return '待提升'
  },

  getLevelColor(level) {
    const map = { '优秀': '#3F7A4F', '良好': '#3E6B8C', '合格': '#B4791F', '待提升': '#B4791F' }
    return map[level] || '#9A948A'
  },

  getScoreColor(score) {
    if (score >= 80) return '#3F7A4F'
    if (score >= 60) return '#B4791F'
    return '#B4791F'
  },

  // Backend returns dimensions as a dict {"学习投入度": 18, ...} — wx:for needs an array.
  normalizeDimensions(dims) {
    if (!dims) return []
    if (Array.isArray(dims)) {
      return dims.map(d => {
        const percent = d.percent != null ? d.percent : Math.round(d.score || d.value || 0)
        return {
          name: d.name || d.dimension || '',
          percent,
          color: this.getScoreColor(percent)
        }
      })
    }
    if (typeof dims === 'object') {
      return Object.keys(dims).map(key => {
        const percent = Math.round(dims[key] || 0)
        return { name: key, percent, color: this.getScoreColor(percent) }
      })
    }
    return []
  },

  onItemTap(e) {
    const idx = e.currentTarget.dataset.index
    // Store selected evaluation in global cache for detail page
    const app = getApp()
    app.globalData.selectedEvaluation = evaluationCache[idx]
    wx.navigateTo({ url: `/subpkg-ai/evaluation/index?from=history&idx=${idx}` })
  },

  onDeleteTap(e) {
    const idx = e.currentTarget.dataset.index
    const item = this.data.history[idx]
    if (!item) return
    if (!item.id) {
      wx.showToast({ title: '该记录无法删除', icon: 'none' })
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
          await api.deleteEvaluation(item.id)
          const history = this.data.history.filter((_, i) => i !== idx)
          evaluationCache = history  // keep shared cache in sync
          const app = getApp()
          if (app.globalData.selectedEvaluation && app.globalData.selectedEvaluation.id === item.id) {
            app.globalData.selectedEvaluation = null
          }
          this.setData({ history })
          wx.showToast({ title: '已删除', icon: 'success' })
        } catch (err) {
          // request.js already surfaces the server message / 网络错误 toast
        }
      }
    })
  },

  onGenerateReport() {
    wx.navigateTo({ url: '/subpkg-ai/evaluation/index' })
  },

  onPullDownRefresh() {
    this.loadHistory().finally(() => wx.stopPullDownRefresh())
  }
})
