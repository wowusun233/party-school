const feed = require('../../services/recommendation-view')
const careModeUtil = require('../../utils/care-mode')

Page({
  behaviors: [require('../../behaviors/care-mode')],
  ...feed.methods,
  data: { ...feed.data(), speakParts: [], speakIndex: -1 },

  onShow() {
    careModeUtil.applyCare(this)
    this.watchRecommendations()
    this.loadRecommendations()
  },
  onHide() { this.stopRecommendations() },
  onUnload() { this.stopRecommendations() },

  onLoad(options = {}) {
    const kind = this.data.tabs.some(t => t.key === options.kind) ? options.kind : 'all'
    this.setData({ kind, topic: decodeURIComponent(options.topic || '') })
  },

  onTab(e) {
    this.setData({ kind: e.currentTarget.dataset.kind || 'all', topic: '', recommendations: [], speakParts: [] })
    this.loadRecommendations()
  },

  onPullDownRefresh() {
    this.loadRecommendations({ refresh: true }).finally(() => wx.stopPullDownRefresh())
  }
})
