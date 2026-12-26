/**
 * 语音答题 Behavior(只有副作用层)。
 * 纯逻辑(reduce / INITIAL / WINDOW_MS / FIX_MS)在 utils/voice-quiz-core.js ——
 * 小程序 Behavior 文件顶层只允许 data/properties/methods/behaviors/observers/options/
 * relations/生命周期名,多导出的字段会被框架静默丢弃(tests/definitions.test.js 的 A 段守这条)。
 *
 * 阶段:
 *   idle → reading(读题) → listening(等作答) → recognizing(上传识别)
 *        → fixing(3 秒纠错窗;多选会一直等到说「确认」)
 *        → reading(下一题) | waiting(两次没听清,等用户决定) | revealed(练习:已看对错)
 *
 * ⚠️ Task 17(真机反馈):listening 阶段的**主路径是「按住说话」**(onVoicePressStart /
 *   onVoicePressEnd,与 behaviors/voice-input.js 同款手势起录);原来的"读完题自动开 5 秒窗"
 *   降级为 data.voiceAuto(默认 false)控制的可选开关 —— 真机上非手势起录会静默失败。
 */

// ─────────────────────────────────────────────────────────────────────────
// 副作用层:把 reduce 给出的 action 真的落到 tts / asr 上。
// 页面只做「皮」—— 覆写 voiceTexts / voiceOptions / voiceCommit / voiceGoto /
// voiceReveal / voiceRetry 这几个钩子,其余(播放/录音窗/上传/收尾)都在这里。
// ─────────────────────────────────────────────────────────────────────────

const tts = require('../utils/tts')
const asr = require('../utils/asr')
const { parseAnswer } = require('../utils/voice-answer')
const { reduce, WINDOW_MS, FIX_MS, RECORD_ARM_MS, UPLOAD_WAIT_MS,
  PRESS_ARM_MS, MIN_RECORD_MS } = require('../utils/voice-quiz-core')

