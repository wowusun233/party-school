const api = require('../../services/api')
const speak = require('../../utils/speak-text')
const careModeUtil = require('../../utils/care-mode')
const tts = require('../../utils/tts')
const { buildQueueScript, summarize, cardIntroText, pickBodyText, cardWindowDecision } = require('../../utils/voice-review')
// Task 12:念正文的插话窗常量(CARD_CMD_WINDOW_MS)与"播完到开录"的缓冲,与状态机共用一份
const { CARD_CMD_WINDOW_MS, RECORD_ARM_MS } = require('../../utils/voice-quiz-core')
// Task 12:插话窗的识别结果也只做"文本 → 指令"的解析,与答题页同一个解析器
const { parseAnswer } = require('../../utils/voice-answer')
// ⚠️ Task 11:voiceTeardown 是 behavior 的方法，页面要覆写(清 voiceCardReading)就得能转调它本身。
//    这里保持**字面量** require —— tests/definitions.test.js 正是靠扫 `require('...behaviors/...')`
//    才把 behaviors/voice-quiz.js 纳入「顶层字段白名单」检查(Task 4 记录里的"绕测"是反面教材)。
const voiceQuiz = require('../../behaviors/voice-quiz')

const GROUP_LABEL = { overdue: '已逾期', today: '今天到期', upcoming: '未来 3 天' }
const GROUP_ORDER = ['overdue', 'today', 'upcoming']

// WXML 的表达式不支持方法调用（写 quiz.selected.indexOf(x) 不会生效），
// 所以选中态/正确态一律在 JS 里算成布尔字段，模板只做属性读取。
function parseAnswerKeys(answer, questionType) {
  const s = String(answer || '').trim()
  if (!s) return []
  if (s.indexOf(',') >= 0 || s.indexOf('，') >= 0) {
    return s.replace(/，/g, ',').split(',').map(function (x) { return x.trim() }).filter(Boolean)
  }
  if (questionType === 'multi_choice') return s.split('')
  return [s]
}

function markOptions(options, selectedKeys, correctAnswer, questionType, showRight) {
  const keys = parseAnswerKeys(correctAnswer, questionType)
  const raw = String(correctAnswer || '').trim()
  return (options || []).map(function (o) {
    const key = String(o.key)
    const text = String(o.text)
    let right = false
    if (showRight) {
      right = keys.indexOf(key) >= 0
      // 判断题库里可能直接存中文（正确/错误），而选项键是 A/B，用文本兜底比对
      if (!right && questionType === 'true_false') right = text === raw
    }
    return { key: key, text: text, on: selectedKeys.indexOf(key) >= 0, right: right }
  })
}

