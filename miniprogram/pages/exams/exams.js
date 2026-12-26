const credentials = require('../../services/session-credentials')
const api = require('../../services/api')
const { formatTime } = require('../../utils/util')
const { TEST_TYPE_MAP } = require('../../utils/constants')
const careModeUtil = require('../../utils/care-mode')
const speak = require('../../utils/speak-text')

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    activeTab: 0,
    tabs: ['未开始', '进行中', '已完成'],
    tests: [],
    filteredTests: [],
    loading: false,
    // ── 关怀模式 ──
    carePendingCount: 0,
    speakParts: [],
    speakText: '',
    speakIndex: -1
  },


  onShow() {
    careModeUtil.applyCare(this)
    // 自定义 tabBar 组件内取不到当前页,必须由页面显式告知自己是谁
    careModeUtil.syncTabBar(this, 'exams')
    // Always refresh when returning to this tab (e.g., after finishing a test)
    if (credentials.getAccess()) {
      this.loadTests()
    }
  },

  async loadTests() {
    this.setData({ loading: true })
    try {
      const res = await api.getMyTests()
      const items = res.items || res.data || res || []
      const now = Date.now()
      const mapped = items.map(t => ({
        ...t,
        typeName: TEST_TYPE_MAP[t.test_type] || t.test_type || '考试',
        statusText: this.getStatusText(t, now),
        timeRange: this.getTimeRange(t)
      }))
      this.setData({ tests: mapped, loading: false })
      this.filterTests()
      this.refreshCareView()
    } catch (e) {
      this.setData({ loading: false })
    }
  },

  /** 关怀模式:待考/进行中的场次 + 播报文案(statusText 取值见 getStatusText) */
  refreshCareView() {
    const tests = this.data.tests || []
    const pendingCount = tests.filter((t) => t.statusText === 'upcoming').length
    const ongoingCount = tests.filter((t) => t.statusText === 'in_progress').length
    this.setData({
      carePendingCount: pendingCount + ongoingCount,
      // 按模块朗读:0 待考卡 → 1 练习卡(与页面从上到下一致)
      speakParts: [
        {
          text: pendingCount + ongoingCount > 0
            ? '还有' + (pendingCount + ongoingCount) + '场考试没有考完。点下面的去考试开始。'
            : '暂时没有要考的试。'
        },
        { text: '想练一练，可以随机练习一百道题，也可以打开我的学习路径，按知识点练习。' }
      ]
    })
  },

  /** 关怀模式「去考试」:直接进第一场未完成的考试 */
  onCareGoExam() {
    const tests = this.data.tests || []
    const next = tests.find(t => t.in_progress_attempt_id) ||
      tests.find((t) => t.statusText === 'upcoming' || t.statusText === 'in_progress')
    if (!next) return
    wx.navigateTo({ url: `/subpkg-exam/test-start/index?test_id=${next.id}` })
  },

  getStatusText(test, now) {
    if (test.in_progress_attempt_id) return 'in_progress'
    // If user has already attempted and can't retry → completed
    if (test.attempt_count > 0 && test.attempt_count >= test.max_attempts) return 'completed'
    // If test is ended or past end time → completed
    if (test.status === 'ended') return 'completed'
    const endTime = test.end_time ? new Date(test.end_time).getTime() : 0
    if (endTime && now > endTime) return 'completed'
    // Not yet started → upcoming
    if (test.status !== 'published') return 'upcoming'
    const startTime = test.start_time ? new Date(test.start_time).getTime() : 0
    if (now < startTime) return 'upcoming'
    return 'in_progress'
  },

  getTimeRange(test) {
    if (!test.start_time) return ''
    const start = formatTime(test.start_time)
    if (test.end_time) return `${start} ~ ${formatTime(test.end_time)}`
    return `开始: ${start}`
  },

  onTabTap(e) {
    const index = parseInt(e.currentTarget.dataset.index)
    this.setData({ activeTab: index })
    this.filterTests()
  },

  filterTests() {
    const statusMap = ['upcoming', 'in_progress', 'completed']
    const target = statusMap[this.data.activeTab]
    const filtered = this.data.tests.filter(t => t.statusText === target)
    this.setData({ filteredTests: filtered })
  },

  onTestTap(e) {
    // 只传下标，不再把整个 item 塞进 dataset（对象序列化有大小风险，会表现为点击无反应）
    const index = Number(e.currentTarget.dataset.index)
    const test = this.data.filteredTests[index]
    if (!test) return

    const status = test.statusText
    if (status !== 'upcoming' && status !== 'in_progress' && !(test.attempt_count > 0)) {
      wx.showToast({ title: '该考试未参加，无法查看', icon: 'none' })
      return
    }
    wx.navigateTo({ url: `/subpkg-exam/test-start/index?test_id=${test.id}` })
  },

  onPractice() {
    wx.navigateTo({ url: '/subpkg-exam/test-taking/index?mode=practice' })
  },

  onPullDownRefresh() {
    this.loadTests().finally(() => wx.stopPullDownRefresh())
  }
})
