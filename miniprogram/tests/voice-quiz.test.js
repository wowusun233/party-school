// ⚠️ 小程序全局(Behavior/wx)在 Node 里不存在:必须在 require 行为文件之前补上
//    (照 tests/voice-input.test.js:34,42 的做法)。K 段会再用假 tts/asr 覆盖一遍。
global.wx = global.wx || {
  getStorageSync: () => true,
  setStorageSync: () => {},
  setKeepScreenOn: () => {},
  showToast: () => {},
}
global.Behavior = global.Behavior || ((def) => def)

const { reduce, INITIAL } = require('../utils/voice-quiz-core')

let passed = 0, failed = 0
function ok(m) { passed++; console.log('  ok   ' + m) }
function bad(m) { failed++; console.log('  FAIL ' + m) }
function has(list, x, m) { list.indexOf(x) >= 0 ? ok(m) : bad(m + '  actions=' + JSON.stringify(list)) }
function is(a, e, m) { a === e ? ok(m) : bad(m + '  期望 ' + e + ' 实际 ' + a) }

function st(over) {
  return Object.assign({}, INITIAL, { mode: 'practice', qtype: 'single_choice' }, over)
}
function go(state, type, extra) {
  return reduce(state, Object.assign({ type }, extra || {}))
}

console.log('A. 开与关')
let r = go(st(), 'start')
is(r.state.phase, 'reading', 'start -> reading')
has(r.actions, 'play', 'start 要播放题目')
has(r.actions, 'stopAll', 'start 先停掉上一轮的播放/录音')
r = go(r.state, 'exit')
is(r.state.phase, 'idle', 'exit -> idle')
has(r.actions, 'exit', 'exit 要通知页面收尾')

console.log('B. 读题 -> 听 -> 识别')
r = go(go(st(), 'start').state, 'readEnd')
is(r.state.phase, 'listening', 'readEnd -> listening')
has(r.actions, 'record', 'readEnd 要开录音(固定 5 秒窗)')
r = go(r.state, 'windowEnd')
is(r.state.phase, 'recognizing', 'windowEnd -> recognizing')
has(r.actions, 'stopRecord', 'windowEnd 停录音')
has(r.actions, 'transcribe', 'windowEnd 上传识别')

console.log('C. 单选题:命中 -> 3 秒纠错窗 -> 自动下一题')
r = go(go(st(), 'start').state, 'readEnd')
r = go(r.state, 'windowEnd')
r = go(r.state, 'recognized', { kind: 'option', indexes: [1], command: null })
is(r.state.phase, 'fixing', '命中选项 -> fixing(3 秒纠错窗)')
is(r.state.pick.join(','), '1', '选中 B 记在 state.pick')
has(r.actions, 'commit', 'fixing 立刻落一次答案(用户能看到 B 被标上)')
r = go(r.state, 'fixTimeout')
is(r.state.phase, 'reading', 'fixTimeout -> 下一题并读题')
has(r.actions, 'next', 'fixTimeout 要翻页')
has(r.actions, 'play', 'fixTimeout 后接着读下一题')

console.log('D. 纠错窗里改答案 / 重说')
r = go(go(st(), 'start').state, 'readEnd')
r = go(r.state, 'windowEnd')
r = go(r.state, 'recognized', { kind: 'option', indexes: [1], command: null })
r = go(r.state, 'recognized', { kind: 'option', indexes: [2], command: null })
is(r.state.pick.join(','), '2', '纠错窗里说别的字母 = 改答案(覆盖)')
has(r.actions, 'commit', '改完再落一次答案')
r = go(r.state, 'recognized', { kind: 'command', command: 'repeat', indexes: [] })
is(r.state.pick.length, 0, '说「再说一遍」清空本题选择')
is(r.state.phase, 'reading', 'repeat -> 回到读题')

console.log('E. 没听清:第一次自动重念,第二次等用户')
r = go(go(go(st(), 'start').state, 'readEnd').state, 'windowEnd')
r = go(r.state, 'recognized', { kind: 'unknown', indexes: [], command: null })
is(r.state.phase, 'reading', '第一次没听清 -> 自动重念(readEnd 会再给 5 秒)')
is(r.state.retryCount, 1, '重试次数 +1')
has(r.actions, 'askRepeat', '会播一句「没听清,再说一遍」')
r = go(go(r.state, 'readEnd').state, 'windowEnd')
r = go(r.state, 'recognized', { kind: 'unknown', indexes: [], command: null })
is(r.state.phase, 'waiting', '第二次没听清 -> waiting(不再自动重念)')

