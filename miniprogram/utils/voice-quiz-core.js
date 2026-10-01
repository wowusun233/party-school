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
// 播完音到真正开录之间的缓冲 —— 真机上刚播完就抢音频通道会 operateRecorder:fail
const RECORD_ARM_MS = 250
// ⚠️ Task 16:「停止录音」的回调是异步的,upload() 必须先等它把文件交上来;
//    但真机上录音被系统打断 / 与扬声器抢通道失败时,onDone 可能**根本不来** ——
//    没有这个上限,界面就永远停在「正在识别…」(既不重念也不报错)。
//    契约值放这里(和 WINDOW_MS/FIX_MS/RECORD_ARM_MS 一起),别再挂到 Behavior 导出对象上
//    —— Behavior 顶层只许框架认得的那几个字段(definitions.test.js A 段守着)。
const UPLOAD_WAIT_MS = 1500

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
  // ⚠️ Task 19(真机反馈「自主练习按住说答案,但是说完答案呢,也没帮我答题啊」):
  //    按住说话 = 用户主动要求"现在听",**必须在按下的瞬间把相位推进到 listening**。
  //    否则:用户在"正在读题"(reading)时按住说话 → 松手派发的 windowEnd 只在 listening 阶段
  //    被处理,落到 reading 就是**没人处理**;识别结果随后回来走的是 reading 的 `recognized`
  //    分支 —— 按 Task 6 的护栏被当"迟到结果"**丢弃**,界面表现就是「说完了,什么都没发生」。
  //    注意动作**只给 stopAll**:录音由页面在手势里起(handlers 那边要留音频通道缓冲),
  //    这里再给 'record' 会双重起录。
  if (t === 'pressStart') {
    if (s.phase === 'recognizing') return { state: s, actions: [] }   // 正在识别,别叠
    return { state: st(s, { phase: 'listening' }), actions: ['stopAll'] }
  }

  switch (s.phase) {
    case 'idle':
      if (t === 'start') return { state: st(s, { phase: 'reading', retryCount: 0, pick: [] }), actions: ['stopAll', 'play'] }
      break

    case 'reading':
      if (t === 'readEnd') return { state: st(s, { phase: 'listening' }), actions: ['record'] }
      // ⚠️ Task 6:这里**不能**直接 `return handleCommand(s, event)` —— 它可能返回 null
      //    (指令只在特定阶段有意义,例如 confirm 只在 fixing),而 null 传给 behavior 的
      //    dispatch 会在读 r.state.phase 时抛 TypeError。更要紧的是迟到的识别结果:
      //    5 秒窗已结束、识别还在上传时用户点了「跳过本题」,阶段已翻到 reading,
      //    识别结果随后才回来 —— 那时必须**忽略**它(它属于上一题),绝不能落到新题上。
      if (t === 'recognized') {
        const cmd = handleCommand(s, event)
        if (cmd) return cmd
      }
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
    // Task 6:说「上一题」→ 翻回去并接着读题。答案存在**页面** data 里,reducer 一行都不碰
    //    (所以「已答内容还在」),这里只清掉语音侧本题的 pick,免得它跟到上一题去。
    case 'prev':
      return { state: st(s, { phase: 'reading', pick: [], retryCount: 0 }), actions: ['prev', 'play'] }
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
    // ⚠️ Task 6 核心设计原则:不可逆动作(交卷/提交)不允许语音执行。
    //    练习与考试一视同仁 —— 只播一句「这一步要你自己点」并停在 waiting,
    //    真正的提交仍然只能靠用户手点按钮 + 原来的确认框。
    case 'submit':
      return { state: st(s, { phase: 'waiting' }), actions: ['askManual'] }
    case 'redo':
      return { state: st(s, { pick: [] }), actions: ['commit'] }
    // 说「查看原文」= 收尾(停播放/丢录音)+ 退出语音,跳转交给页面钩子 voiceOpenSource()
    case 'source':
      return { state: st(s, { phase: 'idle', pick: [], retryCount: 0 }), actions: ['stopAll', 'exit', 'openSource'] }
    default:
      return null
  }
}

module.exports = { INITIAL, reduce, WINDOW_MS, FIX_MS, RECORD_ARM_MS, UPLOAD_WAIT_MS }
