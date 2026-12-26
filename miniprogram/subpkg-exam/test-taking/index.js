const api = require('../../services/api')
const { questionOptions, answerKeys } = require('../../utils/question-options')
const { streamNdjson } = require('../../utils/stream')
const tts = require('../../utils/tts')
const careModeUtil = require('../../utils/care-mode')
// 选项字母:纯函数在 utils/option-label.js(真机上"圈里空白"就是没先转数字,见那里的注释)
const { optionLabel, withLabels } = require('../../utils/option-label')

// ⚠️ 相对路径纠正：计划写的是 require('../../../behaviors/voice-quiz')，多了一层「..」——
//    本文件在 miniprogram/subpkg-exam/test-taking/，正确路径是 ../../behaviors/。
// 说明：behaviors/voice-quiz.js 顶层只导出 Behavior（纯逻辑在 utils/voice-quiz-core.js），
//    所以这里是**字面量** require，definitions.test.js 的 A 段白名单校验据此正常通过。
const voiceQuiz = require('../../behaviors/voice-quiz')

Page({
  behaviors: [require('../../behaviors/care-mode'), voiceQuiz],
  data: {
    testId: '',
    attemptId: '',
    mode: '',          // 'practice' or '' (normal exam)
    questions: [],
    practiceMessage: '',
    examMessage: '',
    currentIndex: 0,
    currentQuestion: null,
    answers: {},       // { questionId: answerValue }
    markedQuestions: {},// { questionId: true } — has been answered
    reviewMarks: {},   // { questionId: true } — marked for review (long press)
    revealed: {},      // { questionId: true } — 自主练习已核对过对错（核对后锁定该题）
    // AI 解析底部弹层
    sheetShow: false,
    sheetText: '',
    sheetLoading: false,
    sheetStreaming: false,
    sheetHasBank: false,
    sheetFailed: false,
    remainingSeconds: 0,
    timerText: '',
    submitting: false,
    showNavigator: false,
    questionCount: 0,
    answeredCount: 0,
    scrollTop: 0,
    // 语音模式：状态机那侧（behaviors/voice-quiz）维护 voiceMode/voicePhase/voicePick/
    // voiceHint/showStem，这里只补状态机要读写的重试次数与状态条主文案。
    voiceRetryCount: 0,
    voiceMainText: '语音模式',
  },

  timerInterval: null,
  analysisConn: null, // AI 解析的流式连接（关闭弹层时中断）

  onLoad(options) {
    const mode = options.mode || ''
    this.setData({ mode })

    if (mode === 'practice') {
      this.loadPracticeQuestions()
      return
    }

    const testId = options.test_id
    const attemptId = options.attempt_id
    if (testId && attemptId) {
      this.setData({ testId, attemptId })
      this.loadQuestions()
    }
  },

  // ===== Practice Mode =====
  async loadPracticeQuestions() {
    if (this._loadingPractice || this.data.questions.length) return
    this._loadingPractice = true
    this.setData({ practiceMessage: '' })
    try {
      const res = await api.getRandomQuestions(100)
      const rawQuestions = res.data || res || []
      if (!rawQuestions.length) {
        this.setData({ practiceMessage: '暂无可用练习题，请稍后再试。' })
        return
      }
      const questions = rawQuestions.map(q => {
        const options = questionOptions(q)
        const correctKeys = answerKeys(q.correct_answer, q.question_type, options)
        return {
          ...q,
          question_type: q.question_type || 'single_choice',
          stem: q.stem || '',
          options: withLabels(options),
          _options: withLabels(options.map(o => ({
            ...o,
            _selected: false,
            _isCorrect: correctKeys.includes(o.key),
          }))),
        }
      })
      this.setData({
        questions,
        questionCount: questions.length,
        currentQuestion: questions[0] || null,
      })
      this.maybeAutoRead()
    } catch (e) {
      this.setData({ practiceMessage: '加载练习题失败，请重试。' })
    } finally {
      this._loadingPractice = false
    }
  },

  onUnload() {
    this._unloaded = true
    this.stopTimer()
    this.closeAnalysis()
    tts.stopAll()   // 关怀模式读题语音:离开页面必须停止
  },

  onHide() {
    // Keep timer running in background
  },

  onShow() {
    careModeUtil.applyCare(this)
    if (this.data.remainingSeconds > 0 && !this.timerInterval) {
      this.startTimer()
    }
  },

  async loadQuestions() {
    if (this._loadingExam || this.data.questions.length) return
    this._loadingExam = true
    this.setData({ examMessage: '' })
    try {
      // 新领试卷只取一次。再次进入必须读当前用户的原答卷，不能重新开考或复用旧进度。
      const { testId, attemptId } = this.data
      const app = getApp()
      let exam = app.globalData.currentExam
      if (exam && String(exam.attemptId) === String(attemptId) &&
          String(exam.testId) === String(testId) && exam.questions && exam.questions.length) {
        app.globalData.currentExam = null
      } else {
        const res = await api.getAttempts(testId)
        if (this._unloaded) return
        const attempts = res.items || res.data || res
        exam = attempts.find(a => String(a.id || a.attempt_id) === String(attemptId) &&
          (a.test_id == null || String(a.test_id) === String(testId)))
        if (exam && (exam.status === 'submitted' || exam.status === 'graded')) {
          wx.redirectTo({ url: `/subpkg-exam/test-result/index?test_id=${testId}&attempt_id=${attemptId}` })
          return
        }
        if (!exam || exam.status !== 'in_progress' || !exam.questions || !exam.questions.length) {
          this.setData({ examMessage: '未找到可继续的答卷，请返回考试中心查看。' })
          return
        }
      }

      const answers = {}
      const markedQuestions = {}
      const questions = exam.questions.map(q => {
        const type = q.question_type || q.type || 'single_choice'
        const opts = questionOptions(q)
        const keys = answerKeys(q.user_answer, type, opts)
        if (keys.length) {
          answers[q.id] = type === 'multi_choice' || type === 'multi' ? keys : keys[0]
          markedQuestions[q.id] = true
        }
        // 按原卷选项顺序展示，只恢复本人已保存的选择。
        return {
          id: q.id, question_type: type, stem: q.stem || q.content || q.question || '',
          options: withLabels(opts),
          _options: withLabels(opts.map(o => ({ ...o, _selected: keys.includes(o.key) }))),
          score: q.score || 0
        }
      })
      const firstBlank = questions.findIndex(q => !markedQuestions[q.id])
      const currentIndex = firstBlank < 0 ? 0 : firstBlank
      this._deadline = exam.end_time_limit ? Date.parse(exam.end_time_limit) :
        exam.duration_minutes ? Date.parse(exam.start_time) + exam.duration_minutes * 60000 : 0
      if (!Number.isFinite(this._deadline)) throw Error('无效的考试时间')
      const remainingSeconds = Math.max(0, Math.ceil((this._deadline - Date.now()) / 1000))
      this.setData({
        questions, answers, markedQuestions, answeredCount: Object.keys(answers).length,
        questionCount: questions.length, currentIndex, currentQuestion: questions[currentIndex],
        remainingSeconds, timerText: this.formatTimer(remainingSeconds)
      })
      if (this._deadline && !remainingSeconds) return this.autoSubmit()
      this.maybeAutoRead()
      if (remainingSeconds > 0) this.startTimer()
    } catch (e) {
      if (!this._unloaded) this.setData({ examMessage: '加载答卷失败，请重试。' })
    } finally {
      this._loadingExam = false
    }
  },

  shuffleArray(arr) {
    const a = [...arr]
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]]
    }
    return a
  },

  // Timer
  startTimer() {
    this.stopTimer()
    this.timerInterval = setInterval(() => {
      let remaining = this._deadline ? Math.ceil((this._deadline - Date.now()) / 1000) : this.data.remainingSeconds - 1
      if (remaining <= 0) {
        remaining = 0
        this.stopTimer()
        this.autoSubmit()
      }
      this.setData({
        remainingSeconds: remaining,
        timerText: this.formatTimer(remaining)
      })
    }, 1000)
  },

  stopTimer() {
    if (this.timerInterval) {
      clearInterval(this.timerInterval)
      this.timerInterval = null
    }
  },

  formatTimer(seconds) {
    const h = Math.floor(seconds / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    const s = seconds % 60
    if (h > 0) {
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    }
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  },

  shuffleArray(arr) {
    const a = [...arr]
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]]
    }
    return a
  },

  // Auto-submit when time is up
  async autoSubmit() {
    wx.showModal({
      title: '时间到',
      content: '考试时间已到，系统将自动提交。',
      showCancel: false,
      success: () => {
        this.submitTest()
      }
    })
  },

  // Question Navigation
  onPrevQuestion() {
    if (this.data.currentIndex > 0) {
      const index = this.data.currentIndex - 1
      this.setData({
        currentIndex: index,
        currentQuestion: this.data.questions[index]
      })
      this.scrollToTop()
      this.maybeAutoRead()
    }
  },

  onNextQuestion() {
    if (this.data.currentIndex < this.data.questions.length - 1) {
      const index = this.data.currentIndex + 1
      this.setData({
        currentIndex: index,
        currentQuestion: this.data.questions[index]
      })
      this.scrollToTop()
      this.maybeAutoRead()
    }
  },

  onJumpQuestion(e) {
    const index = parseInt(e.currentTarget.dataset.index)
    this.setData({
      currentIndex: index,
      currentQuestion: this.data.questions[index],
      showNavigator: false
    })
    // Scroll question area to top
    this.scrollToTop()
    this.maybeAutoRead()
  },

  // ── 关怀模式:自动读题 ────────────────────────────────────────────────

  /** 切题后自动朗读题干(仅关怀模式且开启自动读题时) */
  maybeAutoRead() {
    if (!this.data.careMode || !this.data.careAutoRead) return
    const q = this.data.currentQuestion
    if (!q) return
    const text = q.stem || q.content || q.question || ''
    if (!text) return
    this.readStem(text)
  },

  readStem(text) {
    tts.stopAll()   // 打断上一题的语音
    tts.play(text, {
      onError: () => {},   // 朗读失败静默处理,不打断答题
    })
  },

  /** 手动重读当前题目 */
  onReplayStem() {
    const q = this.data.currentQuestion
    if (!q) return
    const text = q.stem || q.content || q.question || ''
    if (text) this.readStem(text)
  },

  onToggleReviewMark(e) {
    const index = parseInt(e.currentTarget.dataset.index)
    const question = this.data.questions[index]
    if (!question) return
    const reviewMarks = { ...this.data.reviewMarks }
    if (reviewMarks[question.id]) {
      delete reviewMarks[question.id]
    } else {
      reviewMarks[question.id] = true
    }
    this.setData({ reviewMarks })
  },

  scrollToTop() {
    // Trigger scroll via data + next tick reset to allow re-trigger
    this.setData({ scrollTop: this.data.scrollTop === 0 ? 1 : 0 })
  },

  toggleNavigator() {
    this.setData({ showNavigator: !this.data.showNavigator })
  },

  // 自主练习：核对当前题（对错 + 正确答案 + 解析），核对后锁定该题
  onRevealAnswer() {
    const question = this.data.currentQuestion
    if (!question || this.data.mode !== 'practice') return

    const ans = this.data.answers[question.id]
    const correctKeys = answerKeys(question.correct_answer, question.question_type, question.options)
    // 兜底：后端若未返回答案（例如服务未更新），不要显示「回答错误，正确答案：」这种空话
    if (!correctKeys.length) {
      wx.showToast({ title: '这道题暂未返回答案，请稍后再试', icon: 'none' })
      return
    }
    const userKeys = Array.isArray(ans) ? ans.map(String) : (ans ? [String(ans)] : [])
    const isCorrect = correctKeys.length > 0 &&
      userKeys.length === correctKeys.length &&
      userKeys.every(k => correctKeys.indexOf(k) > -1)

    const correctTexts = (question.options || [])
      .filter(opt => correctKeys.indexOf(String(opt.key || opt.value)) > -1)
      .map(opt => opt.text || opt.label || opt.content || '')

    const updated = {
      ...question,
      _options: withLabels((question.options || []).map(opt => ({
        ...opt,
        _isCorrect: correctKeys.indexOf(String(opt.key || opt.value)) > -1,
      }))),
      _isCorrect: isCorrect,
      _resultText: isCorrect
        ? '回答正确'
        : '回答错误，正确答案：' + (correctTexts.join('、') || correctKeys.join('、')),
    }
    const questions = this.data.questions.map(q => (q.id === question.id ? updated : q))

    this.setData({
      revealed: { ...this.data.revealed, [question.id]: true },
      questions,
      currentQuestion: updated,
    })
  },

  // ── AI 解析：底部弹层 + 流式（后端按题缓存，同一题第二次秒回） ──────────
  onAiAnalysis() {
    const question = this.data.currentQuestion
    if (!question) return
    this.startAnalysis(question.id)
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

  // Answer Handling
  onAnswerTap(e) {
    if (this._deadline && Date.now() >= this._deadline) return
    const question = this.data.currentQuestion
    if (!question) return

    // 练习模式：已经核对过对错的题不允许再改答案
    if (this.data.mode === 'practice' && this.data.revealed[question.id]) return

    const value = e.currentTarget.dataset.value
    if (!value) {
      console.log('[onAnswerTap] no value, dataset:', e.currentTarget.dataset)
      return
    }
    // Ensure value is a plain string
    const answerKey = String(value)

    const qType = question.question_type || question.type
    let newAnswers = { ...this.data.answers }

    if (qType === 'multi_choice' || qType === 'multi') {
      const current = [...(newAnswers[question.id] || [])]
      const idx = current.indexOf(answerKey)
      if (idx > -1) {
        current.splice(idx, 1)
      } else {
        current.push(answerKey)
      }
      newAnswers[question.id] = current
    } else {
      newAnswers[question.id] = answerKey
    }
    console.log('[onAnswerTap] question:', question.id, 'type:', qType, 'answer:', newAnswers[question.id])

    // Update question's selection state — pre-compute _selected on each option for WXML
    const isMulti = qType === 'multi_choice' || qType === 'multi'
    const ans = newAnswers[question.id]
    const updatedQuestion = {
      ...question,
      _options: withLabels((question.options || []).map(opt => ({
        ...opt,
        _selected: isMulti
          ? (Array.isArray(ans) && ans.includes(opt.key || opt.value))
          : (ans === (opt.key || opt.value))
      })))
    }
    const questions = this.data.questions.map(q =>
      q.id === question.id ? updatedQuestion : q
    )

    const answeredCount = Object.values(newAnswers).filter(v =>
      Array.isArray(v) ? v.length > 0 : (v !== undefined && v !== null && v !== '')
    ).length

    this.setData({
      answers: newAnswers,
      questions,
      currentQuestion: questions.find(q => q.id === question.id),
      markedQuestions: { ...this.data.markedQuestions, [question.id]: true },
      answeredCount
    })

    // Only save per-answer for formal exams
    if (this.data.mode !== 'practice') {
      this.saveAnswer(question.id, newAnswers[question.id])
    }
  },

  async saveAnswer(questionId, answerValue) {
    try {
      const userAnswer = Array.isArray(answerValue) ? answerValue.join(',') : String(answerValue)
      console.log('[saveAnswer]', { questionId, answerValue, userAnswer, testId: this.data.testId, attemptId: this.data.attemptId })
      const res = await api.submitAnswer(this.data.testId, this.data.attemptId, {
        question_id: questionId,
        user_answer: userAnswer
      })
      console.log('[saveAnswer] response:', res)
    } catch (e) {
      console.error('[saveAnswer] FAILED:', e)
      wx.showToast({ title: '保存答案失败: ' + (e.message || '网络错误'), icon: 'none' })
    }
  },

  // Check if an option is selected
  isOptionSelected(question, optionValue) {
    const answer = this.data.answers[question.id]
    if (!answer) return false
    const qType = question.question_type || question.type
    if (qType === 'multi_choice' || qType === 'multi') {
      return Array.isArray(answer) && answer.includes(optionValue)
    }
    return answer === optionValue
  },

  getOptionLabel(index) {
    // ⚠️ 不能写 String.fromCharCode(65 + index):下标若是字符串 '0',65 + '0' = '650',
    //    fromCharCode(650) 是个字体里没有的怪字符 —— 真机上表现为**选项圈里空白**。
    return optionLabel(index)
  },

  // Submit Test / Practice
  onConfirmSubmit() {
    if (!this.data.questions.length) return
    const unanswered = this.data.questionCount - this.data.answeredCount

    if (this.data.mode === 'practice') {
      wx.showModal({
        title: '提交练习',
        content: unanswered > 0 ? `还有 ${unanswered} 题未作答，确定提交吗？` : `已答完 ${this.data.questionCount} 题，确定提交吗？`,
        success: (res) => { if (res.confirm) this.submitPractice() }
      })
      return
    }

    wx.showModal({
      title: '确认交卷',
      content: unanswered > 0 ? `还有 ${unanswered} 题未作答，确定要提交吗？` : '确定要提交试卷吗？',
      success: (res) => { if (res.confirm) this.submitTest() }
    })
  },

  async submitPractice() {
    if (this.data.submitting || !this.data.questions.length) return
    this.setData({ submitting: true })
    try {
      const formatted = {}
      Object.keys(this.data.answers).forEach(qid => {
        const v = this.data.answers[qid]
        formatted[qid] = Array.isArray(v) ? v.join(',') : String(v)
      })
      const questionIds = this.data.questions.map(q => q.id)
      const result = await api.submitPractice({ answers: formatted, question_ids: questionIds })
      const r = result.data || result
      const app = getApp()
      app.globalData.practiceResult = r
      this.setData({ submitting: false })
      wx.redirectTo({ url: '/subpkg-exam/test-result/index?mode=practice' })
    } catch (e) {
      this.setData({ submitting: false })
      if (e.statusCode === 409) {
        wx.showModal({
          title: '练习题已更新',
          content: (e.message || '本次练习含已停用的题目。') + '\n重新练习会换一组题，当前作答不会计入成绩。',
          confirmText: '重新练习',
          cancelText: '暂不重开',
          success: res => {
            if (res.confirm) wx.redirectTo({ url: '/subpkg-exam/test-taking/index?mode=practice' })
          }
        })
        return
      }
      wx.showToast({ title: '提交失败: ' + (e.message || ''), icon: 'none' })
    }
  },

  async submitTest() {
    if (this.data.submitting) return
    this.setData({ submitting: true })
    try {
      await api.submitTest(this.data.testId, this.data.attemptId)
      this.stopTimer()
      wx.redirectTo({
        url: `/subpkg-exam/test-result/index?test_id=${this.data.testId}&attempt_id=${this.data.attemptId}`
      })
    } catch (e) {
      this.setData({ submitting: false })
      const errMsg = e.message || '提交失败'
      if (errMsg.includes('已提交') || errMsg.includes('无法重复')) {
        this.stopTimer()
        wx.redirectTo({ url: `/subpkg-exam/test-result/index?test_id=${this.data.testId}&attempt_id=${this.data.attemptId}` })
      } else {
        wx.showModal({ title: '提交失败', content: errMsg + '\n\n请重试，或返回后重新进入', showCancel: false })
      }
    }
  },

  // Prevent accidental back
  onBackPress() {
    wx.showModal({
      title: '确认离开',
      content: '离开考试页面将可能导致数据丢失，确定要离开吗？',
      success: (res) => {
        if (res.confirm) {
          wx.navigateBack()
        }
      }
    })
  },

  // ── 语音模式（免手听题答题）：页面只做「皮」────────────────────────────
  //    状态机 / 播放 / 录音 / 上传都在 behaviors/voice-quiz.js；这里只做两件事：
  //    ① 把本页的题目数据喂给状态机（下面这几个 voiceXxx 钩子）；
  //    ② 把状态机的动作落回**既有**答题入口（onAnswerTap / onNextQuestion / onPrevQuestion）。
  //    判分、进度、交卷、计时逻辑一行都没有改。

  /** 页面语义 → 状态机 mode：本页 mode 是 'practice'（自主练习）或 ''（正式考试） */
  voiceMode2() {
    if (this.data.mode === 'practice') return 'practice'
    if (this.data.mode === 'review') return 'review'
    return 'exam'
  },

  /** 题型 → 状态机 qtype（多选题/判断题的两种写法都兼容，与 WXML 里的判断一致） */
  voiceQtype() {
    const q = this.data.currentQuestion || {}
    const t = q.question_type || q.type || 'single_choice'
    if (t === 'multi' || t === 'multi_choice') return 'multi_choice'
    if (t === 'boolean' || t === 'true_false') return 'true_false'
    return 'single_choice'
  },

  voiceQuestionText() { return this.voiceTexts().question },

  /** 状态机要朗读的整段文案：第 N 题 + 题干 + 各选项（「A。xxx」） */
  voiceTexts() {
    const q = this.data.currentQuestion || {}
    const stem = q.content || q.stem || q.question || ''
    const opts = (q._options || q.options || []).map((o, i) =>
      this.getOptionLabel(i) + '。' + (o.text || o.label || o.content || o))
    // 状态条主文案（计划缺口，已补）：计划只给了 voiceMainTextOf，没说谁来调。状态机每次要
    // 「播一句话」之前都会先来这里取文案（behavior 的 runActions 里 play/askManual 两个分支），
    // 而此时它的 setData 已经落过（voicePhase / voicePick 都是新的）—— 顺着这个固定调用点把
    // 主文案同步好，页面就不必去改 behavior 内部的 setData / dispatch。
    this.syncVoiceStatusText()
    // Task 6：说「交卷 / 提交」时状态机只会播一句提示（绝不提交），说什么由页面给 ——
    // 只有页面知道自己在正式考试还是练习，文案必须不同。
    const manualConfirm = this.data.mode === 'practice'
      ? '提交需要你自己点一下'
      : '交卷需要手动确认，请点右下角交卷'
    return { question: '第 ' + (this.data.currentIndex + 1) + ' 题。' + stem + '。' + opts.join('。'), manualConfirm }
  },

  syncVoiceStatusText() {
    const phase = this.data.voicePhase
    const patch = {}
    const text = this.voiceMainTextOf(phase, this.data.voicePick)
    if (text !== this.data.voiceMainText) patch.voiceMainText = text
    // Task 4b Step 3：「只看状态」面板的 26rpx 小灰字就是 voiceHint，和主文案同一处同步，
    // 免得 phase 已经翻页、副文案还停在上一句（状态机只在 dispatch 里重写 voiceHint）。
    const hint = this.voiceHintOf(phase)
    if (hint !== this.data.voiceHint) patch.voiceHint = hint
    if (patch.voiceMainText !== undefined || patch.voiceHint !== undefined) this.setData(patch)
  },

  /** 副文案：与 behaviors/voice-quiz.js 的 hintFor() 逐条一致（状态条与只看状态面板共用同一句） */
  voiceHintOf(phase) {
    // ⚠️ Task 17：reading 阶段有两种提示，取决于「自动听」开关 —— 与 behaviors/voice-quiz.js
    //    的 hintFor(phase, voiceAuto) 必须逐字一致，否则这一处会把状态机刚写下的
    //    「按住说答案」覆盖回去（本文件 voiceTexts() 里会同步副文案）。
    if (phase === 'reading') {
      return this.data.voiceAuto ? '读完自动听 5 秒' : '按住说答案'
    }
    return {
      reading: '读完自动开始听 5 秒',
      listening: '说 A / B / C / D',
      recognizing: '正在识别…',
      fixing: '3 秒内可以改',
      waiting: '说「再说一遍」或「下一题」',
      revealed: '说「重答」可以重做',
    }[phase] || ''
  },

  /** 语音解析要匹配的选项（key 必须和 WXML / onAnswerTap 用的一致，才落得准） */
  voiceOptions() {
    const q = this.data.currentQuestion || {}
    return (q._options || q.options || []).map((o, i) => ({
      key: o.key || o.value || this.getOptionLabel(i),
      text: o.text || o.label || o.content || o,
    }))
  },

  /** 把识别结果落到答案上：复用既有点选入口，判分 / 进度 / 保存 / 统计完全一致 */
  voiceCommit(indexes) {
    const q = this.data.currentQuestion
    if (!q) return
    const opts = this.voiceOptions()
    const wanted = (indexes || []).map((i) => (opts[i] || {}).key).filter(Boolean)
    const isMulti = q.question_type === 'multi_choice' || q.question_type === 'multi'
    if (!isMulti) {
      // 单选是赋值语义：纠错窗里说 D 就是改成 D
      if (wanted.length) this.tapOption(wanted[wanted.length - 1])
      return
    }
    // 计划缺口（已补）：多选时状态机给的是「本题答案的完整集合」，而 onAnswerTap 是**切换**
    // 语义 —— 原稿逐个 tap 会让上一次的选择残留（听到 A、C 后改说 B，会变成 A、B、C）。
    // 这里先取消多余的、再补上缺的，保证落下的答案与该集合严格一致。
    const cur = this.data.answers[q.id]
    const selected = Array.isArray(cur) ? cur.map(String) : (cur ? [String(cur)] : [])
    selected.filter((k) => wanted.indexOf(k) < 0).forEach((k) => this.tapOption(k))
    wanted.filter((k) => selected.indexOf(k) < 0).forEach((k) => this.tapOption(k))
  },

  /** 用假事件复用既有点选入口（onAnswerTap 只读 currentTarget.dataset.value） */
  tapOption(key) {
    this.onAnswerTap({ currentTarget: { dataset: { value: key } } })
  },

  voiceGoto(delta) {
    // ⚠️ Task 15:「听到：X」只属于**当前这一题**。翻页时不清掉,下一题读题期间还挂着
    //    上一题的原文(界面会同时说「正在读题…」和「听到：西」,自相矛盾)。
    //    故意**不**在 behavior 的 play 分支清:同一题"没听清自动重念"时,那句
    //    「听到：西区」正是用户最需要看见的东西(解释它为什么又念了一遍)。
    this.setData({ voiceHeard: '' })
    if (delta > 0) this.onNextQuestion()
    else this.onPrevQuestion()
  },

  /**
   * 练习模式：说「查看对错」→ 只做「调用既有逻辑」——核对入口就是 onRevealAnswer()
   * （判分、正确答案、解析、核对后锁定该题，一条都不新增）。正式考试不认这个指令。
   */
  voiceReveal() {
    if (this.data.mode !== 'practice') return
    this.onRevealAnswer()
  },

  /**
   * 练习模式：说「重答」→ 清空本题的作答与核对结果（练习允许反复重答）。
   * 只把本页 data 恢复成「本题未作答」，判分/交卷/计时一行没改；
   * 重念题目由状态机的 retry 动作负责（dispatch 已经给了 ['retry','play']），
   * 所以这里**不能**再 this.dispatch 一次，否则题目会被念两遍。
   */
  voiceRetry() {
    if (this.data.mode !== 'practice') return
    const q = this.data.currentQuestion
    if (!q) return

    const answers = { ...this.data.answers }
    delete answers[q.id]
    const revealed = { ...this.data.revealed }
    delete revealed[q.id]
    const markedQuestions = { ...this.data.markedQuestions }
    delete markedQuestions[q.id]
    // 与 onAnswerTap 第 533-535 行同一算法：答案没了，进度必须跟着回退（否则「已答 3 题」是假的）
    const answeredCount = Object.values(answers).filter(v =>
      Array.isArray(v) ? v.length > 0 : (v !== undefined && v !== null && v !== '')
    ).length
    // 选项高亮（_selected）也要清掉：onRevealAnswer 之后 _selected 已丢，
    // 但没说「查看对错」直接说「重答」时它还留在选项上（WXML:122/134 会画成已选）
    const questions = this.data.questions.map(item => item.id === q.id
      ? { ...item, _options: withLabels((item.options || []).map(opt => ({ ...opt, _selected: false }))) }
      : item)

    this.setData({
      answers,
      revealed,
      markedQuestions,
      answeredCount,
      questions,
      currentQuestion: questions.find(item => item.id === q.id) || q,
      voicePick: [],
    })
  },

  /** 状态条主文案（由 voiceTexts 在每次派发之后同步一次） */
  voiceMainTextOf(phase, pick) {
    const opts = this.voiceOptions()
    const keys = (pick || []).map((i) => opts[i]).filter(Boolean).map((o) => o.key)
    return {
      reading: '正在读题…', listening: '正在听…', recognizing: '正在识别…',
      fixing: keys.length ? ('听到 ' + keys.join('、')) : '听到了',
      waiting: '没听清，再说一遍', revealed: '已读出结果',
    }[phase] || '语音模式'
  }
})