const IDLE_TICK_MS = 20000  // waiting 20 秒提醒一次
const SHOW_STEM_KEY = 'voiceQuizShowStem'
// ⚠️ Task 17:自动听开关也要记住(与 showStem 同一套 storage 惯例)
const AUTO_KEY = 'voiceQuizAuto'
// ⚠️ Task 17:小于这个时长的"按一下"当误触(不录音、不识别)。
//    放在这里而不是挂 Behavior 导出对象上 —— Behavior 顶层只许框架认得的字段
//    (definitions.test.js A 段守着,Task 3c 的反面教材)。
const PRESS_MIN_MS = 300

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
    // ⚠️ Task 24(P0,真机 20:45 复核):识别**为空/失败**时留下这一段录音的路径,行尾给一颗
    //    「重听录音」—— 把录到的音频放一遍是判断"麦克风到底有没有收到声音"的**唯一可靠**办法:
    //    听到自己的声音 = 麦克风没问题(问题在上传/识别);一片静音 = 麦克风确实没收到。
    //    这里原来是 `voiceRecInfo`(「录音 0.8 秒 · 12KB」)—— **已删**:mp3 是**固定码率**,
    //    2 秒不论有没有声音都是 12~13KB,那个数字证明不了任何事,把用户和我们一起带偏了。
    //    隐私(三条规则互相牵制,改动前先读本文件 upload()/voiceTeardown 的注释):
    //      ① 识别**成功** → 立刻 cleanupFile 并清空这里;② 识别为空/失败 → 保留(删了重听会播失败);
    //      ③ voiceTeardown(真正收尾) → 清空并删文件,离开页面不留音频。
    voiceReplayPath: '',
    showStem: true,
    voiceBusy: false,
    // ⚠️ Task 17(真机反馈「ai 助手的语音识别可用,自主练习和正式考试和我的复习里的语音识别
    //    用不了一点,你要不然做成按键录音识别」):主路径改成**按住说话**(与 behaviors/voice-input.js
    //    同一套:手势里起录 → 松手停录 → 识别),自动听 5 秒窗降级为**默认关**的开关。
    //    为什么不是"修自动开录":两者共用同一条后端 ASR 链路,差别只在**起录是不是用户手势** ——
    //    微信的授权/录音在非手势上下文里会静默失败(TTS 的 onEnd 回调里起录就是这种),
    //    这条路修不好。voiceAuto=true 时仍走老的 startWindow()(那条路上有 ensureRecordAuth)。
    voiceAuto: false,
    voicePress: false,
    voiceHoldText: '',
  },

  attached() {
    let showStem = true
    try { showStem = wx.getStorageSync(SHOW_STEM_KEY) !== false } catch (e) {}
    let voiceAuto = false
    try { voiceAuto = wx.getStorageSync(AUTO_KEY) === true } catch (e) {}
    this.setData({ showStem, voiceAuto })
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

    /**
     * ⚠️ Task 17:自动听开关(**默认关**)。
     * 打开 = 老行为(读完题自动开 5 秒窗);关闭 = 主路径「按住说话」。
     * 真机上"非手势起录"走不通,所以默认关;保留代码是为了让这条支路仍能被显式开启与测试。
     */
    onVoiceAutoToggle() {
      const next = !this.data.voiceAuto
      try { wx.setStorageSync(AUTO_KEY, next) } catch (e) {}
      this.setData({ voiceAuto: next })
      this.setData({ voiceHint: this.hintFor(this.data.voicePhase, this.data.voiceAuto) })
    },

    /**
     * 按住说话(touchstart)。与 behaviors/voice-input.js:80 的 onMicStart 同款 ——
     * **起录必须发生在这次手势里**:ensureRecordAuth 的授权弹窗 + 录音都要求手势上下文,
     * 这正是 AI 助手能用、自动听用不了的原因。
     * ⚠️ Task 19(真机反馈「按住说答案,说完也没帮我答题」):这里必须做两件事 ——
     *   ① **按下瞬间就把相位推进到 listening**(dispatch pressStart)。以前相位还停在 reading,
     *      松手的 windowEnd 没人处理、识别结果被当"迟到结果"丢掉 → 界面「说完什么都不发生」;
     *   ② 授权通过后**留 PRESS_ARM_MS(600ms)缓冲**再开录。以前是同一次手势里 `tts.stopAll()` 后
     *      **立刻** startRecord —— 真机上 TTS 刚停、音频通道还没释放 → `operateRecorder:fail`
     *      → 用户看到「录音失败,请重试」(自动听那条路一直有缓冲,只有这条路漏了)。
     *      ⚠️ Task 23:这个缓冲从 RECORD_ARM_MS(250ms)加长到 PRESS_ARM_MS(600ms) ——
     *      语音答题是**在题目朗读过程中**按下的,250ms 时 iOS 的音频通道还在从"播放"切到
     *      "录音",录到的文件是**静音**(真机 20:35:腾讯云返回空文本)。
     *   缓冲期间用户已松手/退出就不开录(否则会留下一段没人管的半截录音)。
     * ⚠️ Task 21:上面②那段"缓冲后开录"已抽成 `armRecord(retry)` —— 真机上这次开录仍偶发
     *   `operateRecorder:fail`,失败自动再等一轮重试一次(细节见 armRecord)。
     */
    onVoicePressStart() {
      if (this.data.sending || this.data.voicePress) return   // 已在录:不能重复 start(录音器会串台)
      this.abortRecording()
      // 本轮状态先清干净:免得上一轮"等文件"的兜底定时器或旧路径跟着这一次识别走
      this._lastFile = ''
      this._uploadPending = false
      clearTimeout(this._uploadTimer)
      this._uploadTimer = null
      // ⚠️ Task 23:上一轮"补足最短录音"的定时器必须作废 —— 它到点会去 `stopRecord(false)`,
      //    不掐掉就会把**这一轮**刚开始的录音提前停掉(用户看到"刚按住就说没听到")。
      clearTimeout(this._minRec)
      this._minRec = null
      this._recordStartedAt = 0
      this._pressAt = Date.now()
      this.setData({ voicePress: true, voiceHoldText: '准备中，请继续按住', voiceHeard: '' })
      // ⚠️ Task 19 关键①:先把相位推到 listening(动作只含 stopAll —— 停朗读,不在这里开录)
      this.dispatch({ type: 'pressStart' })
      asr.ensureRecordAuth({
        onGranted: () => this.armRecord(0),
        onDenied: () => {
          this.setData({ voicePress: false })
          this._pressAt = 0
          // 出路:没拿到权限不能卡在按住态,提示退路并收尾回手动答题
          wx.showToast({ title: '没拿到麦克风权限，先用打字答题吧', icon: 'none' })
          this.dispatch({ type: 'error' })
        },
      })
    },

    /**
     * ⚠️ Task 21:开录(**带一次自动重试**)。Task 22:每次开录前先让录音器自愈。
     * 真机上"刚播完就抢音频通道"偶发 `operateRecorder:fail` 是常态 —— 一次失败直接弹
     * 「录音失败,请重试」体验太差,所以第一次失败**不提示**,只再等一轮 PRESS_ARM_MS
     * 重试一次;两次都失败才提示 + dispatch(error) 收尾(不许卡在 listening)。
     * @param {number} retry 0 = 首次,1 = 重试那一次(同一轮按住内只重试一次)
     */
    armRecord(retry = 0) {
      clearTimeout(this._arm)
      // ⚠️ Task 22(真机 20:26:语音答题与 AI 助手**同时**弹「录音失败」):录音器是
      //    `wx.getRecorderManager()` 单例,一次失败/被系统打断会留下"仍在录"的状态,之后
      //    每次 start() 都 operateRecorder:fail。所以每次开录前先解开它(不这么做,重试
      //    只是在撞同一堵墙)。放在缓冲之前:reset 里那次 stop 的迟到回调能在这段缓冲里
      //    落地,不会窜到新一轮录音上。
      asr.resetRecorder()
      // ⚠️ Task 23:缓冲期间给用户一个交代(设计里那句「准备中…」),别让 600ms 看起来像卡住
      this.setData({ voiceHint: '请继续按住，准备好后再说', voiceHoldText: '准备中，请继续按住' })
      // ⚠️ Task 23(真机 20:35):**这条缓冲必须是 PRESS_ARM_MS(600ms)**,不能用
      //    RECORD_ARM_MS(250ms)—— 朗读刚被 tts.stopAll() 掐掉,音频通道还在从"播放"切到
      //    "录音",250ms 后开录只会录到空气(识别回来是空文本)。
      this._arm = setTimeout(() => {
        // 缓冲期间用户已经松手 / 退出语音模式:这次不算,别录
        if (!this.data.voicePress) return
        // ⚠️ Task 21:开录前再停一次 TTS(保险:这一轮的缓冲里 TTS 可能又被动过),
        //    与自动听那条路(beginWindow 的注释③)同一个理由:播放和录音互抢音频通道。
        tts.stopAll()
        this._recording = true
        // ⚠️ Task 23 硬要求②:最短录音的基准是**开录这一刻**,不是按下那一刻 ——
        //    按住的时长 ≠ 录音的时长(前面还有 PRESS_ARM_MS 缓冲)。
        // 没有 onStart 的环境以请求开录时间兜底，收到微信回调后以实际启动时间为准。
        this._recordStartedAt = Date.now()
        asr.startRecord({
          onStart: () => {
            if (!this._recording) return
            this._recordStartedAt = Date.now()
            if (this.data.voicePress) {
              this.setData({ voiceHoldText: '请说答案，松开识别', voiceHint: '正在录音，说完后松开' })
            }
          },
          onDone: (res) => {
            this._recording = false
            const p = (res && res.tempFilePath) || ''
            // 交不出文件 = 没录到声音:说人话并收尾(与自动听同一条失败分支)
            if (!p) { if (this._uploadPending) this.failNoAudio(); return }
            this._lastFile = p
            if (this._uploadPending) this.upload()   // 松手时已置 pending,补上这次识别
          },
          // 真机录音失败必须有回调,否则"界面上什么都不发生"(Task 9 硬要求②)
          onError: (msg) => {
            this._recording = false
            // ⚠️ Task 21:第一次失败**静默重试一次**(不弹提示) —— 用户不该为一次偶发失败买单
            if (retry === 0) {
              console.log('[voice-quiz] 按住说话录音失败,自动重试一次:', msg)
              // ⚠️ Task 22:重试**之前**先把卡住的单例解开(armRecord 里还会再解一次,
              //    重复调用是安全的)—— 只重试不自愈等于原地再撞一次。
              asr.resetRecorder()
              this.armRecord(1)
              return
            }
            console.log('[voice-quiz] 按住说话录音失败(重试仍失败):', msg)
            wx.showToast({ title: msg || '录音失败，请重试', icon: 'none' })
            this.dispatch({ type: 'error' })   // error → ['stopAll','exit']:收尾回 idle
          },
        })
      }, PRESS_ARM_MS)
    },

    /**
     * 松开(touchend / touchcancel)= 停录并识别。
     * ⚠️ Task 19:若**还没真正开录**(松手早于 PRESS_ARM_MS 缓冲,或权限还没回来),
     *    这一次不算作答 —— 提示「按住说完再松手」并**不**进识别(绝不产生半截录音)。
     * ⚠️ Task 23:真的开录了但**只录到几百毫秒**(用户按得短,或缓冲吃掉了大半按住时长)时
     *    **不许立刻停** —— 那么短的文件里就是空气,补到 MIN_RECORD_MS 再停(基准是开录时刻)。
     */
    onVoicePressEnd() {
      const pressed = Date.now() - (this._pressAt || 0)
      this.setData({ voicePress: false })
      this._pressAt = 0
      clearTimeout(this._arm)                // 缓冲到点也别再开录了
      if (!this._recording) {                // 还没真的开录:这次不算
        this.setData({ voiceHint: this.hintFor(this.data.voicePhase, this.data.voiceAuto) })
        wx.showToast({ title: '按住说完再松手', icon: 'none' })
        return                               // 相位停在 listening,题目不用重念
      }
      // 误触判定看**按住时长**(按一下就松);最短录音判定看**录音时长**(下面 held)。
      if (pressed < PRESS_MIN_MS) { this._recordStartedAt = 0; this.abortRecording(); return }
      // ⚠️ Task 23 硬要求②:按住的时长 ≠ 录音的时长 —— 开录前还有 PRESS_ARM_MS 缓冲,
      //    所以基准必须是**开录那一刻**。真机 20:35 那张就是:文件里全是空气,识别回来是空。
      const held = Date.now() - (this._recordStartedAt || Date.now())
      // ⚠️ Task 17 保持"状态机 owns phase"这条边界:阶段必须由 reduce 推进(和自动听的
      //    windowEnd 走同一个事件),behavior 不自己写 voicePhase。
      //    stopWindow() 在 pressEnd 这一次不再停录 —— 停录由下面这几行负责,
      //    否则真机上会 stopRecord 两次(第二次是个 no-op,但日志里像出了 bug)。
      this._pressEnd = true
      this._uploadPending = true             // 松手后的 onDone 会把文件交上来,再走 upload()
      this.dispatch({ type: 'windowEnd' })   // listening -> recognizing,并让 upload() 开始等文件
      const wait = Math.max(0, MIN_RECORD_MS - held)
      clearTimeout(this._minRec)
      if (wait <= 0) {                       // 录够了:当场停
        this._minRec = null
        asr.stopRecord(false)                // discard=false:这段录音要用来识别
        return
      }
      // 录太短:等满 MIN_RECORD_MS 再停(定时器随时可能被"新一轮按住/退出语音"作废)
      const stopAfter = delay => {
        const t = setTimeout(() => {
          if (this._minRec !== t) return
          // 定时器可能提前触发，或录音器在松手后才报告实际开始时间。
          const remaining = MIN_RECORD_MS - (Date.now() - this._recordStartedAt)
          if (remaining > 0 && remaining <= MIN_RECORD_MS) return stopAfter(remaining)
          this._minRec = null
          asr.stopRecord(false)
        }, delay)
        this._minRec = t
      }
      stopAfter(wait)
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
        voiceHint: this.hintFor(r.state.phase, this.data.voiceAuto),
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
        else if (a === 'record') {
          // ⚠️ Task 17:只有用户**显式打开**自动听时才开 5 秒窗。
          //    默认(false)下读完题只把提示改成「按住说答案」,等用户按住说话 ——
          //    真机上从 TTS 的 onEnd 回调里起录会静默失败(非手势上下文),
          //    所以自动开录不再是主路径(代码保留,用户仍可显式打开)。
          if (this.data.voiceAuto) this.startWindow()
          else this.setData({ voiceHint: '按住说答案' })
        }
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
      // ⚠️ Task 22:与按住说话那条路同一个自愈(自动听也是同一个录音器单例)
      asr.resetRecorder()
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
      // ⚠️ Task 17:按住说话那条路的"松手"已经自己停录了(它要的是**当前这次手势**的停录时机),
      //    这里再停一次就是重复调用 —— 跳过,保持"一次松手 = 一次 stopRecord"。
      if (this._pressEnd) { this._pressEnd = false; return }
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
        // ⚠️⚠️ Task 25(真机 2026-10-01 21:07，**根因**)：`asr.transcribe` 的契约是
        //    **`onDone(text)`：文本字符串**（见 utils/asr.js:234 的注释，AI 助手 voice-input.js:129 也是这么读的）。
        //    这里原来写成 `onDone(res) { const text = (res && res.text) || '' }` —— res 是**字符串**，
        //    `res.text` 恒为 `undefined` → text 恒为 `''` → **每一次识别结果都被当成"空"丢掉**，
        //    界面永远显示「（没听到声音）」。腾讯云一直在正常返回文本，是这里的读法错了。
        //    这个 bug 从 Task 15 一直活到现在，测试没抓到是因为**测试里的假 asr 按错契约回调**
        //    （传 `{text:'B'}` 对象）—— 现在假实现一律按真契约传字符串，并有一条跑**真 transcribe** 的契约测试。
        onDone(text) {
          const said = String(text || '')
          // ⚠️ Task 24(P0,真机 20:45):识别**成功**时音频立刻删(隐私 —— 它已经交给识别服务了,
          //    留着没有任何用);识别**为空**时**先别删** —— 这一段要留给用户「重听录音」:
          //    听到自己的声音 = 麦克风没问题(问题在上传/识别),一片静音 = 麦克风确实没收到。
          //    这是唯一可靠的判据 —— 旧的「录音 X 秒 · XKB」证明不了任何事:mp3 是**固定码率**,
          //    2 秒不论有没有声音都是 12~13KB(真机 20:45 那张图就是「录音 2.0 秒 · 13KB」+
          //    腾讯云返回空文本,把用户和我们一起带偏了)。
          if (said) self.dropReplayFile(filePath)
          else self.keepReplayFile(filePath)
          // ⚠️ Task 22:题型要**显式**告诉 parseAnswer —— 单选题听到多个字母时它不再瞎猜
          //    (以前交给状态机 slice(0,1) 会默默选 A,见 utils/voice-answer.js 第 5 步)。
          const parsed = parseAnswer(said, self.voiceOptions ? self.voiceOptions() : [],
            self.voiceQtype ? self.voiceQtype() : 'single_choice')
          // ⚠️ Task 15(真机反馈「我说了c，结果它没有帮我选择，还重新读题」):识别原文原来在这里
          //    被**直接丢掉**,只派发解析结果 —— 用户看不到"它听成了什么",也就无从判断
          //    是"没识别"还是"听错了"。成功的、以及没听清(解析不出)的两种情况下都要留着原文。
          // ⚠️ Task 22(真机 20:23 那张「没听清，再说一遍」):录音起来了但**识别结果为空** ——
          //    空文本不能再默默写进去,否则界面上什么都不说,用户与我们都分不清
          //    没有录音文件与有文件但没识别出文字是两种情况。
          //    有文本时**保持原文不变**,绝不覆盖。
          // ⚠️ Task 24:原来这里还挂着一行 `voiceRecInfo`(成功时清空、失败时留着)—— 已随字段一起删掉,
          //    副文案现在只显示识别原文。
          self.setData({ voiceHeard: said || '（未识别出文字）' })
          self.dispatch(Object.assign({ type: 'recognized' }, parsed))
          // ⚠️ Task 26(真机 21:12 用户问「单选题我说 AC 不会选择」)：单选听到**多个不同选项**是
          //    不能猜的(猜错就是改用户的答案),但必须**告诉他为什么** —— 否则用户只看到"没听清",
          //    会以为识别又坏了。`parsed.reason === 'multi_letters'` 是纯函数给出的判据
          //    (utils/voice-answer.js),这里只负责把它变成人话。
          //    ⚠️ 必须放在 dispatch **之后**：dispatch 会用 hintFor(phase) 覆盖 voiceHint。
          if (parsed.reason === 'multi_letters') {
            self.setData({ voiceHint: '听到多个选项，请只说一个' })
          }
        },
        onFail(msg) {
          // ⚠️ Task 24:识别失败也**先别删这个文件** —— 它正是「重听录音」要放的那一段
          //    (删了重听会播失败),而且"识别服务出错"恰恰是最需要确认麦克风没问题的场合。
          //    它随后会 dispatch 'error' → 状态机自己 'exit' → voiceTeardown(false),
          //    那条路**故意不删**(见 voiceTeardown 里第三条隐私规则)。
          self.keepReplayFile(filePath)
          // ⚠️ 失败时不能留着上一次的原文(用户会以为那就是这一次听到的):给一句明确的失败提示
          self.setData({ voiceHeard: msg ? ('（' + msg + '）') : '（识别失败）' })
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

    /**
     * ⚠️ Task 24(P0,真机反馈):把「重听录音」指向**这一轮**的录音。
     * 只在识别**为空 / 失败**时调 —— 那两种情况用户最需要"把录到的音频放一遍":
     * 听到自己的声音 = 麦克风没问题(问题在上传/识别);一片静音 = 麦克风确实没收到。
     * 上一轮留下的那一份顺手删掉(已经没人会再听它了),页面不留一串没人管的文件。
     */
    keepReplayFile(filePath) {
      const prev = this.data.voiceReplayPath || ''
      if (prev && prev !== filePath) asr.cleanupFile(prev)
      if (filePath) this.setData({ voiceReplayPath: filePath })
    },

    /**
     * ⚠️ Task 24:丢掉「重听录音」那一份音频(如果有)并清空入口。三处调用:
     *   ① 识别**成功**时(音频已交给识别服务,按隐私规则立刻删 —— 传进本轮路径);
     *   ② 换成新一轮录音之前(上一轮那份已经没人会再听);
     *   ③ `voiceTeardown`(**真正**收尾:关语音模式 / 离开页面 —— 页面一律不留音频)。
     * ⚠️ 识别**为空 / 失败**时**不**调用它:那份文件正等着用户重听,删了重听就会播失败。
     * @param {string} [alsoDrop] 额外要删的一份(本轮的文件路径);不传 = 没有。
     */
    dropReplayFile(alsoDrop) {
      const prev = this.data.voiceReplayPath || ''
      if (prev && prev !== alsoDrop) asr.cleanupFile(prev)
      if (alsoDrop) asr.cleanupFile(alsoDrop)
      this.setData({ voiceReplayPath: '' })
    },

    /**
     * ⚠️ Task 24:「重听录音」胶囊 —— 把**这次录到的原始音频**放给用户听一遍。
     * 为什么需要它:识别为空时界面只说「（没听到声音）」,谁也分不清"麦克风没收到"还是
     * "上传/识别出了问题";而刚才那行「录音 X 秒 · XKB」证明不了任何事(mp3 固定码率)。
     * 放一遍是唯一可靠的判据。
     * 播完立刻 `destroy()`(与 utils/tts.js 同一套收尾理由:音频通道只有一个,占着它
     * 下一次「按住说话」就抢不到录音器);出错也收尾,不留悬空上下文。
     */
    onReplayRecording() {
      const filePath = this.data.voiceReplayPath || ''
      if (!filePath) return                     // 没有可重听的音频:安全返回,不弹错
      // ⚠️ 严格交替(§Global Constraints):音频通道只有一个 —— 先掐掉朗读、丢掉录音再放这一段。
      //    识别为空之后状态机正好在**重念题目**,不掐的话用户听到的是朗读盖着录音。
      tts.stopAll()
      this.abortRecording()
      const audio = wx.createInnerAudioContext()
      const done = () => { try { audio.destroy() } catch (e) {} }
      audio.src = filePath
      audio.onEnded(done)
      if (audio.onError) audio.onError(done)
      audio.play()
    },

    /**
     * 副文案(状态条与「只看状态」面板共用)。
     * ⚠️ reading 阶段会有两种提示:自动听打开时"读完自动听",关闭时"按住说答案"(主路径)。
     */
    hintFor(phase, voiceAuto) {
      if (phase === 'reading') {
        return voiceAuto ? '读完自动听 5 秒' : '按住说答案'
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

    voiceTeardown(alsoSetData = true) {
      clearTimeout(this._win)
      clearTimeout(this._idle)
      clearTimeout(this._fix)
      clearTimeout(this._arm)
      // ⚠️ Task 16 硬要求③:等文件的兜底定时器也得清 —— 否则退出语音模式后它还会到点,
      //    在一个已经离开的页面上弹「没有录到声音」。
      // ⚠️ Task 17:离开就收尾 —— 按住态也必须清掉。若手指还压在按钮上时用户退出语音模式,
      //    残留的 _pressAt 会让下一次"松手"按已经过期的时长判定(可能把误触当成一次回答)。
      // ⚠️ Task 19:按住说话那条路的 `_arm` 缓冲定时器也在这里清 —— 它挂在"授权回调"里,
      //    退出语音模式后若放任它到点,会在一个已经离开的页面上真的开一次录音。
      clearTimeout(this._arm)
      clearTimeout(this._uploadTimer)
      this._uploadTimer = null
      this._uploadPending = false
      // ⚠️ Task 23:补足最短录音的定时器也要清 —— 它的回调会去 `asr.stopRecord(false)`,
      //    放任它到点等于在一个已经离开语音模式的页面上停一次(不该存在的)录音。
      clearTimeout(this._minRec)
      this._minRec = null
      this._recordStartedAt = 0
      this._pressAt = 0
      this._pressEnd = false
      // ⚠️ Task 19:不管这次有没有真的开录(按下→缓冲还没到→退出就是没开录),
      //    退出后都必须把"在不在录"归零 —— 上面清了 _arm,但残留的 `_recording=true`
      //    会让下一次 abortRecording() 对着一段**并不存在**的录音调 stopRecord。
      this._recording = false
      tts.stopAll()
      this.abortRecording()
      wx.setKeepScreenOn({ keepScreenOn: false })
      if (alsoSetData !== false) {
        // ⚠️ Task 24 第三条隐私规则:**真正收尾**(关语音模式 / 离开页面)时页面一律不留音频 ——
        //    清掉「重听录音」入口,并把那份文件真的删掉。
        //    ⚠️ 只在 alsoSetData 这条路上做:状态机自己 'exit'(识别失败那条路)走的是
        //    `voiceTeardown(false)` —— 那条路上的这份录音**正是要给用户重听的**
        //    ("识别失败 → 重听"是最需要确认麦克风有没有收到声音的场合),删了它等于抹掉唯一判据。
        //    真正的"离开"都走默认值(true):detached() / pageLifetimes.hide() / 关开关 / 点退出。
        this.dropReplayFile()
        // ⚠️ Task 15:「听到：X」属于**这一次作答**,真正退出语音模式时必须清干净
        //    (下次进来不能显示上一轮的原文)。注意只在 alsoSetData 时清:
        //    状态机自己 'exit' 走的是 voiceTeardown(false),那条路上刚写下的
        //    「（识别失败）」不能被抹掉,否则用户什么提示都看不到。
        this.setData({ voiceMode: false, voicePhase: 'idle', voicePick: [], voiceRetryCount: 0,
          voiceHeard: '', voicePress: false })
      }
    },

    // 页面覆写这三个钩子把状态接进自家 data
    voiceQtype() { return 'single_choice' },
    voiceMode2() { return 'practice' },
  },
})
