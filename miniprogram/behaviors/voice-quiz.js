/**
 * 语音答题 Behavior(只有副作用层)。
 * 纯逻辑(reduce / INITIAL / WINDOW_MS / FIX_MS)在 utils/voice-quiz-core.js ——
 * 小程序 Behavior 文件顶层只允许 data/properties/methods/behaviors/observers/options/
 * relations/生命周期名,多导出的字段会被框架静默丢弃(tests/definitions.test.js 的 A 段守这条)。
 *
 * 阶段:
 *   idle → reading(读题) → listening(5 秒录音窗) → recognizing(上传识别)
 *        → fixing(3 秒纠错窗;多选会一直等到说「确认」)
 *        → reading(下一题) | waiting(两次没听清,等用户决定) | revealed(练习:已看对错)
 */

// ─────────────────────────────────────────────────────────────────────────
// 副作用层:把 reduce 给出的 action 真的落到 tts / asr 上。
// 页面只做「皮」—— 覆写 voiceTexts / voiceOptions / voiceCommit / voiceGoto /
// voiceReveal / voiceRetry 这几个钩子,其余(播放/录音窗/上传/收尾)都在这里。
// ─────────────────────────────────────────────────────────────────────────

const tts = require('../utils/tts')
const asr = require('../utils/asr')
const { parseAnswer } = require('../utils/voice-answer')
const { reduce, WINDOW_MS, FIX_MS, RECORD_ARM_MS, UPLOAD_WAIT_MS } = require('../utils/voice-quiz-core')

const IDLE_TICK_MS = 20000  // waiting 20 秒提醒一次
const SHOW_STEM_KEY = 'voiceQuizShowStem'

