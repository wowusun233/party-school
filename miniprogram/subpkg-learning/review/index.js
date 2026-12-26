const { beijingTime, askTutor, related } = require('../../utils/study-links')
const api = require('../../services/api')
const { reviewVersion } = require('../../services/review-signal')
const { questionOptions, answerKeys } = require('../../utils/question-options')
const careModeUtil = require('../../utils/care-mode')
const tts = require('../../utils/tts')
const { buildQueueScript, summarize, cardIntroText, pickBodyText } = require('../../utils/voice-review')
const voiceQuiz = require('../../behaviors/voice-quiz')

const TABS = [
  { key: 'all', label: '全部复习' }, { key: 'quiz', label: '错题回顾' },
  { key: 'card', label: '知识卡片' }, { key: 'mastered', label: '已掌握' }
]

// WXML 的表达式不支持方法调用（写 quiz.selected.indexOf(x) 不会生效），
// 所以选中态/正确态一律在 JS 里算成布尔字段，模板只做属性读取。
function markOptions(options, selectedKeys, correctAnswer, questionType, showRight) {
  const keys = showRight ? answerKeys(correctAnswer, questionType, options) : []
  return (options || []).map(o => ({
    key: String(o.key), text: String(o.text),
    on: selectedKeys.includes(String(o.key)), right: keys.includes(String(o.key))
  }))
}