console.log('F. waiting 里用户说了算')
has(go(st({ phase: 'waiting' }), 'recognized', { kind: 'command', command: 'repeat' }).actions, 'play',
  'waiting + 再说一遍 -> 重念')
r = go(st({ phase: 'waiting' }), 'recognized', { kind: 'command', command: 'next' })
has(r.actions, 'next', 'waiting + 下一题 -> 跳过')
is(r.state.phase, 'reading', '跳过之后继续读题')
r = go(st({ phase: 'waiting' }), 'tick20s')
// ⚠️ Task 3b:20 秒到点只播一句提醒(remind),不再整段重念题目(play)
has(r.actions, 'remind', '20 秒没动静只播一句提醒,不自动跳题')
is(r.state.phase, 'waiting', '提醒后仍停在 waiting')

console.log('G. 多选:必须说确认才提交')
r = go(st({ qtype: 'multi_choice' }), 'start')
r = go(r.state, 'readEnd')
r = go(r.state, 'windowEnd')
r = go(r.state, 'recognized', { kind: 'options', indexes: [0, 2], command: null })
is(r.state.phase, 'fixing', '多选命中 -> fixing')
is(r.state.pick.join(','), '0,2', '多选记两个')
r = go(r.state, 'recognized', { kind: 'remove', indexes: [2], command: null })
is(r.state.pick.join(','), '0', '说「去掉C」= 从已选里减掉')
r = go(r.state, 'fixTimeout')
is(r.state.phase, 'fixing', '⚠️ 多选的纠错窗超时也不翻页(组合答案不能替你决定)')
is(r.actions.indexOf('next'), -1, '多选 fixTimeout 不含 next')
r = go(r.state, 'recognized', { kind: 'command', command: 'confirm', indexes: [] })
is(r.state.phase, 'reading', '多选说「确认」才翻页')
has(r.actions, 'next', '确认后才 next')

console.log('H. 练习特有:查看对错 / 重答')
r = go(st({ phase: 'fixing', pick: [1], index: 0 }), 'recognized',
  { kind: 'command', command: 'reveal', indexes: [] })
is(r.state.phase, 'revealed', '说「查看对错」-> revealed')
has(r.actions, 'reveal', '通知页面打开结果面板')
r = go(r.state, 'recognized', { kind: 'command', command: 'retry', indexes: [] })
is(r.state.phase, 'reading', '说「重答」-> 清空重做')
is(r.state.pick.length, 0, '重答要清空选择')

console.log('I. 考试:交卷不允许语音执行')
r = go(st({ mode: 'exam' }), 'recognized', { kind: 'command', command: 'quit', indexes: [] })
is(r.state.phase, 'idle', '考试里说「退出」仍然退出语音模式(但不清空已答)')
const guard = reduce(st({ mode: 'exam' }), { type: 'submitByVoice' })
is(guard.state.phase, 'waiting', '考试里语音交卷 -> 只进 waiting 等手动')
has(guard.actions, 'play', '并提示「交卷需要手动确认」')

console.log('J. 异常兜底')
r = go(st({ phase: 'listening' }), 'error')
is(r.state.phase, 'idle', '服务异常 -> 回 idle(回手动答题)')
has(r.actions, 'stopAll', '异常要停播放/录音')

