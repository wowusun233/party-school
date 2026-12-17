const api = require('../../services/api')
const { formatTime } = require('../../utils/util')
const speak = require('../../utils/speak-text')
const careModeUtil = require('../../utils/care-mode')

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    results: [],
    loading: false,
    stats: { total: '—', passed: '—', avgScore: '—' },
    speakParts: [],
    speakIndex: -1,
    speakText: ''
  },

  onShow() {
    careModeUtil.applyCare(this)
    this.loadResults()
  },

  onPullDownRefresh() {
    this.loadResults().finally(() => wx.stopPullDownRefresh())
  },

  async loadResults() {
    const owner = require('../../stores/userStore').generation
    if (owner !== this._owner) this.setData({ results: [], stats: {}, speakParts: [], speakText: '' })
    this._owner = owner
    this.setData({ loading: true })
    try {
      const [res, profile] = await Promise.all([api.getMyResults({ page: 1, page_size: 100 }), api.getProfile().catch(() => null)])
      if (owner !== require('../../stores/userStore').generation) return
      const allResults = res.items || res.data || res || []

      const mapped = allResults.map(r => ({
        ...r,
        timeText: r.submit_time ? formatTime(r.submit_time) : (r.start_time ? formatTime(r.start_time) : '未知时间'),
        isPassed: r.is_passed,
        scoreText: r.total_score == null ? '暂无成绩' : r.total_score + '分',
        passText: r.is_passed == null ? '暂无结果' : r.is_passed ? '已通过' : '未通过',
        scorePercent: r.max_score > 0 ? Math.round((r.total_score / r.max_score) * 100) : 0
      }))

      const verified = profile && profile.exam_scope === 'formal_best'
      const total = verified ? profile.completed_tests : '—'
      const passed = verified && profile.passed_tests != null ? profile.passed_tests : '—'
      const avgScore = verified && profile.avg_score != null ? profile.avg_score : '—'

      this.setData({
        results: mapped,
        loading: false,
        stats: { total, passed, avgScore }
      })
      // 按模块朗读:每条成绩一块(与页面的卡一一对应),最多念前 10 条
      const first = mapped[0]
      this.setData({
        speakParts: mapped.slice(0, 10).map((r) => ({
          text:
            (r.test_title || '自主练习') + '，' + r.scoreText + '，' + r.passText + '。' + (r.timeText || '')
        })),
        // 兜底整段文案(旧版行为,不传 parts 时用)
        speakText: first && first.total_score != null && first.isPassed != null
          ? speak.testResultText({
              score: first.total_score,
              passed: !!first.isPassed,
              correctCount: null,
              wrongCount: null
            })
          : ''
      })
    } catch (e) {
      console.error('Load results failed:', e)
      this.setData({ loading: false })
    }
  },

  onViewResult(e) {
    // 只传下标：早先是把整个 item 塞进 data-item 传参，
    // 成绩明细里带着每题解析，一条记录就能有上百 KB，序列化会出问题导致点击无反应
    const index = Number(e.currentTarget.dataset.index)
    const item = this.data.results[index]
    if (!item || !item.id) return
    if (item.total_score == null) return wx.showToast({ title: '暂无成绩', icon: 'none' })
    // All results now have test_id (practice linked to 自主练习 test)
    wx.navigateTo({ url: `/subpkg-exam/test-result/index?test_id=${item.test_id}&attempt_id=${item.id}` })
  }
})