Page({
  // 本页是 Page(不是 Component)，按项目既有惯例挂 behavior：
  //   care-mode      —— 只给 careMode / careRootClass 绑一个初始值(applyCare 仍由 onShow 显式调);
  //   voice-quiz     —— 直接导出 Behavior 本身(纯逻辑在 utils/voice-quiz-core.js)。
  behaviors: [require('../../behaviors/care-mode'), voiceQuiz],

  onShow() {
    careModeUtil.applyCare(this)
    const { saving, quiz, reviewVoiceMode, batch } = this.data
    if (this._reviewVersion !== undefined && this._reviewVersion !== reviewVersion() &&
        !saving && !quiz && !reviewVoiceMode && !batch) return this.load()
  },

  // 离开就收尾(切页 / 跳文章 / 切后台)：停播放 + 丢录音 + 关屏幕常亮。
  // 队列进度留在 reviewIndex 上 —— 回来时入口行显示「继续语音复习 · 第 N/M 项」，
  // **不自动接着念**(突然出声会吓人)，用户点一下才继续。
  onHide() {
    this.pauseReviewVoice()
  },

  onUnload() {
    this.voiceTeardown()
  },

  data: {
    tabs: TABS, tab: 'all', topic: '', expanded: false, batch: false,
    completed: 0, todayTotal: 0, progress: 0, dueQuizzes: 0, masteredCount: 0,
    future: [], available: 0, summary: null, saving: false,
    loading: true,
    error: '',
    dueToday: 0,
    overdue: 0,
    upcoming: 0,
    totalPending: 0,
    groups: [],
    quiz: null,   // 微测验弹层状态，null = 未打开
    speakParts: [],
    speakIndex: -1,
    speakText: '',
    // ── 语音复习(队列流水线)：入口行 + 队列游标 + 状态文案 ──────────────
    reviewVoiceMode: false,   // 语音复习进行中
    reviewPaused: false,      // 暂停过(从文章返回 / 手动退出)—— 入口行显示「继续…」
    voiceCardReading: false,  // Task 11:正在取/念卡片正文(入口行据此露出「去读原文 / 下一项」)
    reviewIndex: 0,           // 当前项(暂停续播靠它，不丢进度)
    reviewScript: [],         // buildQueueScript 的产物
    reviewMainText: '开始语音复习',
    reviewSubText: '听完卡片自动记录，答题时按住说话',
    voiceMainText: '语音模式',  // 遮罩内语音行的主文案(与答题页同名)
    // ⚠️ Task 18:「按住说话」按钮的按住态。behavior 的 data 在真机上会与页面 data 合并，
    //    但**不在本页 data 里显式声明就拿不到确定的初值**(behavior 的 data 也可能被
    //    页面 data 覆盖、或在不同基础库上合并时机不同) —— 缺了它按钮永远不变「松开就识别…」。
    voicePress: false,
    reviewStat: { total: 0, right: 0, wrong: 0, mastered: 0 }
  },

  onLoad(options = {}) {
    this.setData({ tab: options.tab === 'quiz' ? 'quiz' : 'all', topic: decodeURIComponent(options.topic || '') })
    this.load()
  },

  onPullDownRefresh() {
    if (this.data.reviewVoiceMode || this.data.quiz || this.data.saving) return wx.stopPullDownRefresh()
    this.load(() => wx.stopPullDownRefresh())
  },

  async load(done) {
    this._reviewVersion = reviewVersion()
    const seq = this._loadSeq = (this._loadSeq || 0) + 1
    this.setData({ loading: true, error: '' })
    try {
      const res = await api.getReviewToday(3)
      if (seq !== this._loadSeq) return
      this._items = {}
      this._all = (res.items || []).map(it => {
        // 点击答题与语音队列共用同一份选项，判断题未显式保存选项时也可作答。
        if (it.quiz) it.quiz = { ...it.quiz, options: questionOptions(it.quiz) }
        if (it.original) it.original = { ...it.original, options: questionOptions(it.original) }
        this._items[it.id] = it
        const dots = [0, 1, 2].map(n => ({ id: n, cls: n < it.step ? 'done' : n === it.step ? 'now' : 'todo' }))
        return { ...it, dots, dueText: beijingTime(it.due_at).slice(5),
          stepText: it.group === 'mastered' ? '已掌握' : '第 ' + (it.step + 1) + ' 次复习' }
      })
      const due = this._all.filter(it => it.group === 'today' || it.group === 'overdue')
      const completed = res.completed_today || 0
      const todayTotal = due.length + completed
      this.setData({
        loading: false, completed, todayTotal, tomorrow: res.tomorrow || 0,
        progress: todayTotal ? Math.round(completed / todayTotal * 100) : 0,
        dueQuizzes: due.filter(it => it.action === 'quiz').length,
        dueToday: res.due_today || 0, overdue: res.overdue || 0, masteredCount: res.mastered_count || 0,
        reviewScript: [], reviewIndex: 0, reviewPaused: false
      })
      this.syncReviewRow()
      this.filterItems()
      if (this._session && !this.data.available) this.endSession()
      if (this.data.batch && this.data.available) this.startNext()
    } catch (e) {
      this.setData({ loading: false, error: e.message || '加载失败' })
    } finally {
      if (typeof done === 'function') done()
    }
  },

  filterItems() {
    const { tab, topic, completed, todayTotal } = this.data
    const matches = it => (!topic || it.category === topic) &&
      (tab === 'all' || tab === 'mastered' || it.action === tab)
    const scoped = this._all.filter(matches)
    const due = scoped.filter(it => it.group === 'today' || it.group === 'overdue')
    const groups = []
    if (tab === 'mastered') {
      groups.push({ key: 'mastered', label: '已掌握', items: scoped.filter(i => i.group === 'mastered').reverse() })
    } else if (tab === 'quiz') {
      groups.push({ key: 'quiz', label: '按答错次数排序', items: due.sort((a, b) => b.wrong_count - a.wrong_count) })
    } else {
      groups.push({ key: 'overdue', label: '待补复习', items: due.filter(i => i.group === 'overdue') })
      groups.push({ key: 'today', label: '今天到期', items: due.filter(i => i.group === 'today') })
    }
    const parts = [{ text: '今天已复习' + completed + '项，还有' + (todayTotal - completed) + '项到期。想针对薄弱知识点练习，可以打开我的学习路径。' }]
    groups.forEach(g => g.items.forEach(it => {
      it._si = parts.length
      parts.push({ text: it.title + '。' + it.stepText })
    }))
    this.setData({ groups: groups.filter(g => g.items.length), speakParts: parts.slice(0, 21),
      future: tab === 'mastered' ? [] : scoped.filter(i => i.group === 'upcoming'),
      available: tab === 'mastered' ? 0 : due.length })
  },

  onTab(e) {
    if (this.data.reviewVoiceMode || this.data.saving || this.data.loading) return
    if (this._session) this.endSession()
    this.setData({ tab: e.currentTarget.dataset.tab || 'all', topic: '', expanded: false,
      reviewPaused: false, reviewScript: [], reviewIndex: 0, batch: false })
    this.filterItems()
    this.syncReviewRow()
  },

  onExpand() { this.setData({ expanded: !this.data.expanded }) },

  beginSession() {
    if (this._session) return
    this._session = { start: Date.now(), right: 0, wrong: 0, cards: 0, mastered: [], weak: [] }
    this.setData({ summary: null })
  },

  recordResult(id, r, card) {
    this.beginSession()
    const s = this._session
    const item = this._items[id]
    if (card) s.cards++
    else if (r.is_correct) s.right++
    else { s.wrong++; s.weak.push(item.category || item.title) }
    if (r.mastered) s.mastered.push(item.title)
  },

  endSession() {
    const s = this._session
    this._session = null
    if (!s) return
    const count = s.right + s.wrong
    if (!count && !s.cards) { this.setData({ batch: false, summary: null }); return }
    const elapsed = Math.max(1, Math.round((Date.now() - s.start) / 1000))
    this.setData({ batch: false, summary: {
      time: Math.floor(elapsed / 60) + ' 分 ' + elapsed % 60 + ' 秒',
      total: count + s.cards, accuracy: count ? Math.round(100 * s.right / count) + '%' : '',
      mastered: s.mastered.join('、'), weak: Array.from(new Set(s.weak)).join('、')
    } })
  },

  onStart() {
    if (!this.data.available || this.data.reviewVoiceMode || this.data.saving) return
    this.beginSession()
    this.setData({ batch: true })
    this.startNext()
  },

  startNext() {
    const first = this.data.groups[0].items[0]
    if (first.action === 'quiz') this.onOpenQuiz({ currentTarget: { dataset: { id: first.id, original: true } } })
    else wx.nextTick(() => wx.pageScrollTo({ selector: '#review-' + first.id, offsetTop: -120, duration: 200 }))
  },

  onStopBatch() { this.endSession() },

  onRelated(e) { related(e.currentTarget.dataset.topic || this.data.topic) },

  onExplain() {
    const q = this.data.quiz
    if (!q || !q.submitted) return
    askTutor('请结合题目和我的答案讲解考点、可能的误区和记忆方法，引用可核实的资料。题目：' +
      q.question.stem + '。' + q.options.map(o => o.key + ' ' + o.text).join('；') +
      '。我选了' + q.selected.join('、') + '，正确答案是' + q.correctAnswer + '。' + q.analysis)
  },

  onGoContent(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: '/subpkg-learning/content-detail/index?content_id=' + id })
  },

  async onFinishCard(e) {
    if (this.data.saving || this.data.reviewVoiceMode) return
    const id = Number(e.currentTarget.dataset.id)
    this.beginSession()
    this.setData({ saving: true })
    try {
      const r = await api.finishReviewCard(id)
      this.recordResult(id, r, true)
      wx.showToast({ title: r.mastered ? '已掌握' : r.next_interval_days + ' 天后再复习', icon: 'none' })
      this.setData({ saving: false })
      await this.load()
    } catch (e) {
      if (e.statusCode === 409) await this.load()
    } finally { this.setData({ saving: false }) }
  },

  onOpenQuiz(e) {
    const id = Number(e.currentTarget.dataset.id)
    const it = this._items && this._items[id]
    if (!it || !it.quiz) return
    if (this.data.saving || this.data.quiz || (this.data.reviewVoiceMode && !e.voice)) return
    this.beginSession()
    const q = e.currentTarget.dataset.original && it.original ? it.original : it.quiz
    this.setData({
      quiz: {
        itemId: id,
        question: q,
        options: markOptions(q.options, [], '', q.question_type, false),
        selected: [],
        submitting: false,
        submitted: false,
        isCorrect: false,
        correctAnswer: '',
        analysis: '',
        nextDays: 0,
        mastered: false,
        category: it.category || '', previous: !q.is_variant ? it.previous_answer || '' : '',
        isVariant: !!q.is_variant
      }
    })
  },

  onPickOption(e) {
    const q = this.data.quiz
    if (!q || q.submitted || q.submitting) return
    const key = String(e.currentTarget.dataset.key)
    let selected
    if (q.question.question_type === 'multi_choice') {
      selected =
        q.selected.indexOf(key) >= 0
          ? q.selected.filter((k) => k !== key)
          : q.selected.concat([key]).sort()
    } else {
      selected = [key]
    }
    this.setData({
      'quiz.selected': selected,
      'quiz.options': markOptions(q.question.options, selected, '', q.question.question_type, false)
    })
  },

  // done(可选)：语音复习要等判分回来才念「答对/答错」，其余调用方(按钮)不传，行为不变。
  onSubmitQuiz(done) {
    // ⚠️ WXML 的 bindtap 会把点击事件对象塞进第一个参数。只有语音队列传真正的回调；
    //    不识别事件对象的话，成功分支里的 done(r) 会抛 TypeError，反过来走 catch 弹「提交失败」，
    //    于是出现「明明判分结果都出来了，却提示提交失败」的假失败（真机实测）。
    if (typeof done !== 'function') done = null
    const q = this.data.quiz
    if (q && !q.selected.length && !done) wx.showToast({ title: '请先选择答案', icon: 'none' })
    if (!q || q.submitted || q.submitting || q.selected.length === 0) {
      if (done) done(null)
      return
    }
    const answer = q.question.question_type === 'multi_choice' ? q.selected.join(',') : q.selected[0]
    this.setData({ 'quiz.submitting': true })
    api
      .submitReviewQuiz(q.itemId, { question_id: q.question.id, answer })
      .then((r) => {
        this.setData({
          'quiz.submitted': true,
          'quiz.submitting': false,
          'quiz.options': markOptions(
            q.question.options,
            q.selected,
            r.correct_answer || '',
            q.question.question_type,
            true
          ),
          'quiz.isCorrect': !!r.is_correct,
          'quiz.correctAnswer': r.correct_answer || '',
          'quiz.analysis': r.analysis || '',
          'quiz.nextDays': r.next_interval_days || 0,
          'quiz.mastered': !!r.mastered
        })
        this.recordResult(q.itemId, r, false)
        if (done) done(r)
        else wx.showToast({ title: '提交成功', icon: 'none' })
      })
      .catch((err) => {
        this.setData({ 'quiz.submitting': false })
        if (err.statusCode === 404 || err.statusCode === 409) {
          // 题目可能在复习中途被新版替换，不再重试旧题或按错误作答累计。
          if (this.data.reviewVoiceMode) this.stopReviewVoice()
          else {
            this.setData({ quiz: null })
            this.load()
          }
          if (err.statusCode === 404) wx.showToast({ title: '题目已更新，请查看最新复习安排', icon: 'none' })
          return
        }
        wx.showToast({ title: '提交失败', icon: 'none' })
        if (done) done(null)
      })
  },

  onCloseQuiz(e) {
    const q = this.data.quiz
    if (!q || q.submitting) return
    if (this.data.reviewVoiceMode) this.pauseReviewVoice()
    const proceed = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.next
    this.setData({ quiz: null, batch: !!(this.data.batch && proceed && q.submitted) })
    if (q.submitted) this.load()
    else if (!this.data.reviewPaused && this._session) this.endSession()
  },

  // ══ 语音复习(队列流水线)══════════════════════════════════════════════════
  //  分工(别越界)：
  //    · 队列(卡片/微测验怎么串、暂停续播、跳文章、念对错) —— 本页
  //    · 状态机 + 5 秒录音窗 + 上传识别 + 收尾        —— behaviors/voice-quiz.js
  //    · 纯函数(脚本 / 总结)                        —— utils/voice-review.js
  //  判分与进度的唯一入口仍是 onSubmitQuiz / api.submitReviewQuiz，判分逻辑一行没改。

  /** 当前队列项(卡片或微测验) */
  reviewItem() {
    return (this.data.reviewScript || [])[this.data.reviewIndex] || null
  },

  /** 队列项 id → 微测验题：真实接口把题面嵌在 it.quiz 里(backend review_service.py:386) */
  quizById() {
    const map = {}
    const items = this._items || {}
    Object.keys(items).forEach((id) => {
      if (items[id] && items[id].quiz) map[id] = items[id].quiz
    })
    return map
  },

  /** 入口行/状态条文案：未开始 / 进行中 / 已暂停(从文章返回后) */
  syncReviewRow() {
    const total = (this.data.reviewScript || []).length
    const pos = total ? Math.min(this.data.reviewIndex + 1, total) : 0
    const patch = {}
    if (this.data.reviewVoiceMode) {
      patch.reviewMainText = '语音复习中 · 第 ' + pos + '/' + total + ' 项'
      patch.reviewSubText = this.data.voiceHint || ({
        reading: '听完后按住说答案', listening: '说 A / B / C / D', recognizing: '正在识别…',
        fixing: '3 秒内可以改', waiting: '说「再说一遍」或「下一题」', revealed: '复习完成'
      }[this.data.voicePhase] || '')
    } else if (this.data.reviewPaused && total) {
      patch.reviewMainText = '继续语音复习 · 第 ' + pos + '/' + total + ' 项'
      patch.reviewSubText = '点一下从这一项接着走'
    } else {
      patch.reviewMainText = '开始语音复习'
      patch.reviewSubText = '听完卡片自动记录，答题时按住说话'
    }
    // 遮罩内那一行(与答题页同名)：阶段 → 主文案
    patch.voiceMainText = {
      reading: '正在朗读…', listening: '正在听…', recognizing: '正在识别…',
      fixing: '听到了', waiting: '没听清，再说一遍', revealed: '复习完成'
    }[this.data.voicePhase] || '语音模式'
    this.setData(patch)
  },

  /** 入口行：未开始 → 开始；进行中 → 退出；暂停过 → 从当前项接着走 */
  onToggleReviewVoice() {
    if (this.data.reviewVoiceMode) {
      this.pauseReviewVoice()
      if (this._session && (this._session.cards || this._session.right || this._session.wrong)) this.load()
      return
    }
    if (!this.data.available || this.data.saving) return
    this.beginSession()
    let script = this.data.reviewScript || []
    if (!script.length) script = buildQueueScript(this.data.groups, this.quizById())
    if (!script.length) {
      wx.showToast({ title: '今天没有到期的复习', icon: 'none' })
      return
    }
    // ⚠️ 暂停续播：从 reviewIndex 接着走，不从头来(队列进度不丢)
    const from = this.data.reviewPaused ? Math.min(this.data.reviewIndex, script.length - 1) : 0
    wx.setKeepScreenOn({ keepScreenOn: true })
    this._quizSubmitted = false
    this.setData({
      reviewVoiceMode: true,
      reviewPaused: false,
      reviewScript: script,
      reviewIndex: from,
      reviewStat: this.data.reviewPaused ? this.data.reviewStat : { total: script.length, right: 0, wrong: 0, mastered: 0 },
      voiceMode: true,
      voicePhase: 'reading',
      voiceHint: '听完后按住说答案',
      voicePick: [],
      voiceRetryCount: 0,
      // Task 15:新一轮语音复习从"什么都没听到"起(上一轮的「听到：X」不能留着)
      voiceHeard: '',
      // Task 11:每次开始/续播都从"没在念卡片正文"起 —— 免得上一轮留下的 true 让
      // 「去读原文 / 下一项」胶囊挂在微测验上(reviewReadCard 进入时才置 true)。
      voiceCardReading: false
    })
    this.syncReviewRow()
    this.reviewPlayCurrent()
  },

  /** 收尾三件事(停播放 + 丢录音 + 关屏幕常亮) + 进度留在 reviewIndex 上 */
  pauseReviewVoice() {
    if (!this.data.reviewVoiceMode) return
    this.voiceTeardown()
    this._cardSeq = (this._cardSeq || 0) + 1
    this.setData({ reviewVoiceMode: false, voiceMode: false, reviewPaused: true, voiceCardReading: false })
    this.syncReviewRow()
  },

  /** 读当前项：卡片 = 取正文分块朗读(见 reviewReadCard)；微测验 = 题干 + 选项(读完进 5 秒录音窗) */
  reviewPlayCurrent() {
    if (!this.data.reviewVoiceMode) return
    const item = this.reviewItem()
    if (!item) { this.finishReviewVoice(); return }
    if (item.type === 'quiz') {
      this._quizSubmitted = false
      this.openQuizForItem(item)   // 复用既有开层逻辑(题干/选项同源，不改判分)
    }
    this.setData({
      voicePhase: 'reading',
      voiceHint: item.type === 'quiz' ? '听完后按住说答案' : '听完自动进入下一项',
      voicePick: []
    })
    this.syncReviewRow()
    this.playReviewItem(item)
  },

  playReviewItem(item) {
    // 卡片:先取正文再念(Task 10);微测验:题干 + 选项,读完开 5 秒录音窗
    if (item.type === 'card') { this.reviewReadCard(item); return }
    tts.play(this.quizReadText(item), {
      onEnd: () => {
        if (!this.data.reviewVoiceMode) return
        this.dispatch({ type: 'readEnd' })   // 微测验：开 5 秒录音窗
      },
      onError: () => this.dispatch({ type: 'error' })
    })
  },

  /**
   * 卡片项：取**正文**再读，不是念标题。
   * ⚠️ Task 10(真机反馈「你要点卡片就读个标题是什么意思，要么不读，要么可以读文章」):
   *    原来卡片念的是 `item.text`(= buildQueueScript 的 title + summary)，而真机卡片大多没有
   *    summary(见 index.wxml 的 `wx.if="{{it.summary}}"`)，于是语音只念了一句标题 —— 等于没念。
   * 三条硬要求：
   *   ① 先播开场白点题(cardIntroText)，再按 500 字分块念正文
   *      —— 取正文的路径与 content-detail/index.js:86-99,200-207 完全一致
   *      (`api.getContentDetail(id)` → `body_text` → `splitForTTS(text, 500)` → `playChunks`);
   *   ② 取不到正文(没 source_id / 接口失败 / 正文为空)就播「这一项没有正文，跳过。」然后下一项,
   *      **绝不回退成念标题**;
   *   ③ `playChunks` 的 onEnd / onError 都要接:语音服务挂了也必须能继续下一项,不能卡死在卡片上。
   */
  async reviewReadCard(item) {
    // 取正文要走网络:期间用户可能已经说「下一项」/退出 —— 迟到的结果必须作废,
    // 否则会把上一项的正文插播到当前项上(同 Task 6「翻页后念的是翻页前那一题」的坑)。
    this._cardSeq = (this._cardSeq || 0) + 1
    const seq = this._cardSeq
    // Task 11:取正文期间就置上 —— 用户此刻最想跳过(网络慢的时候尤其)
    this.setData({ voiceHint: '正在取正文…', voiceCardReading: true })
    this.syncReviewRow()
    let text = ''
    try {
      if (!item.source_id) throw new Error('no source')
      const res = await api.getContentDetail(item.source_id)
      // 与 content-detail 页同一口径(那边也是 `res.data || res`)
      text = pickBodyText((res && res.data) || res)
    } catch (e) {
      text = ''
    }
    if (!this.data.reviewVoiceMode || seq !== this._cardSeq || this.reviewItem() !== item) return
    if (!text) {
      this.setData({ voiceHint: '这一项没有正文，跳过' })
      this.syncReviewRow()
      tts.play('这一项没有正文，跳过。', {
        onEnd: () => this.reviewGoNext(),
        onError: () => this.reviewGoNext()
      })
      return
    }
    tts.stopAll()
    tts.play(cardIntroText(item.title), {
      onEnd: () => {
        tts.playChunks(tts.splitForTTS(text, 500), {
          onEnd: () => this.completeSpokenCard(item, seq),
          onError: () => this.reviewGoNext()
        })
      },
      onError: () => this.reviewGoNext()
    })
  },

  async completeSpokenCard(item, seq) {
    if (seq !== this._cardSeq || !this.data.reviewVoiceMode || item !== this.reviewItem() || this.data.saving) return
    this.setData({ saving: true, voiceCardReading: false })
    try {
      const result = await api.finishReviewCard(item.id)
      this.recordResult(item.id, result, true)
      if (result.mastered) this.setData({ 'reviewStat.mastered': this.data.reviewStat.mastered + 1 })
    } catch (e) {
      wx.showToast({ title: '卡片未记录，请刷新确认', icon: 'none' })
    } finally {
      this.setData({ saving: false })
      if (this.data.reviewVoiceMode && item === this.reviewItem()) this.reviewGoNext()
      else this.load()
    }
  },

  /** 微测验的朗读稿：题干 + 「A。选项文案」（题干常自带句号，拼接前先去尾，免得念出「。。」） */
  quizReadText(item) {
    const parts = [item.stem || item.title || '']
    ;(item.options || []).forEach((o, i) => {
      parts.push((o.key || String.fromCharCode(65 + i)) + '。' + (o.text || ''))
    })
    return parts
      .map((p) => String(p || '').replace(/[。，、；：！!？?\s]+$/, ''))
      .filter(Boolean)
      .join('。')
  },

  /** 打开微测验弹层(复用 onOpenQuiz)；同一项已开着就别重置，免得把选择冲掉 */
  openQuizForItem(item) {
    if (this.data.quiz && this.data.quiz.itemId === item.id) return
    this.onOpenQuiz({ voice: true, currentTarget: { dataset: { id: item.id } } })
  },

  /** 队列往前走一项：微测验先交卷(把**最终**选择交上去、念一句对错)，再往下走 */
  reviewGoNext() {
    // Task 11:离开这一项 = 不再念它的正文(有正文念完 / 没正文 / 取正文失败三条分支都汇到这里)
    this.setData({ voiceCardReading: false })
    const item = this.reviewItem()
    if (item && item.type === 'quiz' && !this._quizSubmitted) { this.submitCurrentQuiz(); return }
    this.reviewMoveOn()
  },

  reviewMoveOn() {
    if (!this.data.reviewVoiceMode) return
    const next = this.data.reviewIndex + 1
    if (next >= (this.data.reviewScript || []).length) { this.finishReviewVoice(); return }
    if (this.data.quiz) this.setData({ quiz: null })
    this.setData({ reviewIndex: next, voicePick: [], voiceRetryCount: 0, voiceHeard: '' })
    this.reviewPlayCurrent()
  },

  /**
   * 交当前微测验的卷。
   * ⚠️ 只交一次、且交的是**最终**选择：状态机给的是 3 秒纠错窗(复习里说错了还能改)，
   *    而后端 submit_quiz 每交一次都会 _advance 一次复习节奏 —— 边改边交会把节奏推快，
   *    所以改选只更新高亮，提交统一放到「离开这一项」时。
   */
  submitCurrentQuiz() {
    const q = this.data.quiz
    if (!q || q.submitted || q.submitting || !(q.selected || []).length) { this.reviewMoveOn(); return }
    this._quizSubmitted = true
    this.onSubmitQuiz((r) => {
      if (!this.data.reviewVoiceMode) return
      this.noteQuizResult(r)
      const line = this.quizResultLine(r)
      if (!line) { this.reviewMoveOn(); return }
      tts.play(line, { onEnd: () => this.reviewMoveOn(), onError: () => this.reviewMoveOn() })
    })
  },

  noteQuizResult(r) {
    if (!r) return
    const s = Object.assign({ total: 0, right: 0, wrong: 0, mastered: 0 }, this.data.reviewStat || {})
    if (r.is_correct) s.right += 1
    else s.wrong += 1
    if (r.mastered) s.mastered += 1
    this.setData({ reviewStat: s })
  },

  quizResultLine(r) {
    if (!r) return ''
    if (r.is_correct) return '答对了。'
    return '答错了，正确答案：' + (r.correct_answer || '') + '。'
  },

  /** 队列走完：念总结，然后退出语音 */
  finishReviewVoice() {
    this.setData({ quiz: null })
    const s = Object.assign(
      { total: (this.data.reviewScript || []).length, right: 0, wrong: 0, mastered: 0 },
      this.data.reviewStat || {}
    )
    this.setData({ voicePhase: 'revealed', voiceHint: '' })
    this.syncReviewRow()
    const session = this._session
    s.total = session ? session.cards + session.right + session.wrong : 0
    if (session) { s.right = session.right; s.wrong = session.wrong; s.mastered = session.mastered.length }
    const line = summarize(s).replace('今天复习完成', '本轮结束')
    tts.play(line, {
      onEnd: () => this.stopReviewVoice(),
      onError: () => this.stopReviewVoice()
    })
  },

  stopReviewVoice() {
    this.voiceTeardown()
    this.setData({ reviewVoiceMode: false, voiceMode: false, reviewPaused: false, voiceCardReading: false, quiz: null, reviewScript: [] })
    this.endSession()
    this.load()
    this.syncReviewRow()
  },

  /** 遮罩里的「下一项」：手动兜底(不等状态机)，跳过当前项 */
  onReviewNext() {
    if (!this.data.reviewVoiceMode || (this.data.quiz && this.data.quiz.submitting)) return
    clearTimeout(this._win)     // 别让 5 秒窗的回调追到下一项身上
    this.abortRecording()
    tts.stopAll()
    this.setData({ voicePhase: 'reading', voicePick: [] })
    this.reviewGoNext()
  },

  /**
   * Task 11:念卡片正文期间(入口行上的胶囊)的「下一项」。
   * ⚠️ 念正文时没有录音窗(说「下一项」没人听),这里就是屏幕上唯一的跳过入口 ——
   *    原来它只存在于微测验弹层里,念卡片时根本不可见(开场白却承诺"语音可以跳过")。
   */
  onReviewSkipCard() {
    if (!this.data.reviewVoiceMode) return
    // 正文是几分钟的长音频：先掐掉再走，否则旧声音会念到下一项头上
    // (同 runActions 里 'next' 的处理)。
    tts.stopAll()
    this.setData({ voiceCardReading: false })
    this.reviewGoNext()
  },

  /** Task 11:念卡片正文期间的「去读原文」：同一个动作、同一套收尾(见 voiceOpenSource) */
  onReviewOpenSource() {
    if (!this.data.reviewVoiceMode) return
    tts.stopAll()
    this.setData({ voiceCardReading: false })
    this.voiceOpenSource()
  },

  /**
   * 「查看原文」= 跳文章详情页(与点按钮「去读原文」同一个动作)。
   * 顺序**必须**是：先收尾(停播放 + 丢录音 + 关屏幕常亮) → 再跳；
   * 不另写 URL —— 直接复用页面既有的 onGoContent(data-id = source_id)。
   * 回来时不自动续播：入口行显示「继续语音复习 · 第 N/M 项」，用户点一下才接着走。
   */
  voiceOpenSource() {
    const item = this.reviewItem()
    this.voiceTeardown()
    this.setData({ reviewVoiceMode: false, voiceMode: false, reviewPaused: true, voiceCardReading: false })
    this.syncReviewRow()
    if (!item || !item.source_id) {
      wx.showToast({ title: '这一项没有原文', icon: 'none' })
      return
    }
    this.onGoContent({ currentTarget: { dataset: { id: item.source_id } } })
  },

  // ── 状态机要的钩子：把复习页的数据喂给它 ───────────────────────────────
  voiceMode2() { return 'review' },

  voiceQtype() {
    const q = this.data.quiz
    const t = (q && q.question && q.question.question_type) || 'single_choice'
    if (t === 'multi' || t === 'multi_choice') return 'multi_choice'
    if (t === 'boolean' || t === 'true_false') return 'true_false'
    return 'single_choice'
  },

  /**
   * 状态机解析选项文案要用的那一份 [{key, text}]。
   * ⚠️ Task 9:必须从**当前脚本项**的 options 取(buildQueueScript 已把 it.quiz 的选项摊到项上),
   *    不能读 this.data.quiz.options —— 那个弹层状态只覆盖"当前打开的这道题":
   *    语音说「下一题」翻到下一项时弹层没重开,voiceOptions() 还是上一题的选项,
   *    判断题的「对/错」按文案匹配就会匹到错的那一项(选项文案对不上 → 识别成 unknown)。
   */
  voiceOptions() {
    const item = this.data.reviewScript && this.data.reviewScript[this.data.reviewIndex]
    const opts = (item && item.options) || []
    if (opts.length) {
      return opts.map((o, i) => ({ key: o.key || o.value || String.fromCharCode(65 + i), text: o.text || '' }))
    }
    // 兜底:脚本项没带选项(老数据/接口形状变化)时,仍用弹层里已打开的那道题
    const q = this.data.quiz
    if (!q) return []
    return (q.options || []).map((o) => ({ key: String(o.key), text: String(o.text) }))
  },

  /** behavior 的朗读文案钩子(本页自己播稿，留着是为了与答题页同一套契约) */
  voiceTexts() {
    const item = this.reviewItem()
    if (!item) return { question: '' }
    return { question: item.type === 'quiz' ? this.quizReadText(item) : (item.text || '') }
  },

  /** 语音答题：只把选择落到既有微测验状态上(提交仍走 onSubmitQuiz，判分一行没改) */
  voiceCommit(indexes) {
    const q = this.data.quiz
    if (!q || q.submitted || q.submitting) return
    const opts = q.options || []
    const keys = (indexes || []).map((i) => (opts[i] || {}).key).filter(Boolean)
    if (!keys.length) return
    const isMulti = q.question.question_type === 'multi_choice'
    const selected = isMulti ? keys.slice().sort() : [keys[keys.length - 1]]
    this.setData({
      'quiz.selected': selected,
      'quiz.options': markOptions(q.question.options, selected, '', q.question.question_type, false)
    })
  },

  /**
   * 动作分发：只接管「复习队列特有」的两个动作，其余逐条转调 behavior 自己的方法。
   *   'next' → 队列往前走(微测验要先交卷 / 念对错，再走)；
   *   'play' → 读**当前**项的稿(卡片不开录音窗)。
   * ⚠️ 为什么要接管(计划缺口，已补)：behavior 的 runActions 会在动手前先把朗读文案缓存好，
   *    而 'next' 与 'play' 是连在一起的 ['next','play'] —— 它念的是**翻页前**那一项，
   *    在复习队列里就是"刚答完一道微测验，又把这道题重念一遍"。同理，卡片要是走
   *    behavior 的 play→readEnd→record，会白录 5 秒、甚至把录音当答案识别。
   * ⚠️ 转调走 `this.startWindow()` 这类**合并到页面上的**方法(不碰 `.methods` 运行时形状)。
   */
  runActions(actions) {
    this.syncReviewRow()   // behavior 已先 setData 过新阶段，这里同步状态条文案
    const rest = []
    let wantNext = false
    let wantPlay = false
    ;(actions || []).forEach((a) => {
      if (a === 'next') wantNext = true
      else if (a === 'play') wantPlay = true
      else rest.push(a)
    })
    rest.forEach((a) => this.runOneAction(a))
    if (wantNext) {
      // ⚠️ Task 10:说「下一项」必须**立刻**掐掉正在念的正文。
      //    reducer 给的 `['next','play']` 里没有 stopAll(只有 quit/source 有),而卡片正文是
      //    几分钟的长音频、且要 await 取回正文才播下一项 —— 不在这里停,旧声音会一直念下去。
      tts.stopAll()
      this._suppressPlay = true   // 'next' 自己负责接着念，别让随后的 'play' 再念一遍
      this.reviewGoNext()
    }
    if (wantPlay && !this._suppressPlay) this.reviewPlayCurrent()
    this._suppressPlay = false
  },

  /** 除 next/play 外的动作：与 behaviors/voice-quiz.js 的 runActions 逐条一致 */
  runOneAction(a) {
    if (a === 'stopAll') { tts.stopAll(); this.abortRecording() }
    else if (a === 'record') this.startWindow()
    else if (a === 'stopRecord') this.stopWindow()
    else if (a === 'transcribe') this.upload()
    else if (a === 'commit') this.voiceCommit(this.data.voicePick)
    else if (a === 'askRepeat') tts.play('没听清，再说一遍', {})
    else if (a === 'remind') tts.play('说「下一题」可以跳过', {})
    // ⚠️ Task 10:跳原文 / 退出之前先掐掉正文朗读 —— 卡片正文是长音频,
    //    不能让它在收尾流程走完(或页面跳走)之前还响着。'next' 的停播在 runActions 里(见上)。
    else if (a === 'openSource') { tts.stopAll(); this.voiceOpenSource() }
    else if (a === 'exit') { tts.stopAll(); this.voiceExit() }
    else if (a === 'reveal' && this.voiceReveal) this.voiceReveal()
    else if (a === 'retry' && this.voiceRetry) this.voiceRetry()
    // 'prev'：复习队列只向前，忽略
  },

  /** 'exit'(说「退出」/服务异常)：先按 behavior 的语义收尾，再让页面进入「暂停」态 */
  voiceExit() {
    this.voiceTeardown(false)
    this.pauseReviewVoice()
  },

  noop() {}
})
