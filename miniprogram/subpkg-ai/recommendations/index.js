const api = require('../../services/api')
const { CONTENT_TYPE_MAP } = require('../../utils/constants')
const config = require('../../config/index')
const careModeUtil = require('../../utils/care-mode')

function resolveUrl(path) {
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) return path
  if (/^\/uploads\//i.test(path)) {
    const baseUrl = config.apiBase.replace(/\/api\/v1\/?$/, '')
    return baseUrl + path
  }
  return path
}

Page({
  behaviors: [require('../../behaviors/care-mode')],
  onShow() {
    careModeUtil.applyCare(this)
  },

  data: {
    speakParts: [],
    speakIndex: -1,
    recommendations: [],
    loading: false,
    error: ''
  },

  onLoad() {
    this.loadRecommendations()
  },

  async loadRecommendations() {
    this.setData({ loading: true, error: '' })
    try {
      const res = await api.getRecommendations()
      const items = res.recommendations || res.items || res.data || res || []
      const mapped = items.map(r => ({
        ...r,
        typeName: CONTENT_TYPE_MAP[r.content_type] || r.content_type || '文章',
        matchPercent: r.match_score || r.score || 0,
        coverUrl: resolveUrl(r.cover_image_url || r.cover_url || r.thumbnail || ''),
        isVideo: r.content_type === 'video'
      }))
      this.setData({ recommendations: mapped, loading: false })
      // 关怀模式:0 概览 → 1..N 每条推荐(与页面的卡一一对应),最多念前 10 条
      const parts = [{ text: '为您推荐' + mapped.length + '个学习内容。' }]
      mapped.slice(0, 10).forEach((r) => {
        parts.push({
          text: (r.title || r.content_title || '') + '，' + (r.typeName || '') +
            (r.matchPercent ? '，匹配度' + r.matchPercent + '%' : '') + '。'
        })
      })
      this.setData({ speakParts: parts.map((text) => ({ text })) })
    } catch (e) {
      this.setData({
        loading: false,
        error: '加载推荐内容失败，请稍后重试'
      })
    }
  },

  onContentTap(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: `/subpkg-learning/content-detail/index?content_id=${id}` })
  },

  onGenerateNew() {
    wx.showToast({ title: 'AI正在分析您的学习数据...', icon: 'none', duration: 1500 })
  },

  onPullDownRefresh() {
    this.loadRecommendations().finally(() => wx.stopPullDownRefresh())
  }
})