module.exports = Behavior({
  data: {
    voiceMode: false,
    voicePhase: 'idle',
    voicePick: [],
    voiceHint: '',
    // ⚠️ Task 15:本次识别到的**原文**(用户要能看见"它听成了什么")。
    //    以前 res.text 在 upload() 里被直接丢掉 —— 用户分不清是"没识别"还是"听错了",
    //    也没法远程判断。页面把它显示在语音行副文案「听到：X」上。
    voiceHeard: '',
    showStem: true,
    voiceBusy: false,
  },

  attached() {
    let showStem = true
    try { showStem = wx.getStorageSync(SHOW_STEM_KEY) !== false } catch (e) {}
    this.setData({ showStem })
  },

  detached() { this.voiceTeardown() },

  pageLifetimes: {
    hide() { this.voiceTeardown() },   // tab 页不会被销毁,必须靠 hide 收尾
  },

  methods: {
    // ── 对外:开关 / 指令按钮 ─────────────────────────────────────────
    onToggleVoice() {
      if (this.data.voiceMode) { this.voiceTeardown(); return }
      wx.setKeepScreenOn({ keepScreenOn: true })
      // Task 15:每次开启都从"什么都没听到"起,别把上一轮的「听到：X」带进来
      this.setData({ voiceMode: true, voicePick: [], voiceHeard: '' })
      // ⚠️ 计划缺口(已补):开语音模式必须让状态机自己走 'start' —— reduce('start') 给的正是
      //    ['stopAll','play'],但顺手把 phase 顶到了 reading。原稿直接 runActions(..., true)
      //    跳过了 phase,读题播完的 readEnd 会落在 idle 上 → 永远开不了录音(计划 K 段第 2 条就查这个)。
      this.dispatch({ type: 'start' })
    },

    onVoiceToggleStem() {
      const showStem = !this.data.showStem
      try { wx.setStorageSync(SHOW_STEM_KEY, showStem) } catch (e) {}
      this.setData({ showStem })
    },

    onVoiceRepeat() { this.dispatch({ type: 'recognized', kind: 'command', command: 'repeat', indexes: [] }) },
    onVoiceNext() { this.dispatch({ type: 'recognized', kind: 'command', command: 'next', indexes: [] }) },
    onVoiceQuit() { this.voiceTeardown() },

    // ── 状态机驱动 ───────────────────────────────────────────────────
    dispatch(event) {
      const prevPhase = this.data.voicePhase
      const r = reduce(
        { phase: prevPhase, retryCount: this.data.voiceRetryCount || 0,
          pick: this.data.voicePick || [], index: 0, mode: this.voiceMode2(), qtype: this.voiceQtype() },
        event
      )
      // ⚠️ Task 3b:waiting 里 20 秒没动静 → tick20s 只播一句提醒(计划声明了 IDLE_TICK_MS 却没人接线)。
      //    进入 waiting 起表;任何下一次 dispatch 或 voiceTeardown 都会清表。
      clearTimeout(this._idle)
      if (r.state.phase === 'waiting') {
        this._idle = setTimeout(() => this.dispatch({ type: 'tick20s' }), IDLE_TICK_MS)
      }
      this.setData({
        voicePhase: r.state.phase,
        voicePick: r.state.pick,
        voiceRetryCount: r.state.retryCount,
        voiceHint: this.hintFor(r.state.phase),
      })
      // ⚠️ 计划缺口(已补):3 秒纠错窗得有表 —— 计划导出了 FIX_MS,却没有谁 dispatch 'fixTimeout',
      //    单选命中后会永远停在 fixing(不自动下一题)。多选不用管:reducer 自己忽略 fixTimeout、不翻页。
      clearTimeout(this._fix)
      if (r.state.phase === 'fixing' && prevPhase !== 'fixing') {
        this._fix = setTimeout(() => this.dispatch({ type: 'fixTimeout' }), FIX_MS)
      }
      if (r.actions.length) this.runActions(r.actions)
      return r
    },

    runActions(actions, first) {
      for (const a of actions) {
        if (a === 'stopAll') { tts.stopAll(); this.abortRecording() }
        else if (a === 'play') {
          // ⚠️ Task 6:朗读文案必须在**执行到这个动作时**才取。'next'/'prev' 与 'play' 是连在一起
          //    的 ['next','play'],翻页发生在前面 —— 若像原来那样在循环开头取一次,念的永远是
          //    **翻页前**那一题(subpkg-learning/review/index.js:540 记的同一个坑)。
          //    考试里念错题 = 用户照着上一题作答,必须修在这里。
          const texts = this.voiceTexts ? this.voiceTexts() : {}
          // ⚠️ 播放前必须丢录音:麦克风和扬声器互抢
          this.abortRecording()
          tts.play(first && texts.question ? texts.question : (texts.question || ''), {
            onEnd: () => this.dispatch({ type: 'readEnd' }),
            onError: () => this.dispatch({ type: 'error' }),
          })
        }
        else if (a === 'record') this.startWindow()
        else if (a === 'stopRecord') this.stopWindow()
        else if (a === 'transcribe') this.upload()
        else if (a === 'commit') this.voiceCommit && this.voiceCommit(this.data.voicePick)
        else if (a === 'next') this.voiceGoto && this.voiceGoto(1)
        else if (a === 'prev') this.voiceGoto && this.voiceGoto(-1)
        else if (a === 'reveal') this.voiceReveal && this.voiceReveal()
        else if (a === 'retry') this.voiceRetry && this.voiceRetry()
        else if (a === 'askRepeat') tts.play('没听清，再说一遍', {})
        // ⚠️ Task 6:说「交卷/提交」时**只播一句话**——不调任何提交入口。
        //    文案由页面按 mode 给(考试说「交卷需要手动确认」/练习说「提交需要你自己点一下」),
        //    状态机不认识页面语义,所以这里只兜一句通用话术。
        else if (a === 'askManual') {
          const texts = this.voiceTexts ? this.voiceTexts() : {}
          tts.play(texts.manualConfirm || '这一步需要你自己点，语音不能代劳', {})
        }
        // ⚠️ Task 3b:remind 只播提醒,不重念题目;openSource 把跳转交给页面钩子
        else if (a === 'remind') tts.play('说「下一题」可以跳过', {})
        else if (a === 'openSource') this.voiceOpenSource && this.voiceOpenSource()
        else if (a === 'exit') this.voiceTeardown(false)
      }
    },

    // 固定 5 秒作答窗(微信录音没有静音检测,只能定时停)。
    // ⚠️ Task 9(真机反馈「你这没有语音识别啊」)的三条硬要求,踩过一次别再踩:
    //   ① **必须先过授权**:utils/asr.js:136 的注释白纸黑字写着「调用前请先 ensureRecordAuth
    //      (否则首次会因未授权直接失败)」,而这里原来是**裸调 asr.startRecord** —— 首次进页面
    //      没授权 → 录音直接失败(且被 ② 吞掉)→ 用户看到的就是"没有语音识别"。
    //      正确写法同 behaviors/voice-input.js:49。
    //   ② **必须传 onError**:utils/asr.js:129 是 `if (s && s.handlers.onError)`,漏了就
    //      把 operateRecorder:fail 完全吞掉:5 秒窗到点 → 停录 → 没有文件 → 界面什么都不发生。
    //   ③ **播放结束到开录之间留 RECORD_ARM_MS 缓冲**,别和扬声器抢音频通道。
    startWindow() {
      this.abortRecording()
      tts.stopAll()
      clearTimeout(this._arm)
      this.setData({ voiceBusy: false })
      asr.ensureRecordAuth({
        onGranted: () => this.beginWindow(),
        onDenied: () => {
          // 出路:没拿到权限不能卡在「正在听…」,提示退路并收尾回手动答题
          wx.showToast({ title: '没拿到麦克风权限，先用打字答题吧', icon: 'none' })
          this.dispatch({ type: 'error' })
        },
      })
    },

    /** 授权通过后才走到这里:等缓冲,再真的开录(缓冲期间用户可能已退出/跳题) */
    beginWindow() {
      clearTimeout(this._arm)
      this._arm = setTimeout(() => {
        if (this.data.voicePhase !== 'listening') return   // 期间用户已退出/跳题
        // ⚠️ 计划缺口(已补):upload() 读的 this._lastFile 在原稿里没人赋值 —— 本次录音的文件
        //    路径只能从录音回调的 tempFilePath 拿(asr.js:117 / behaviors/voice-input.js:46),
        //    所以必须把 onDone 接住;开录前先把上一轮的路径作废,免得拿旧文件去识别(答错题)。
        this._lastFile = ''
        this._uploadPending = false
        // Task 16:上一轮"等文件"的兜底定时器一并作废(这一轮有自己的)
        clearTimeout(this._uploadTimer)
        this._uploadTimer = null
        // ⚠️ Task 4c:自己收口必须自己知道"在不在录"—— abortRecording() 靠这个标志决定要不要丢
        this._recording = true
        asr.startRecord({
          onDone: (res) => {
            const p = (res && res.tempFilePath) || ''
            // ⚠️ Task 16 硬要求②:录音**结束了却没交出文件**(真机被系统打断、与扬声器抢通道失败)
            //    —— 必须**当场**走失败分支说人话并收尾。旧代码只把空路径记下来、等 upload() 那边
            //    再置一次 pending,于是界面永远停在「正在识别…」。
            //    只在"这一轮还在意这个文件"时报错(_recording:还没停录;_uploadPending:窗口已收、
            //    正在等文件);已经收尾(退出语音/跳题)之后迟到的空回调不该再弹提示。
            if (!p) {
              if (this._recording || this._uploadPending) this.failNoAudio()
              return
            }
            this._lastFile = p
            if (this._uploadPending) this.upload()   // 停止回调晚于 windowEnd 时补上这次上传
          },
          // ⚠️ 硬要求②:没有这个回调,真机录音失败就是"界面上什么都不发生"
          onError: (msg) => {
            this._recording = false
            console.log('[voice-quiz] 录音失败:', msg)
            wx.showToast({ title: msg || '录音失败，请重试', icon: 'none' })
            this.dispatch({ type: 'error' })
          },
        })
        clearTimeout(this._win)
        this._win = setTimeout(() => this.dispatch({ type: 'windowEnd' }), WINDOW_MS)
      }, RECORD_ARM_MS)
    },

    stopWindow() {
      clearTimeout(this._win)
      clearTimeout(this._arm)   // ⚠️ Task 9:窗口收了就别再开录(否则缓冲到点又抢一次音频通道)
      this._recording = false
      asr.stopRecord(false)   // false = 保留结果去识别
    },

    /**
     * 丢弃当前录音(播放前、开录前、切页、关模式都要)。
     * ⚠️ Task 4c:utils/asr.js **没有** abortRecording 这个语义别名(它只有 stopRecord(discard)),
     *    直接 asr.abortRecording() 在真机上是 TypeError(一开语音模式就崩)。
     *    与既有惯例一致(behaviors/voice-input.js:68),由 behavior 自己守卫"在不在录"。
     */
    abortRecording() {
      if (!this._recording) return
      this._recording = false
      asr.stopRecord(true)
    },

    upload() {
      const self = this
      const filePath = this._lastFile || ''
      // ⚠️ 计划缺口(已补):「停止录音」的回调是异步的,原稿在同一个 tick 里就 transcribe,
      //    真机上只会拿到空路径(第一题)或上一题的文件 —— 这里等回调把路径交上来再传。
      if (!filePath) {
        this._uploadPending = true
        // ⚠️ Task 16 硬要求①(用户原话「感觉也没在识别」可能有一部分就是它):5 秒窗到点走的正是
        //    stopWindow → stopRecord(false) → 这里,而录音 onDone **还没到**。旧代码只置一个
        //    pending 就 return,若 onDone 最终不来(被打断/抢通道失败),界面就**永远**停在
        //    「正在识别…」,既不重念也不报错。挂一个 UPLOAD_WAIT_MS 兜底:到点还没文件就说人话收尾。
        clearTimeout(this._uploadTimer)
        this._uploadTimer = setTimeout(() => {
          self._uploadTimer = null
          if (!self._uploadPending) return          // 已经收尾/已经开始识别了,别补刀
          self._uploadPending = false
          self.failNoAudio()
        }, UPLOAD_WAIT_MS)
        return
      }
      clearTimeout(this._uploadTimer)
      this._uploadTimer = null
      this._uploadPending = false
      asr.transcribe(filePath, {
        onDone(res) {
          asr.cleanupFile(filePath)
          const text = (res && res.text) || ''
          const parsed = parseAnswer(text, self.voiceOptions ? self.voiceOptions() : [])
          // ⚠️ Task 15(真机反馈「我说了c，结果它没有帮我选择，还重新读题」):识别原文原来在这里
          //    被**直接丢掉**,只派发解析结果 —— 用户看不到"它听成了什么",也就无从判断
          //    是"没识别"还是"听错了"。成功的、以及没听清(解析不出)的两种情况下都要留着原文。
          self.setData({ voiceHeard: text })
          self.dispatch(Object.assign({ type: 'recognized' }, parsed))
        },
        onFail() {
          asr.cleanupFile(filePath)
          // ⚠️ 失败时不能留着上一次的原文(用户会以为那就是这一次听到的):给一句明确的失败提示
          self.setData({ voiceHeard: '（识别失败）' })
          self.dispatch({ type: 'error' })
        },
      })
    },

    /**
     * 录音没交出文件(或等文件超时):给用户一句人话 + 收尾,绝不静默、绝不无限转圈。
     * 硬要求①/② 共用这一个失败分支 —— 两条路都必须落到同一个"说没有录到声音 + dispatch(error)"。
     */
    failNoAudio() {
      this.setData({ voiceHeard: '（没有录到声音）' })
      wx.showToast({ title: '没有录到声音，再说一次', icon: 'none' })
      // error → reduce 给 ['stopAll','exit']:停播放、丢录音、退出语音模式(回手动答题)。
      // 注意 runActions 里 'exit' 走的是 voiceTeardown(false) —— 不会抹掉刚写下的这句提示。
      this.dispatch({ type: 'error' })
    },

    hintFor(phase) {
      return {
        reading: '读完自动开始听 5 秒',
        listening: '说 A / B / C / D',
        recognizing: '正在识别…',
        fixing: '3 秒内可以改',
        waiting: '说「再说一遍」或「下一题」',
        revealed: '说「重答」可以重做',
      }[phase] || ''
    },

    voiceTeardown(alsoSetData = true) {
      clearTimeout(this._win)
      clearTimeout(this._idle)
      clearTimeout(this._fix)
      clearTimeout(this._arm)
      // ⚠️ Task 16 硬要求③:等文件的兜底定时器也得清 —— 否则退出语音模式后它还会到点,
      //    在一个已经离开的页面上弹「没有录到声音」。
      clearTimeout(this._uploadTimer)
      this._uploadTimer = null
      this._uploadPending = false
      tts.stopAll()
      this.abortRecording()
      wx.setKeepScreenOn({ keepScreenOn: false })
      if (alsoSetData !== false) {
        // ⚠️ Task 15:「听到：X」属于**这一次作答**,真正退出语音模式时必须清干净
        //    (下次进来不能显示上一轮的原文)。注意只在 alsoSetData 时清:
        //    状态机自己 'exit' 走的是 voiceTeardown(false),那条路上刚写下的
        //    「（识别失败）」不能被抹掉,否则用户什么提示都看不到。
        this.setData({ voiceMode: false, voicePhase: 'idle', voicePick: [], voiceRetryCount: 0, voiceHeard: '' })
      }
    },

    // 页面覆写这三个钩子把状态接进自家 data
    voiceQtype() { return 'single_choice' },
    voiceMode2() { return 'practice' },
  },
})
