/**
 * 语音答题状态机(纯 reducer,零依赖,可单测)。
 * 副作用(播放/录音/上传)在 behaviors/voice-quiz.js,那里只导出 Behavior。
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

const WINDOW_MS = 5000      // 固定作答窗
const FIX_MS = 3000         // 3 秒纠错窗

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

module.exports = { INITIAL, reduce, WINDOW_MS, FIX_MS }