Page({
  // 本页是 Page(不是 Component)，按项目既有惯例挂 behavior：
  //   care-mode      —— 只给 careMode / careRootClass 绑一个初始值(applyCare 仍由 onShow 显式调);
  //   voice-quiz     —— 直接导出 Behavior 本身(纯逻辑在 utils/voice-quiz-core.js)。
  behaviors: [require('../../behaviors/care-mode'), voiceQuiz],

  onShow() {
    careModeUtil.applyCare(this)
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
    reviewSubText: '免手把今天的队列过一遍：听要点 + 语音答题',
    voiceMainText: '语音模式',  // 遮罩内语音行的主文案(与答题页同名)
    reviewStat: { total: 0, right: 0, wrong: 0, mastered: 0 }
  },

  onLoad() {
    this.load()
  },

  onPullDownRefresh() {
    this.load(() => wx.stopPullDownRefresh())
  },

  load(done) {
    this.setData({ loading: true, error: '' })
    api
      .getReviewToday(3)
      .then((res) => {
        const items = res.items || []
        this._items = {}
        items.forEach((it) => {
          this._items[it.id] = it
        })
        const groups = GROUP_ORDER.map((key) => ({
          key,
          label: GROUP_LABEL[key],
          items: items.filter((it) => it.group === key).map((it) => this.decorate(it))
        })).filter((g) => g.items.length > 0)

        // 关怀模式:给每张卡编一个全局朗读下标(0 留给总览卡),高亮按卡走而不是按分组
        let si = 1
        groups.forEach((g) => {
          g.items.forEach((it) => {
            it._si = si++
          })
        })

        this.setData({
          loading: false,
          dueToday: res.due_today || 0,
          overdue: res.overdue || 0,
          upcoming: res.upcoming || 0,
          totalPending: res.total_pending || 0,
          groups,
          // 按模块朗读:0 总览卡 → 1..N 每张卡一块(与 it._si 对应),最多 20 张
          speakParts: (() => {
            const total = (res.due_today || 0) + (res.overdue || 0)
            const head = total
              ? '今天有' + (res.due_today || 0) + '项需要复习' +
                ((res.overdue || 0) > 0 ? '，另有' + res.overdue + '项可以补上' : '') + '。'
              : '今天没有需要复习的内容，休息一下吧。'
            const out = [{ text: head }]
            for (let gi = 0; gi < groups.length; gi++) {
              const g = groups[gi]
              for (let ii = 0; ii < g.items.length; ii++) {
                if (out.length >= 21) break
                out.push({ text: (g.items[ii].title || '') + '。' })
              }
              if (out.length >= 21) break
            }
            return out
          })(),
          speakText: speak.reviewText({
            dueToday: res.due_today || 0,
            overdue: res.overdue || 0,
            firstTitle: (groups[0] && groups[0].items[0] && groups[0].items[0].title) || ''
          })
        })
      })
      .catch((e) => {
        this.setData({ loading: false, error: (e && e.message) || '加载失败' })
      })
      .then(() => {
        if (done) done()
      })
  },

  // 补上 1/3/7 节奏点：走完的实心、当前的强调、未到的灰
  decorate(it) {
    const dots = [0, 1, 2].map((n) => ({ id: n, cls: n < it.step ? 'done' : n === it.step ? 'now' : 'todo' }))
    const stepText = '第 ' + (it.step + 1) + ' 次复习'
    return Object.assign({}, it, { dots, stepText })
  },

  onGoContent(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: '/subpkg-learning/content-detail/index?content_id=' + id })
  },

  onFinishCard(e) {
    const id = Number(e.currentTarget.dataset.id)
    api
      .finishReviewCard(id)
      .then((r) => {
        wx.showToast({
          title: r.mastered ? '已掌握，不再提醒' : '下次 ' + r.next_interval_days + ' 天后复习',
          icon: 'none'
        })
        this.load()
      })
      .catch(() => wx.showToast({ title: '操作失败', icon: 'none' }))
  },

  onOpenQuiz(e) {
    const id = Number(e.currentTarget.dataset.id)
    const it = this._items && this._items[id]
    if (!it || !it.quiz) return
    const q = it.quiz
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
        isVariant: !!it.quiz.is_variant
      }
    })
  },

  onPickOption(e) {
    const q = this.data.quiz
    if (!q || q.submitted) return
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
    const q = this.data.quiz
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
        if (done) done(r)
      })
      .catch(() => {
        this.setData({ 'quiz.submitting': false })
        wx.showToast({ title: '提交失败', icon: 'none' })
        if (done) done(null)
      })
  },

  onCloseQuiz() {
    const submitted = this.data.quiz && this.data.quiz.submitted
    this.setData({ quiz: null })
    if (submitted) this.load()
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
        reading: '读完自动开始听 5 秒', listening: '说 A / B / C / D', recognizing: '正在识别…',
        fixing: '3 秒内可以改', waiting: '说「再说一遍」或「下一题」', revealed: '复习完成'
      }[this.data.voicePhase] || '')
    } else if (this.data.reviewPaused && total) {
      patch.reviewMainText = '继续语音复习 · 第 ' + pos + '/' + total + ' 项'
      patch.reviewSubText = '点一下从这一项接着走'
    } else {
      patch.reviewMainText = '开始语音复习'
      patch.reviewSubText = '免手把今天的队列过一遍：听要点 + 语音答题'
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
    if (this.data.reviewVoiceMode) { this.pauseReviewVoice(); return }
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
    // Task 12:插话窗的授权提示一轮最多一次(见 cardListenWindow)
    this._cardAuthAsked = false
    this.setData({
      reviewVoiceMode: true,
      reviewPaused: false,
      reviewScript: script,
      reviewIndex: from,
      reviewStat: { total: script.length, right: 0, wrong: 0, mastered: 0 },
      voiceMode: true,
      voicePhase: 'reading',
      voiceHint: '读完自动开始听 5 秒',
      voicePick: [],
      voiceRetryCount: 0,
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
    // Task 12:退出/离开时插话窗的定时器必须清掉 —— 否则它到点还会去 stopRecord,
    // 把一次"用户已经离开"的录音推到识别,识别结果再回来乱动队列。
    clearTimeout(this._cardWin)
    clearTimeout(this._cardArm)
    this.voiceTeardown()
    this.setData({ reviewVoiceMode: false, voiceMode: false, reviewPaused: true, voiceCardReading: false })
    this.syncReviewRow()
  },

  /**
   * 覆写 behavior 的收尾：停播放 / 丢录音 / 关屏幕常亮**照旧**，额外把
   * 「正在念卡片正文」标记清掉(Task 11:胶囊是 `reviewVoiceMode && voiceCardReading`，
   * 标记不清就会挂到下一项/下一轮上)。
   * ⚠️ Page 的 methods 覆盖 behavior 的同名方法、没有 super，所以只能转调它自己的实现
   * (顶层 `voiceQuiz` 拿到的就是 Behavior 定义对象，方法在 `.methods` 里)。
   */
  voiceTeardown(alsoSetData = true) {
    // Task 12:插话窗定时器也要清(同 pauseReviewVoice 的理由:退出后它还会去停录音)
    clearTimeout(this._cardWin)
    clearTimeout(this._cardArm)
    voiceQuiz.methods.voiceTeardown.call(this, alsoSetData)
    this.setData({ voiceCardReading: false })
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
      voiceHint: item.type === 'quiz' ? '读完自动开始听 5 秒' : '听完自动进入下一项',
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
   *      (`api.getContentDetail(id)` → `body_text` → `splitForTTS(text, 500)` → 逐块朗读);
   *   ② 取不到正文(没 source_id / 接口失败 / 正文为空)就播「这一项没有正文，跳过。」然后下一项,
   *      **绝不回退成念标题**;
   *   ③ 播放的 onEnd / onError 都要接:语音服务挂了也必须能继续下一项,不能卡死在卡片上。
   *
   * ⚠️ Task 12(A 方案):原来这里是 `tts.playChunks(...)` 一口气念到底 —— 念正文期间
   *    没有任何录音通道,想跳过只能擦手点屏幕。现在改成**逐块播 + 每块之间开插话窗**
   *    (`playCardChunks` / `cardListenWindow`),说「下一项 / 退出 / 再说一遍」才动手,
   *    听不懂就安静地继续念下一块。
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
      onEnd: () => this.playCardChunks(item, tts.splitForTTS(text, 500), 0, seq),
      onError: () => this.playCardChunks(item, tts.splitForTTS(text, 500), 0, seq)
    })
  },

  /**
   * Task 12:念正文的第 i 块。念完不直接接下一块,而是先开一个插话窗(`cardListenWindow`)。
   * ⚠️ `seq` 一路带着走(与 `_cardSeq` 同一套守卫):取正文期间用户跳项/退出后,
   *    迟到的 `onEnd` 不能把上一项的正文念到当前项头上。
   */
  playCardChunks(item, chunks, i, seq) {
    if (!this.data.reviewVoiceMode || seq !== this._cardSeq) return
    const list = chunks || []
    if (i >= list.length) { this.reviewGoNext(); return }
    tts.play(list[i], {
      onEnd: () => this.cardListenWindow(item, list, i, seq),
      onError: () => { if (this.data.reviewVoiceMode && seq === this._cardSeq) this.reviewGoNext() }
    })
  },

  /**
   * Task 12:每念完一块开 2.5 秒插话窗,只听「下一项 / 退出 / 再说一遍」。
   *
   * 三条硬要求(照 Global Constraints 的"严格交替"与"不能弹一堆提示"来):
   *   ① **严格交替**:播放刚结束才轮到这里(要开录),开录前先 `abortRecording()` 丢旧录音;
   *      开录前 `tts.stopAll()` 保证扬声器已让出音频通道 —— 两块之间来回切也不抢麦。
   *   ② **安静地失败**:录音失败 / 没权限 / 听不懂 → 什么都不说、什么都不弹,
   *      继续念下一块(`playCardChunks(i+1)`)—— 绝不能卡死,也不能每 40 秒弹一次提示。
   *      唯一会出现的提示是 `asr.ensureRecordAuth` 自己的授权 modal,且**一轮语音复习最多一次**
   *      (用户点「用打字」/拒绝过之后,本轮其余插话窗直接跳过,屏幕上的「下一项」胶囊仍然可用)。
   *   ③ **迟到的结果作废**:`seq !== this._cardSeq`(用户中途跳项/退出)或已不在语音复习中时,
   *      识别结果一律丢弃,不许再动队列。
   */
  cardListenWindow(item, chunks, i, seq) {
    clearTimeout(this._cardWin)
    if (CARD_CMD_WINDOW_MS <= 0) { this.playCardChunks(item, chunks, i + 1, seq); return }
    if (!this.data.reviewVoiceMode || seq !== this._cardSeq) return
    // ① 播放已结束(tts 的 token 已失效),这里再兜一次,并丢掉可能残留的录音
    tts.stopAll()
    this.abortRecording()
    if (this._cardAuthAsked) { this.playCardChunks(item, chunks, i + 1, seq); return }

    let hooked = false
    const start = () => {
      if (hooked) return              // 授权回调理论上只来一次,兜一手
      hooked = true
      clearTimeout(this._cardArm)
      this._cardArm = setTimeout(() => {
        if (!this.data.reviewVoiceMode || seq !== this._cardSeq) return
        this._cardPending = false
        this._recording = true        // 与 behavior 同款守卫:abortRecording() 据此决定要不要丢
        asr.startRecord({
          onDone: (res) => {
            this._recording = false
            const file = (res && res.tempFilePath) || ''
            if (!file) { if (this._cardPending) this.playCardChunks(item, chunks, i + 1, seq); return }
            if (this._cardPending) this.uploadCardWindow(file, item, chunks, i, seq)
          },
          onError: () => {
            this._recording = false
            this._cardPending = false
            // ② 录音失败静默继续念(不弹提示)
            if (this.data.reviewVoiceMode && seq === this._cardSeq) this.playCardChunks(item, chunks, i + 1, seq)
          }
        })
        this._cardWin = setTimeout(() => {
          this._cardPending = true
          asr.stopRecord(false)       // false = 保留结果去识别(与 behavior 的 stopWindow 一致)
        }, CARD_CMD_WINDOW_MS)
      }, RECORD_ARM_MS)
    }

    try {
      asr.ensureRecordAuth({
        onGranted: start,
        // ② 没权限:标记本轮不再问,安静地继续念(ensureRecordAuth 自己会弹一次退路 modal)
        onDenied: () => { this._cardAuthAsked = true; this.playCardChunks(item, chunks, i + 1, seq) }
      })
    } catch (e) {
      this.playCardChunks(item, chunks, i + 1, seq)
    }
  },

  /** Task 12:插话窗的录音去识别,再把结果交给 cardWindowDecision(只认指令,其余忽略) */
  uploadCardWindow(filePath, item, chunks, i, seq) {
    this._cardPending = false
    asr.transcribe(filePath, {
      onDone: (res) => {
        asr.cleanupFile(filePath)
        // ③ 用户已跳项/退出(迟到的识别结果):直接扔掉
        if (!this.data.reviewVoiceMode || seq !== this._cardSeq) return
        const act = cardWindowDecision(parseAnswer((res && res.text) || '', []))
        if (act === 'next') { this.onReviewSkipCard(); return }
        if (act === 'quit') { this.onToggleReviewVoice(); return }
        if (act === 'repeat') { this.playCardChunks(item, chunks, i, seq); return }   // 重念这一块
        this.playCardChunks(item, chunks, i + 1, seq)                                  // ignore → 继续念
      },
      onFail: () => {
        asr.cleanupFile(filePath)
        if (this.data.reviewVoiceMode && seq === this._cardSeq) this.playCardChunks(item, chunks, i + 1, seq)
      }
    })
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
    this.onOpenQuiz({ currentTarget: { dataset: { id: item.id } } })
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
    if (this.data.quiz) this.onCloseQuiz()   // 复用既有收层逻辑(已交卷会顺手刷新队列)
    this.setData({ reviewIndex: next, voicePick: [], voiceRetryCount: 0 })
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
    const s = Object.assign(
      { total: (this.data.reviewScript || []).length, right: 0, wrong: 0, mastered: 0 },
      this.data.reviewStat || {}
    )
    this.setData({ voicePhase: 'revealed', voiceHint: '' })
    this.syncReviewRow()
    tts.play(summarize(s), {
      onEnd: () => this.stopReviewVoice(),
      onError: () => this.stopReviewVoice()
    })
  },

  stopReviewVoice() {
    this.voiceTeardown()
    this.setData({ reviewVoiceMode: false, voiceMode: false, reviewPaused: false })
    this.syncReviewRow()
  },

  /** 遮罩里的「下一项」：手动兜底(不等状态机)，跳过当前项 */
  onReviewNext() {
    if (!this.data.reviewVoiceMode) return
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
    // Task 12:插话窗里可能正录着音(用户手点胶囊跳过)—— 一并丢录音 + 清窗,
    // 否则 2.5 秒到点它还会去 stopRecord/识别(Task 11 只有手点这一条路时还不需要这步)。
    clearTimeout(this._cardWin)
    clearTimeout(this._cardArm)
    this.abortRecording()
    this._cardPending = false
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
    this.setData({ reviewVoiceMode: false, voiceMode: false, reviewPaused: true })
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
    if (!q || q.submitted) return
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