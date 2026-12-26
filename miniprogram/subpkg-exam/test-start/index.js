const api = require('../../services/api')
const careModeUtil = require('../../utils/care-mode')
const { formatTime, formatDuration } = require('../../utils/util')
const { TEST_TYPE_MAP } = require('../../utils/constants')

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    speakParts: [],
    speakIndex: -1,
    testId: '',
    testInfo: null,
    loading: false,
    starting: false,
    // Attempt history
    attempts: [],
    attemptsLoading: false,
    canRetry: false,
    resumeId: null
  },

  onLoad(options) {
    const testId = options.test_id
    if (testId) {
      this.setData({ testId })
      this.loadAll(testId)
    }
  },

  onShow() {
    careModeUtil.applyCare(this)
    // Refresh attempts when returning from exam
    if (this.data.testId && this.data.testInfo) {
      this.loadAttempts()
    }
  },

  loadTestInfo() { return this.loadAll(this.data.testId) },

  async loadAll(testId) {
    this.setData({ loading: true })
    try {
      const res = await api.getMyTests()
      const items = res.items || res.data || res || []
      const test = items.find(t => String(t.id) === String(testId))

      if (test) {
        this.setData({
          testInfo: {
            ...test,
            typeName: TEST_TYPE_MAP[test.test_type] || test.test_type || '考试',
            timeRange: test.start_time && test.end_time
              ? `${formatTime(test.start_time)} ~ ${formatTime(test.end_time)}`
              : '不限时',
            durationText: test.duration_minutes ? `${test.duration_minutes}分钟` : '不限时'
          },
          resumeId: test.in_progress_attempt_id || null,
          canRetry: (test.attempt_count || 0) < (test.max_attempts || 1),
          loading: false
        })
        // Load attempt history
        this.loadAttempts()
        // 关怀模式:整页一块念完(考试须知页只有一张卡)
        this.setData({
          speakParts: [
            {
              text: '考试' + (test.title || '') + '，' + (TEST_TYPE_MAP[test.test_type] || '考试') +
                '，共' + (test.question_count || 0) + '题' +
                '，时长' + (test.duration_minutes ? test.duration_minutes + '分钟' : '不限时') +
                '，及格分' + (test.pass_score || 0) + '分。'
            },
            { text: test.in_progress_attempt_id ? '点击继续答题，恢复上次保存的进度。' : '看好了就点下面的开始考试。' }
          ]
        })
      } else {
        this.setData({
          testInfo: {
            title: '考试详情', typeName: '考试',
            question_count: 0, total_score: 0,
            durationText: '不限时', timeRange: '不限时'
          },
          loading: false
        })
      }
    } catch (e) {
      wx.showToast({ title: '加载考试信息失败', icon: 'none' })
      this.setData({ loading: false })
    }
  },

  async loadAttempts() {
    this.setData({ attemptsLoading: true })
    try {
      // Get user's results for this test via getMyResults + filter
      const res = await api.getMyResults({ page: 1, page_size: 50 })
      const allResults = res.items || res.data || res || []
      const testAttempts = allResults
        .filter(r => String(r.test_id) === String(this.data.testId))
        .sort((a, b) => new Date(b.submit_time || b.start_time || 0) - new Date(a.submit_time || a.start_time || 0))
        .map(r => ({
          ...r,
          timeText: r.submit_time ? formatTime(r.submit_time) : (r.start_time ? formatTime(r.start_time) : ''),
          isPassed: r.is_passed,
          scorePercent: r.max_score > 0 ? Math.round((r.total_score / r.max_score) * 100) : 0
        }))

      const testInfo = this.data.testInfo || {}
      const attemptCount = Math.max(testAttempts.length, testInfo.attempt_count || 0)
      const maxAttempts = testInfo.max_attempts || 1
      this.setData({
        attempts: testAttempts,
        attemptsLoading: false,
        canRetry: attemptCount < maxAttempts
      })
    } catch (e) {
      console.error('Load attempts failed:', e)
      this.setData({ attempts: [], attemptsLoading: false })
    }
  },

  async onStartTest() {
    const testId = this.data.testId
    if (!testId || this.data.starting) return

    if (this.data.resumeId) {
      wx.redirectTo({ url: `/subpkg-exam/test-taking/index?test_id=${testId}&attempt_id=${this.data.resumeId}` })
      return
    }
    if (!this.data.canRetry) {
      wx.showToast({ title: '已达到最大考试次数', icon: 'none' })
      return
    }

    wx.showModal({
      title: '确认开始',
      content: '开始后将进入倒计时，请确保有充足时间完成。确定开始吗？',
      success: async (modalRes) => {
        if (!modalRes.confirm) return

        this.setData({ starting: true })
        try {
          const res = await api.startTest(testId)
          const attempt = res.data || res
          const attemptId = attempt.id || attempt.attempt_id
          const app = getApp()
          app.globalData.currentExam = {
            testId,
            attemptId,
            questions: attempt.questions || [],
            duration_minutes: attempt.duration_minutes || 0,
            end_time_limit: attempt.end_time_limit,
            start_time: attempt.start_time || new Date().toISOString()
          }
          wx.redirectTo({
            url: `/subpkg-exam/test-taking/index?test_id=${testId}&attempt_id=${attemptId}`
          })
        } catch (e) {
          this.setData({ starting: false })
          wx.showToast({ title: e.message || '开始考试失败', icon: 'none' })
        }
      }
    })
  },

  onViewResult(e) {
    const attemptId = e.currentTarget.dataset.attemptId
    if (attemptId) {
      const row = this.data.attempts.find(a => String(a.id) === String(attemptId))
      const page = row && row.status === 'in_progress' ? 'test-taking' : 'test-result'
      const url = `/subpkg-exam/${page}/index?test_id=${this.data.testId}&attempt_id=${attemptId}`
      if (page === 'test-taking') wx.redirectTo({ url })
      else wx.navigateTo({ url })
    }
  }
})
