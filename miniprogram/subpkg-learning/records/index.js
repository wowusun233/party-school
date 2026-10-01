const api = require('../../services/api')
const careModeUtil = require('../../utils/care-mode')

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    records: [],
    loading: false,
    page: 1,
    hasMore: true,
    // Stats
    totalCount: 0,
    totalDuration: 0,
    completedCount: 0,
    durationDisplay: '0min',
    speakParts: [],
    speakIndex: -1,
    speakText: ''
  },

  onLoad() {
    this.loadRecords()
  },

  onShow() {
    careModeUtil.applyCare(this)
    // Refresh when returning (e.g., after viewing content detail)
    if (this.data.records.length > 0) {
      this.setData({ page: 1, records: [], hasMore: true })
      this.loadRecords()
    }
  },

  async loadRecords() {
    if (this.data.loading || !this.data.hasMore) return
    this.setData({ loading: true })

    try {
      const res = await api.getMyRecords({ page: this.data.page, page_size: 20 })
      const items = (res.items || res.data || []).map(r => {
        const durSec = r.duration_seconds || 0
        const durMin = Math.round(durSec / 60)
        let durationLabel = ''
        if (durSec > 0) {
          durationLabel = '学习' + durMin + '分钟'
        }
        return {
          ...r,
          duration_minutes: durMin,
          duration_label: durationLabel,
          started_date: (r.started_at || '').slice(0, 10),
          completed_date: r.completed_at ? r.completed_at.slice(0, 10) : '',
          is_completed: r.status === 'completed' || r.progress_percent >= 100
        }
      })

      const records = this.data.page === 1 ? items : [...this.data.records, ...items]
      const hasMore = items.length >= 20

      // Compute summary stats
      const allRecords = records
      const totalCount = allRecords.length
      const totalDuration = allRecords.reduce((sum, r) => sum + (r.duration_seconds || 0), 0)
      const completedCount = allRecords.filter(r => r.is_completed).length

      // Format duration as minutes (1 decimal, same as profile page)
      const durationDisplay = (Math.round(totalDuration / 60 * 10) / 10).toFixed(1) + '分钟'

      this.setData({
        records,
        hasMore,
        loading: false,
        totalCount,
        totalDuration,
        completedCount,
        durationDisplay
      })
      // 按模块朗读:开头一句总览 + 每条记录一块(与页面的卡一一对应),最多念前 10 条。
      // 文案带"累计/最近"这类列表语义,speak-text.js 里没有对应纯函数,就地拼接。
      const first = records[0]
      const parts = ['您一共学习了' + totalCount + '个内容，已完成' + completedCount + '个。']
      records.slice(0, 10).forEach((r) => {
        const dur = r.duration_seconds > 0 ? '，用时' + r.duration_label : ''
        parts.push((r.content_title || '未知内容') + dur + '，' + (r.is_completed ? '已完成' : '学习中') + '。')
      })
      this.setData({
        speakParts: parts.map((t) => ({ text: t })),
        speakText: first
          ? '您一共学习了' + totalCount + '个内容，已完成' + completedCount + '个。最近一段是' + (first.content_title || '') + '。'
          : ''
      })
    } catch (e) {
      this.setData({ loading: false })
      wx.showToast({ title: '加载失败', icon: 'none' })
    }
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) {
      this.setData({ page: this.data.page + 1 })
      this.loadRecords()
    }
  },

  onPullDownRefresh() {
    this.setData({ page: 1, records: [], hasMore: true })
    this.loadRecords().finally(() => wx.stopPullDownRefresh())
  },

  onRecordTap(e) {
    const record = e.currentTarget.dataset.record
    if (record.content_id) {
      wx.navigateTo({ url: `/subpkg-learning/content-detail/index?content_id=${record.content_id}` })
    }
  },

  onGoLearn() {
    wx.switchTab({ url: '/pages/learning/learning' })
  },

  formatDuration(seconds) {
    const mins = Math.floor(seconds / 60)
    if (mins < 60) return `${mins}分钟`
    const hours = Math.floor(mins / 60)
    const remainMins = mins % 60
    return remainMins > 0 ? `${hours}小时${remainMins}分钟` : `${hours}小时`
  }
})
