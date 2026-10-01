const api = require('../../services/api')
const { streamNdjson } = require('../../utils/stream')
const speak = require('../../utils/speak-text')
const careModeUtil = require('../../utils/care-mode')

Page({
  behaviors: [require('../../behaviors/care-mode')],
  onShow() {
    careModeUtil.applyCare(this)
  },

  data: {
    testId: '',
    attemptId: '',
    result: null,
    loading: true,
    scorePercent: 0,
    passed: false,
    isPractice: false,
    // AI 解析底部弹层
    sheetShow: false,
    sheetText: '',
    sheetLoading: false,
    sheetStreaming: false,
    sheetHasBank: false,
    sheetFailed: false,
    speakParts: [],
    speakIndex: -1,
    speakText: ''
  },

  onLoad(options) {
    const mode = options.mode || ''
    if (mode === 'practice') {
      this.loadPracticeResult()
      return
    }
    const testId = options.test_id
    const attemptId = options.attempt_id
    if (testId && attemptId) {
      this.setData({ testId, attemptId })
      this.loadResult()
    }
  },

  loadPracticeResult() {
    const app = getApp()
    const result = app.globalData.practiceResult
    if (!result) {
      wx.showToast({ title: '无练习数据', icon: 'none' })
      this.setData({ loading: false })
      return
    }
    // Result format now matches test result API format
    const earnedScore = result.total_score || 0
    const maxScore = result.max_score || 100
    const scorePercent = maxScore > 0 ? Math.round(earnedScore / maxScore * 100) : 0

    const rawAnswers = result.answers || []
    const answers = rawAnswers.map(a => {
      const status = a.is_correct === true ? 'correct' : a.is_correct === false ? 'wrong' : 'unanswered'
      const userAns = String(a.user_answer || '')
      const correctAns = String(a.correct_answer || '')
      const opts = (Array.isArray(a.options) ? a.options : []).map((opt, i) => {
        const key = String(opt.key || '')
        const isUser = userAns === key || userAns.split(',').includes(key)
        const isCorrect = correctAns === key || correctAns.split(',').includes(key)
        let optClass = ''
        if (isUser && isCorrect) optClass = 'correct'
        else if (isUser && !isCorrect) optClass = 'wrong'
        else if (!isUser && isCorrect) optClass = 'missed'
        return { ...opt, key, _optClass: optClass, _isUser: isUser, _isCorrect: isCorrect, _label: String.fromCharCode(65 + i) }
      })
      return { ...a, _status: status, _options: opts }
    })
    const correctCount = result.correct || answers.filter(a => a._status === 'correct').length
    // For practice: wrong + unanswered = total wrong display
    let wrongCount = result.wrong ?? answers.filter(a => a._status === 'wrong').length
    if (result.unanswered) wrongCount += result.unanswered
    const answerCount = answers.length

    this.setData({
      result: { ...result, answers, earnedScore, maxScore, correctCount, wrongCount, durationText: '不计时' },
      answerCount, correctCount, wrongCount, scorePercent, passed: false, isPractice: true, loading: false
    }, () => this.refreshSpeakText())
  },

  async loadResult() {
    this.setData({ loading: true })
    try {
      const res = await api.getTestResult(this.data.testId, this.data.attemptId)
      console.log('[test-result] API response:', res)
      const result = res.data || res

      // Backend returns: total_score (earned), max_score, is_passed, answers, start_time, submit_time
      console.log('[test-result] answers:', result.answers?.length, 'items')
      if (result.answers) {
        result.answers.forEach(a => {
          console.log(`  q${a.question_id}: answered=${a.user_answer} correct=${a.is_correct} score=${a.score_awarded}`)
        })
      }
      const earnedScore = result.total_score || 0
      const maxScore = result.max_score || 100
      const scorePercent = maxScore > 0 ? Math.round(earnedScore / maxScore * 100) : 0
      const passed = result.is_passed || false

      const rawAnswers = result.answers || result.questions || []
      // Pre-compute status + option display for each answer (avoid WXML method call issues)
      const answers = rawAnswers.map(a => {
        const status = a.is_correct === true ? 'correct' : a.is_correct === false ? 'wrong' : 'unanswered'
        const userAns = a.user_answer || ''
        const correctAns = a.correct_answer || ''
        // Pre-compute option states
        const opts = (a.options || a.choices || []).map((opt, i) => {
          const key = opt.key || opt.value || ''
          const isUser = userAns === key || (typeof userAns === 'string' && userAns.split(',').includes(key))
          const isCorrect = correctAns === key || (typeof correctAns === 'string' && correctAns.split(',').includes(key))
          let optClass = ''
          if (isUser && isCorrect) optClass = 'correct'
          else if (isUser && !isCorrect) optClass = 'wrong'
          else if (!isUser && isCorrect) optClass = 'missed'
          return { ...opt, _optClass: optClass, _isUser: isUser, _isCorrect: isCorrect, _label: String.fromCharCode(65 + i) }
        })
        return { ...a, _status: status, _options: opts }
      })
      const correctCount = answers.filter(a => a._status === 'correct').length
      const answerCount = answers.length
      const wrongCount = answers.filter(a => a._status === 'wrong').length

      // Compute duration from timestamps
      const startTime = result.start_time ? new Date(result.start_time) : null
      const submitTime = result.submit_time ? new Date(result.submit_time) : null
      const durationSec = (startTime && submitTime) ? Math.round((submitTime - startTime) / 1000) : 0
      const durationMin = Math.floor(durationSec / 60)
      const durationSecRem = durationSec % 60
      const durationText = durationMin > 0 ? `${durationMin}分${durationSecRem}秒` : `${durationSecRem}秒`

      this.setData({
        result: { ...result, answers, earnedScore, maxScore, correctCount, wrongCount, durationText },
        answerCount, correctCount, wrongCount, scorePercent, passed, isPractice: false, loading: false
      }, () => this.refreshSpeakText())
    } catch (e) {
      wx.showToast({ title: '加载成绩失败', icon: 'none' })
      this.setData({ loading: false })
    }
  },

  /** 关怀模式:0 成绩总览 → 1..N 每题(与页面的 qIdx+1 对应,最多念前 10 题) */
  refreshSpeakText() {
    const r = this.data.result
    if (!r) return
    const head = speak.testResultText({
      score: r.earnedScore,
      isPractice: this.data.isPractice,
      passed: this.data.passed,
      correctCount: this.data.correctCount,
      wrongCount: this.data.wrongCount
    })
    const parts = [head]
    ;(r.answers || []).slice(0, 10).forEach((a, i) => {
      const state = a._status === 'correct' ? '答对了' : a._status === 'wrong' ? '答错了' : '没有作答'
      parts.push('第' + (i + 1) + '题，' + state + '。')
    })
    this.setData({
      speakParts: parts.map((text) => ({ text })),
      speakText: head
    })
  },

  onBackToList() {
    wx.navigateBack()
  },

  onUnload() {
    this.closeAnalysis()
  },

  // ── AI 解析：底部弹层 + 流式（后端按题缓存，同一题第二次秒回） ──────────
  onAiAnalysis(e) {
    const qid = e.currentTarget.dataset.qid
    if (!qid) return
    this.startAnalysis(qid)
  },

  startAnalysis(questionId) {
    this.closeAnalysis() // 先断开上一次
    this.analysisQid = questionId // 供「重新生成」使用
    this.setData({
      sheetShow: true,
      sheetText: '',
      sheetLoading: true,
      sheetStreaming: false,
      sheetHasBank: false,
      sheetFailed: false,
    })

    const conn = streamNdjson({
      url: '/ai/question-analysis/stream',
      data: { question_id: questionId },
      onDelta: (text) => {
        this.setData({
          sheetText: this.data.sheetText + text,
          sheetLoading: false,
          sheetStreaming: true,
        })
      },
      onDone: (payload) => {
        this.setData({
          sheetStreaming: false,
          sheetLoading: false,
          sheetHasBank: !!(payload && payload.has_bank_analysis),
        })
      },
      onError: (err) => {
        // 流式失败（网络异常 / 接口不可用）→ 退一步用非流式接口再试一次
        this.setData({ sheetStreaming: false })
        this.fallbackAnalysis(questionId, (err && err.message) || '')
      },
    })

    this.analysisConn = conn
    // 老基础库不支持分块：回退非流式接口
    if (conn.unsupported) this.fallbackAnalysis(questionId)
  },

  onAiAnalysisRetry() {
    if (this.analysisQid) this.startAnalysis(this.analysisQid)
  },

  async fallbackAnalysis(questionId, errorMessage) {
    try {
      const res = await api.getQuestionAnalysis(questionId)
      const text = (res && res.analysis) || ''
      this.setData({
        sheetText: text,
        sheetLoading: false,
        sheetStreaming: false,
        sheetFailed: !text,
        sheetHasBank: !!(res && res.has_bank_analysis),
      })
      if (!text) wx.showToast({ title: 'AI 暂时没给出解析，请稍后再试', icon: 'none' })
    } catch (err) {
      this.setData({ sheetLoading: false, sheetStreaming: false, sheetFailed: true })
      if (errorMessage) wx.showToast({ title: errorMessage, icon: 'none' })
    }
  },

  onCloseSheet() {
    this.closeAnalysis()
    this.setData({ sheetShow: false })
  },

  onCopySheet() {
    if (!this.data.sheetText) return
    wx.setClipboardData({
      data: this.data.sheetText,
      success: () => wx.showToast({ title: '已复制', icon: 'none' }),
    })
  },

  closeAnalysis() {
    if (this.analysisConn) {
      try {
        this.analysisConn.abort()
      } catch (err) {
        // 忽略：请求可能已经结束
      }
      this.analysisConn = null
    }
  },

  analysisConn: null, // AI 解析的流式连接（关闭弹层时中断）

  getOptionLabel(index) {
    return String.fromCharCode(65 + index)
  },

  isUserAnswer(question, optionValue) {
    const answer = question.user_answer || question.selected_answer
    if (!answer) return false
    if (question.question_type === 'multi_choice' || question.question_type === 'multi') {
      return Array.isArray(answer) && answer.includes(optionValue)
    }
    return answer === optionValue
  },

  isCorrectAnswer(question, optionValue) {
    const answer = question.correct_answer
    if (!answer) return false
    if (question.question_type === 'multi_choice' || question.question_type === 'multi') {
      return Array.isArray(answer) && answer.includes(optionValue)
    }
    return answer === optionValue
  },

  getOptionClass(question, optionValue) {
    const userSelected = this.isUserAnswer(question, optionValue)
    const isCorrect = this.isCorrectAnswer(question, optionValue)
    if (userSelected && isCorrect) return 'correct'
    if (userSelected && !isCorrect) return 'wrong'
    if (!userSelected && isCorrect) return 'missed'
    return ''
  },

  isQuestionCorrect(question) {
    // Returns true/false/null (null = unanswered)
    if (question.is_correct === true) return true
    if (question.is_correct === false) return false
    return null
  }
})
