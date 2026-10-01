/**
 * 语音答题状态机(纯 reducer + 副作用层)。
 * 纯函数部分零依赖、可单测;副作用(播放/录音/上传)在同一个文件的 Behavior 里。
 *
 * 阶段:
 *   idle → reading(读题) → listening(5 秒录音窗) → recognizing(上传识别)
 *        → fixing(3 秒纠错窗;多选会一直等到说「确认」)
 *        → reading(下一题) | waiting(两次没听清,等用户决定) | revealed(练习:已看对错)
 */

const INITIAL = {
  phase: 'idle',
  retryCount: 0,
  pick: [],
  pending: [],
  index: 0,
  mode: 'practice',       // practice | exam | review
  qtype: 'single_choice', // single_choice | multi_choice | true_false
}

function st(s, over) { return Object.assign({}, s, over) }

function reduce(state, event) {
  const s = state || INITIAL
  const t = event && event.type

  // 任何阶段都能退出
  if (t === 'exit' || t === 'error') {
    return { state: st(s, { phase: 'idle', pick: [], retryCount: 0 }), actions: ['stopAll', 'exit'] }
  }
  if (t === 'submitByVoice' && s.mode === 'exam') {
    // ⚠️ 不可逆动作不允许语音执行:只提示,交给手点
    return { state: st(s, { phase: 'waiting' }), actions: ['play'] }
  }

  switch (s.phase) {
    case 'idle':
      if (t === 'start') return { state: st(s, { phase: 'reading', retryCount: 0, pick: [] }), actions: ['stopAll', 'play'] }
      break

    case 'reading':
      if (t === 'readEnd') return { state: st(s, { phase: 'listening' }), actions: ['record'] }
      if (t === 'recognized') return handleCommand(s, event)
      break

    case 'listening':
      if (t === 'windowEnd') return { state: st(s, { phase: 'recognizing' }), actions: ['stopRecord', 'transcribe'] }
      break

    case 'recognizing': {
      if (t !== 'recognized') break
      const cmd = handleCommand(s, event)
      if (cmd) return cmd
      const kind = event.kind
      if (kind === 'option' || kind === 'options') {
        const pick = (s.qtype === 'multi_choice' && kind === 'options')
          ? event.indexes.slice()
          : (s.qtype === 'multi_choice' ? event.indexes.slice() : event.indexes.slice(0, 1))
        return { state: st(s, { phase: 'fixing', pick, retryCount: 0 }), actions: ['commit'] }
      }
      // 没听清
      if (s.retryCount === 0) {
        return { state: st(s, { phase: 'reading', retryCount: 1, pick: [] }), actions: ['askRepeat', 'play'] }
      }
      return { state: st(s, { phase: 'waiting' }), actions: ['play'] }
    }

    case 'fixing': {
      const cmd = handleCommand(s, event)
      if (cmd) return cmd
      if (t === 'recognized') {
        if (event.kind === 'option' || event.kind === 'options') {
          return { state: st(s, { pick: event.indexes.slice() }), actions: ['commit'] }
        }
        if (event.kind === 'remove') {
          const pick = s.pick.filter((i) => event.indexes.indexOf(i) < 0)
          return { state: st(s, { pick }), actions: ['commit'] }
        }
      }
      if (t === 'fixTimeout') {
        // ⚠️ 多选:组合答案不能替你决定,超时也不翻页
        if (s.qtype === 'multi_choice') return { state: s, actions: [] }
        return { state: st(s, { phase: 'reading', pick: [] }), actions: ['next', 'play'] }
      }
      if (t === 'pick') return { state: st(s, { pick: event.indexes.slice() }), actions: ['commit'] }
      break
    }

    case 'waiting': {
      const cmd = handleCommand(s, event)
      if (cmd) return cmd
      // ⚠️ Task 3b:20 秒只播一句提醒(remind),不是整段重念题目;也不自动跳题。
      if (t === 'tick20s') return { state: s, actions: ['remind'] }
      break
    }

    case 'revealed': {
      const cmd = handleCommand(s, event)
      if (cmd) return cmd
      break
    }
  }
  return { state: s, actions: [] }
}