console.log('K. 副作用层:动作 -> 真的调用 tts/asr(用假实现)')
{
  // ⚠️ 小程序全局(Behavior/wx)在 Node 里不存在,必须先补上 —— 照 tests/voice-input.test.js:34,42 的做法
  global.wx = {
    getStorageSync: () => true,
    setStorageSync: () => {},
    setKeepScreenOn: () => {},
    showToast: () => {},
  }
  global.Behavior = (def) => def

  const path = require('path')
  const asrPath = path.join(__dirname, '..', 'utils', 'asr.js')
  const ttsPath = path.join(__dirname, '..', 'utils', 'tts.js')
  const calls = []
  let hooks = {}
  // ⚠️ Task 4c:假 asr 必须**以真实模块为底**,只覆盖碰硬件/网络的方法(其余保持真实行为,
  //    接口天然一致)。原稿自己多写了一个 abortRecording —— 假实现比真实现宽,把
  //    「asr.js 根本没导出这个方法」的真 bug 盖住了(真机一开语音模式就 TypeError)。
  const realAsrBase = require('../utils/asr')
  const fakeAsr = Object.assign({}, realAsrBase, {
    // ⚠️ 计划 K 段补丁:startRecord(hooks) 必须把录音回调接住 ——
    //    本次录音的文件路径只能从 onStop 的 tempFilePath 拿(见 utils/asr.js:117)
    startRecord: (h) => { calls.push('record'); hooks = h || {} },
    stopRecord: (d) => { calls.push('stopRecord:' + !!d) },
    transcribe: (p, o) => { calls.push('transcribe'); hooks = o },
    cleanupFile: () => calls.push('cleanup'),
  })
  const fakeTts = {
    stopAll: () => calls.push('stopAll'),
    play: (text, o) => { calls.push('play'); hooks = o || {} },
  }
  require.cache[asrPath] = { id: asrPath, filename: asrPath, loaded: true, exports: fakeAsr }
  require.cache[ttsPath] = { id: ttsPath, filename: ttsPath, loaded: true, exports: fakeTts }
  delete require.cache[require.resolve('../behaviors/voice-quiz')]
  const quizBehavior = require('../behaviors/voice-quiz')

  const host = {
    // ⚠️ 计划 K 段补丁:voiceMode 必须是 false —— 为 true 时 onToggleVoice 是「关」(走收尾),不会读题
    data: { voicePhase: 'idle', voiceMode: false, showStem: true, voicePick: [] },
    setData(o) { Object.assign(this.data, o) },
    voiceQuestionText: () => '题干',
    voiceOptions: () => [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
    voiceCommit(indexes) { calls.push('commit:' + indexes.join(',')) },
    voiceGoto(d) { calls.push('goto:' + d) },
    voiceReveal() { calls.push('reveal') },
    voiceRetry() { calls.push('retry') },
  }
  for (const k of Object.keys(quizBehavior.methods)) host[k] = quizBehavior.methods[k].bind(host)

  host.onToggleVoice()
  if (calls.indexOf('stopAll') >= 0 && calls.indexOf('play') >= 0) ok('开启语音模式 -> 停播放后再读题')
  else bad('开启没按顺序调 tts: ' + JSON.stringify(calls))

  hooks.onEnd && hooks.onEnd()
  if (calls.indexOf('record') >= 0) ok('读题播完 -> onEnd 自动开录音')
  else bad('onEnd 没有触发录音')

  // ⚠️ 计划 K 段补丁:① 录音停止回调是异步的,同步测试里手动把本次录音文件交给副作用层;
  //    ② 5 秒窗到点(windowEnd)才会上传识别,这里手动收窗口(测试不等 5 秒)
  hooks.onDone && hooks.onDone({ tempFilePath: 'a.mp3' })
  clearTimeout(host._win)
  host.dispatch({ type: 'windowEnd' })
  if (calls.indexOf('transcribe') >= 0) ok('5 秒窗到点 -> 停止录音并上传识别')
  else bad('窗口到点没上传识别: ' + JSON.stringify(calls))

  hooks.onDone && hooks.onDone({ text: 'B', filePath: '' })
  if (calls.indexOf('commit:1') >= 0) ok('识别到 B -> 调 voiceCommit([1]) 让页面落答案')
  else bad('识别结果没落到答案上: ' + JSON.stringify(calls))
  if (calls.indexOf('stopRecord:true') >= 0 || calls.indexOf('stopRecord:false') >= 0) ok('识别后收尾录音')
  else bad('识别后没停录音')

  // ⚠️ Task 4c:假 asr 必须由真实模块派生:否则"假实现比真实现宽"会掩盖 asr.abortRecording 这类 bug
  global.wx.getRecorderManager = () => ({
    start() {}, stop() {}, onStart() {}, onStop() {}, onError() {}, onFrameRecorded() {},
  })
  const realAsr = require('../utils/asr')
  const fakeKeys = Object.keys(fakeAsr)
  const extra = fakeKeys.filter((k) => !(k in realAsr))
  if (!extra.length) ok('假 asr 没有真 asr 不存在的方法')
  else bad('假 asr 多出真 asr 没有的方法: ' + extra.join(','))
  // ⚠️ 上面这行 require 命中的其实是塞进 require.cache 的假模块(所以恒真);
  //    真正钉住"假实现不比真实现宽"的是派生时留下的真模块引用 realAsrBase。
  const extraVsReal = fakeKeys.filter((k) => !(k in realAsrBase))
  if (!extraVsReal.length) ok('假 asr 相对真模块没多出方法(派生式保证真实现是下限)')
  else bad('假 asr 相对真模块多出方法: ' + extraVsReal.join(','))

  // 开语音模式不许抛错(真机上这一步会真的调录音器收口)
  let threw = null
  try { host.onToggleVoice() } catch (e) { threw = e }
  if (!threw) ok('开启语音模式不抛错(不依赖不存在的 asr 方法)')
  else bad('开启语音模式抛错: ' + (threw && threw.message))
}

console.log('L. 练习钩子:reveal / retry 会回调页面')
{
  // ⚠️ 计划写的是 `const { behavior } = require('../behaviors/voice-quiz')` —— 实际(见 index.js:8-10)
  //    该文件顶层**就是** Behavior 定义本身(纯逻辑已拆到 utils/voice-quiz-core.js),没有 .behavior 层,
  //    也没有具名 `behavior` 导出。这里按实际写法取 .methods。
  const quizBehavior = require('../behaviors/voice-quiz')
  const calls = []
  const host = {
    data: { voicePhase: 'fixing', voicePick: [1], voiceMode: true },
    setData(o) { Object.assign(this.data, o) },
    voiceReveal() { calls.push('reveal') },
    voiceRetry() { calls.push('retry') },
    voiceCommit() {}, voiceGoto() {},
    voiceTexts: () => ({ question: 'x' }), voiceOptions: () => [{ key: 'A', text: '甲' }],
    voiceQtype: () => 'single_choice', voiceMode2: () => 'practice',
  }
  for (const k of Object.keys(quizBehavior.methods)) host[k] = quizBehavior.methods[k].bind(host)

  host.dispatch({ type: 'recognized', kind: 'command', command: 'reveal', indexes: [] })
  if (calls.indexOf('reveal') >= 0) ok('说「查看对错」-> 调页面 voiceReveal()')
  else bad('reveal 没回调页面')
  is(host.data.voicePhase, 'revealed', 'reveal 后阶段 = revealed')

  host.dispatch({ type: 'recognized', kind: 'command', command: 'retry', indexes: [] })
  if (calls.indexOf('retry') >= 0) ok('说「重答」-> 调页面 voiceRetry()')
  else bad('retry 没回调页面')
  if (host.data.voicePick.length === 0) ok('重答后清空选择')
  else bad('重答没有清空选择')
}

console.log('L2. 页面钩子:voiceReveal / voiceRetry 真的接到既有逻辑上')
{
  // 计划只验了「状态机会回调页面」——可页面若没实现这两个钩子,runActions 里的
  // `this.voiceReveal && this.voiceReveal()` 会**静默跳过**(说「查看对错」毫无反应)。
  // 本页是 Page({...}) 且依赖都能在 Node 里加载,所以直接把真实页面定义抓出来测。
  let pageDef = null
  global.Page = (def) => { pageDef = def }
  require('../subpkg-exam/test-taking/index.js')

  const pageCalls = []
  const q1 = { id: 'q1', question_type: 'single_choice', content: '题干', options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }] }
  const q2 = { id: 'q2', question_type: 'single_choice', content: '题干2', options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }] }
  const pageHost = {
    data: Object.assign({}, pageDef.data, {
      mode: 'practice',
      currentIndex: 0,
      questions: [q1, q2],
      currentQuestion: q1,
      answers: { q1: 'B', q2: 'A' },
      revealed: { q1: true },
      markedQuestions: { q1: true, q2: true },
      answeredCount: 2,
      voicePick: [1],
    }),
    setData(o) { Object.assign(this.data, o) },
  }
  for (const k of Object.keys(pageDef)) {
    if (typeof pageDef[k] === 'function') pageHost[k] = pageDef[k].bind(pageHost)
  }
  // 既有核对入口只验「被调到」,不重测它的判分逻辑
  pageHost.onRevealAnswer = () => pageCalls.push('reveal')

  if (typeof pageDef.voiceReveal === 'function') {
    ok('页面声明了 voiceReveal')
    pageHost.voiceReveal()
    if (pageCalls.indexOf('reveal') >= 0) ok('页面 voiceReveal() -> 复用既有 onRevealAnswer()')
    else bad('页面 voiceReveal() 没有调 onRevealAnswer()')
  } else bad('页面缺少 voiceReveal 钩子(状态机的 reveal 动作没人应)')

  if (typeof pageDef.voiceRetry === 'function') {
    ok('页面声明了 voiceRetry')
    pageHost.voiceRetry()
    is(pageHost.data.answers.q1, undefined, '重答:清掉本题答案')
    is(pageHost.data.revealed.q1, undefined, '重答:清掉核对结果(否则该题被锁死,改不了)')
    is(pageHost.data.answers.q2, 'A', '重答:不动别的题')
    is(pageHost.data.markedQuestions.q1, undefined, '重答:答题卡该题回到未答')
    is(pageHost.data.answeredCount, 1, '重答:已答计数同步减一(与 onAnswerTap 同一算法)')
    is(pageHost.data.voicePick.length, 0, '重答:清空语音选择')
    const opts = (pageHost.data.currentQuestion || {})._options || []
    is(opts.some((o) => o._selected), false, '重答:选项高亮清掉(不能还显示已选)')
  } else bad('页面缺少 voiceRetry 钩子(状态机的 retry 动作没人应)')

  // 正式考试:这两个钩子必须什么都不做(不可逆动作/核对对错都不属于考试)
  pageHost.data.mode = 'exam'
  pageCalls.length = 0
  const beforeAnswers = JSON.stringify(pageHost.data.answers)
  if (typeof pageDef.voiceReveal === 'function') pageDef.voiceReveal.call(pageHost)
  if (typeof pageDef.voiceRetry === 'function') pageDef.voiceRetry.call(pageHost)
  if (!pageCalls.length && JSON.stringify(pageHost.data.answers) === beforeAnswers) {
    ok('正式考试:说「查看对错 / 重答」不动页面(只有练习模式才认)')
  } else bad('正式考试里 reveal/retry 改了页面数据')
}

