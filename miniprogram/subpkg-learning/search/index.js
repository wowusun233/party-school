const api = require('../../services/api')
const careModeUtil = require('../../utils/care-mode')
const { debounce } = require('../../utils/util')

Page({
  behaviors: [require('../../behaviors/care-mode')],
  onShow() {
    careModeUtil.applyCare(this)
  },

  data: {
    speakParts: [],
    speakIndex: -1,
    keyword: '',
    results: [],
    loading: false,
    hasSearched: false,
    history: []
  },

  onLoad(options) {
    if (options.keyword) {
      const kw = decodeURIComponent(options.keyword)
      this.setData({ keyword: kw })
      this.doSearch()
    }
    // Load search history
    const history = wx.getStorageSync('searchHistory') || []
    this.setData({ history })
  },

  onSearchInput: debounce(function (e) {
    const keyword = e.detail.value.trim()
    this.setData({ keyword })
    if (keyword) {
      this.doSearch()
    }
  }, 400),

  onSearchConfirm(e) {
    const keyword = e.detail.value.trim()
    if (!keyword) return
    this.setData({ keyword })
    this.doSearch()
  },

  async doSearch() {
    const keyword = this.data.keyword.trim()
    if (!keyword) return

    this.setData({ loading: true, hasSearched: true })
    try {
      const res = await api.getPublicContents({ keyword, limit: 30 })
      const items = res.items || res.data || res || []
      this.setData({ results: items, loading: false })
      // 关怀模式:0 概览 → 1..N 每条结果(与页面的卡一一对应),最多念前 10 条
      const parts = [{ text: '搜到' + items.length + '个和“' + keyword + '”有关的内容。' }]
      items.slice(0, 10).forEach((it) => {
        parts.push({ text: (it.title || '') + '。' })
      })
      this.setData({ speakParts: parts.map((text) => ({ text })) })
      this.saveHistory(keyword)
    } catch (e) {
      this.setData({ loading: false })
    }
  },

  saveHistory(keyword) {
    let history = this.data.history.filter(h => h !== keyword)
    history.unshift(keyword)
    history = history.slice(0, 10)
    this.setData({ history })
    wx.setStorageSync('searchHistory', history)
  },

  onHistoryTap(e) {
    const keyword = e.currentTarget.dataset.keyword
    this.setData({ keyword })
    this.doSearch()
  },

  onClearHistory() {
    wx.showModal({
      title: '确认清除',
      content: '确定要清除搜索历史吗？',
      success: (res) => {
        if (res.confirm) {
          this.setData({ history: [] })
          wx.removeStorageSync('searchHistory')
        }
      }
    })
  },

  onClearInput() {
    this.setData({ keyword: '', results: [], hasSearched: false })
  },

  onResultTap(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: `/subpkg-learning/content-detail/index?content_id=${id}` })
  }
})