/** 指令统一处理(所有阶段共用) */
function handleCommand(s, event) {
  if (!event || event.kind !== 'command') return null
  switch (event.command) {
    case 'next':
      return { state: st(s, { phase: 'reading', pick: [], retryCount: 0 }), actions: ['next', 'play'] }
    case 'repeat':
      return { state: st(s, { phase: 'reading', pick: [], retryCount: 0 }), actions: ['play'] }
    case 'quit':
      return { state: st(s, { phase: 'idle', pick: [], retryCount: 0 }), actions: ['stopAll', 'exit'] }
    case 'reveal':
      return { state: st(s, { phase: 'revealed' }), actions: ['reveal'] }
    case 'retry':
      return { state: st(s, { phase: 'reading', pick: [], retryCount: 0 }), actions: ['retry', 'play'] }
    case 'confirm':
      if (s.phase === 'fixing') {
        return { state: st(s, { phase: 'reading', pick: [] }), actions: ['next', 'play'] }
      }
      return null
    case 'redo':
      return { state: st(s, { pick: [] }), actions: ['commit'] }
    // 说「查看原文」= 收尾(停播放/丢录音)+ 退出语音,跳转交给页面钩子 voiceOpenSource()
    case 'source':
      return { state: st(s, { phase: 'idle', pick: [], retryCount: 0 }), actions: ['stopAll', 'exit', 'openSource'] }
    default:
      return null
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 副作用层:把 reduce 给出的 action 真的落到 tts / asr 上。
// 页面只做「皮」—— 覆写 voiceTexts / voiceOptions / voiceCommit / voiceGoto /
// voiceReveal / voiceRetry 这几个钩子,其余(播放/录音窗/上传/收尾)都在这里。
// ─────────────────────────────────────────────────────────────────────────

const tts = require('../utils/tts')
const asr = require('../utils/asr')
const { parseAnswer } = require('../utils/voice-answer')

const WINDOW_MS = 5000      // 固定作答窗
const FIX_MS = 3000         // 3 秒纠错窗
const IDLE_TICK_MS = 20000  // waiting 20 秒提醒一次
const SHOW_STEM_KEY = 'voiceQuizShowStem'

const behavior = Behavior({
  data: {
    voiceMode: false,
    voicePhase: 'idle',
    voicePick: [],
    voiceHint: '',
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
      this.setData({ voiceMode: true, voicePick: [] })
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
      const texts = this.voiceTexts ? this.voiceTexts() : {}
      for (const a of actions) {
        if (a === 'stopAll') { tts.stopAll(); asr.abortRecording() }
        else if (a === 'play') {
          // ⚠️ 播放前必须丢录音:麦克风和扬声器互抢
          asr.abortRecording()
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
        // ⚠️ Task 3b:remind 只播提醒,不重念题目;openSource 把跳转交给页面钩子
        else if (a === 'remind') tts.play('说「下一题」可以跳过', {})
        else if (a === 'openSource') this.voiceOpenSource && this.voiceOpenSource()
        else if (a === 'exit') this.voiceTeardown(false)
      }
    },

    // 固定 5 秒作答窗(微信录音没有静音检测,只能定时停)
    startWindow() {
      asr.abortRecording()
      tts.stopAll()
      this.setData({ voiceBusy: false })
      // ⚠️ 计划缺口(已补):upload() 读的 this._lastFile 在原稿里没人赋值 —— 本次录音的文件
      //    路径只能从录音回调的 tempFilePath 拿(asr.js:117 / behaviors/voice-input.js:46),
      //    所以必须把 onDone 接住;开录前先把上一轮的路径作废,免得拿旧文件去识别(答错题)。
      this._lastFile = ''
      this._uploadPending = false
      asr.startRecord({
        onDone: (res) => {
          this._lastFile = (res && res.tempFilePath) || ''
          if (this._uploadPending) this.upload()   // 停止回调晚于 windowEnd 时补上这次上传
        },
      })
      clearTimeout(this._win)
      this._win = setTimeout(() => this.dispatch({ type: 'windowEnd' }), WINDOW_MS)
    },

    stopWindow() {
      clearTimeout(this._win)
      asr.stopRecord(false)   // false = 保留结果去识别
    },

    upload() {
      const self = this
      const filePath = this._lastFile || ''
      // ⚠️ 计划缺口(已补):「停止录音」的回调是异步的,原稿在同一个 tick 里就 transcribe,
      //    真机上只会拿到空路径(第一题)或上一题的文件 —— 这里等回调把路径交上来再传。
      if (!filePath) { this._uploadPending = true; return }
      this._uploadPending = false
      asr.transcribe(filePath, {
        onDone(res) {
          asr.cleanupFile(filePath)
          const parsed = parseAnswer(res.text, self.voiceOptions ? self.voiceOptions() : [])
          self.dispatch(Object.assign({ type: 'recognized' }, parsed))
        },
        onFail() {
          asr.cleanupFile(filePath)
          self.dispatch({ type: 'error' })
        },
      })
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
      this._uploadPending = false
      tts.stopAll()
      asr.abortRecording()
      wx.setKeepScreenOn({ keepScreenOn: false })
      if (alsoSetData !== false) {
        this.setData({ voiceMode: false, voicePhase: 'idle', voicePick: [], voiceRetryCount: 0 })
      }
    },

    // 页面覆写这三个钩子把状态接进自家 data
    voiceQtype() { return 'single_choice' },
    voiceMode2() { return 'practice' },
  },
})

module.exports = { reduce, INITIAL, behavior, WINDOW_MS, FIX_MS }