console.log('N. waiting 20 秒:只播提醒,不重念题目')
{
  const { reduce, INITIAL } = require('../utils/voice-quiz-core')
  const r = reduce(Object.assign({}, INITIAL, { phase: 'waiting' }), { type: 'tick20s' })
  if (r.actions.join(',') === 'remind') ok('tick20s -> 只 remind(不再整段 play)')
  else bad('tick20s 动作不对: ' + JSON.stringify(r.actions))
  if (r.state.phase === 'waiting') ok('提醒后仍停在 waiting,不自动跳题')
  else bad('提醒后阶段被改了: ' + r.state.phase)
}

console.log('O. 说「查看原文」-> 退出语音并交给页面跳转')
{
  const { reduce, INITIAL } = require('../utils/voice-quiz-core')
  const r = reduce(Object.assign({}, INITIAL, { phase: 'reading', mode: 'review' }),
    { type: 'recognized', kind: 'command', command: 'source', indexes: [] })
  if (r.actions.indexOf('openSource') >= 0) ok('含 openSource(页面去跳文章详情)')
  else bad('没有 openSource: ' + JSON.stringify(r.actions))
  if (r.actions.indexOf('stopAll') >= 0) ok('跳走前先停播放/丢录音')
  else bad('跳走前没收尾')
  if (r.state.phase === 'idle') ok('跳走时语音模式退出(idle)')
  else bad('阶段没回 idle: ' + r.state.phase)
}

console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
process.exit(failed ? 1 : 0)
