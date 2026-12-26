// ⚠️ 小程序全局(Behavior/wx)在 Node 里不存在:必须在 require 行为文件之前补上
//    (照 tests/voice-input.test.js:34,42 的做法)。K 段会再用假 tts/asr 覆盖一遍。
global.wx = global.wx || {
  getStorageSync: () => true,
  setStorageSync: () => {},
  setKeepScreenOn: () => {},
  showToast: () => {},
}
global.Behavior = global.Behavior || ((def) => def)

const path = require('path')
const { reduce, INITIAL, RECORD_ARM_MS, UPLOAD_WAIT_MS,
  PRESS_ARM_MS, MIN_RECORD_MS } = require('../utils/voice-quiz-core')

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

// ⚠️ K 段之后所有段落都跑在下面这个 async 块里：Task 9 给开录加了
//    RECORD_ARM_MS 缓冲，要把 250ms 等实了才能断言"录音真的开了"。
//    只等 300ms(等实了缓冲)，不等真正的 5 秒录音窗 —— 窗口仍由测试手动 clearTimeout + windowEnd 收掉。
//    本段之前的 A–J 是纯 reduce，没有定时器，保持同步不受影响。
;(async () => {
  // ⚠️ Task 25:假 asr 的 transcribe 必须按**真契约**回调 —— onDone(text) 传**字符串**
//    (utils/asr.js:234)。原来传 {text:'B'} 对象,恰好把"读错字段"的 bug 藏住了。
console.log('K. 副作用层:动作 -> 真的调用 tts/asr(用假实现)')
  {
    // ⚠️ 小程序全局(Behavior/wx)在 Node 里不存在,必须先补上 —— 照 tests/voice-input.test.js:34,42 的做法
    global.wx = {
      getStorageSync: () => true,
      setStorageSync: () => {},
      setKeepScreenOn: () => {},
      showToast: () => {},
      showModal: () => {},
      getSetting: (o) => o.success && o.success({ authSetting: { 'scope.record': true } }),
      authorize: (o) => o.success && o.success(),
    }
    global.Behavior = (def) => def

    const asrPath = path.join(__dirname, '..', 'utils', 'asr.js')
    const ttsPath = path.join(__dirname, '..', 'utils', 'tts.js')
    const calls = []
    let hooks = {}
    let auth = null
    // ⚠️ Task 4c:假 asr 必须**以真实模块为底**,只覆盖碰硬件/网络的方法(其余保持真实行为,
    //    接口天然一致)。原稿自己多写了一个 abortRecording —— 假实现比真实现宽,把
    //    「asr.js 根本没导出这个方法」的真 bug 盖住了(真机一开语音模式就 TypeError)。
    const realAsrBase = require('../utils/asr')
    const fakeAsr = Object.assign({}, realAsrBase, {
      // ⚠️ Task 9:startWindow 改成"先授权再录"之后,这里也必须把授权钩子交出来
      //    (照 utils/asr.js:161 的契约),否则本段会在授权那步断掉。
      ensureRecordAuth: (h) => { calls.push('auth'); auth = h || {} },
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
      // ⚠️ Task 17:本段钉的是**自动听 5 秒窗**这条支路(用户显式打开后仍要能用),
      //    所以 voiceAuto 必须显式置 true —— 它的默认值是 false(主路径已改成按住说话)。
      data: { voicePhase: 'idle', voiceMode: false, showStem: true, voicePick: [], voiceAuto: true },
      setData(o) { Object.assign(this.data, o) },
      voiceQuestionText: () => '题干',
      // Task 15:四个选项(C 要真的存在,才验得出「说 C 被听成『西』」这条真机路径)
      voiceOptions: () => [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' },
        { key: 'C', text: '丙' }, { key: 'D', text: '丁' }],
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
    if (calls.indexOf('auth') >= 0 && calls.indexOf('record') < 0) {
      ok('读题播完 -> 先要麦克风权限,还没真的开录')
    } else bad('readEnd 之后没有先走授权: ' + JSON.stringify(calls))
    auth && auth.onGranted()
    await new Promise((res) => setTimeout(res, 300))   // 等实 RECORD_ARM_MS 缓冲
    if (calls.indexOf('record') >= 0) ok('授权通过 + 缓冲结束 -> 自动开录音')
    else bad('授权通过后没有开录音: ' + JSON.stringify(calls))

    // ⚠️ 计划 K 段补丁:① 录音停止回调是异步的,同步测试里手动把本次录音文件交给副作用层;
    //    ② 5 秒窗到点(windowEnd)才会上传识别,这里手动收窗口(测试不等 5 秒)
    hooks.onDone && hooks.onDone({ tempFilePath: 'a.mp3' })
    clearTimeout(host._win)
    host.dispatch({ type: 'windowEnd' })
    if (calls.indexOf('transcribe') >= 0) ok('5 秒窗到点 -> 停止录音并上传识别')
    else bad('窗口到点没上传识别: ' + JSON.stringify(calls))

    hooks.onDone && hooks.onDone('B')
    if (calls.indexOf('commit:1') >= 0) ok('识别到 B -> 调 voiceCommit([1]) 让页面落答案')
    else bad('识别结果没落到答案上: ' + JSON.stringify(calls))
    if (calls.indexOf('stopRecord:true') >= 0 || calls.indexOf('stopRecord:false') >= 0) ok('识别后收尾录音')
    else bad('识别后没停录音')

    // ⚠️ Task 15(真机反馈「我说了c，结果它没有帮我选择，还重新读题」)两条:
    //    ① 识别原文原来在 onDone 里被**直接丢弃** —— 用户看不到"它听成了什么",也无法远程判断
    //       是"没识别"还是"听错了";② 中文引擎把字母转成同音汉字("C" → 西)时,要兜底成 C,
    //       而不是归 unknown 让状态机按"没听清"把题目重念一遍。
    calls.length = 0
    hooks.onDone && hooks.onDone('西')
    is(host.data.voiceHeard, '西', '识别原文进了 voiceHeard(用户能看到"它听成了什么")')
    if (calls.indexOf('commit:2') >= 0) ok('说 C 被听成「西」-> 兜底成 C 并落答案(不再重念题)')
    else bad('「西」没兜底成 C: ' + JSON.stringify(calls))

    // 没听清(解析不出来)时原文同样要留着 —— 用户才知道刚才为什么又念了一遍
    hooks.onDone && hooks.onDone('西区')
    is(host.data.voiceHeard, '西区', '解析不出来时 voiceHeard 也保留原文')

    // ⚠️ Task 22(真机 2026-10-01 20:23 那张截图「没听清，再说一遍」):录音起来了但
    //    **识别结果为空**。以前空文本照样写进 voiceHeard(等于界面上什么都不说),用户与 Lead
    //    都分不清"没录到声音"还是"听错了"。空识别必须有话说,且有文本时**绝不覆盖**原文。
    hooks.onDone && hooks.onDone('')
    is(host.data.voiceHeard, '（未识别出文字）', '空文本时不能推断用户没说话')

    // 识别服务失败:不能留着上一次的原文(用户会以为那就是这一次听到的)
    hooks.onFail && hooks.onFail()
    if (host.data.voiceHeard && host.data.voiceHeard !== '西区' && /失败/.test(host.data.voiceHeard)) {
      ok('识别失败 -> voiceHeard 变成失败提示,不是上一次的原文')
    } else bad('识别失败后 voiceHeard 不对: ' + JSON.stringify(host.data.voiceHeard))

    // 退出语音模式要清干净(下次进来/下一题不能显示上一轮的「听到：X」)
    host.voiceTeardown()
    is(host.data.voiceHeard, '', 'voiceTeardown 清空 voiceHeard')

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
    const r = reduce(Object.assign({}, INITIAL, { phase: 'waiting' }), { type: 'tick20s' })
    if (r.actions.join(',') === 'remind') ok('tick20s -> 只 remind(不再整段 play)')
    else bad('tick20s 动作不对: ' + JSON.stringify(r.actions))
    if (r.state.phase === 'waiting') ok('提醒后仍停在 waiting,不自动跳题')
    else bad('提醒后阶段被改了: ' + r.state.phase)
  }

  console.log('O. 说「查看原文」-> 退出语音并交给页面跳转')
  {
    const r = reduce(Object.assign({}, INITIAL, { phase: 'reading', mode: 'review' }),
      { type: 'recognized', kind: 'command', command: 'source', indexes: [] })
    if (r.actions.indexOf('openSource') >= 0) ok('含 openSource(页面去跳文章详情)')
    else bad('没有 openSource: ' + JSON.stringify(r.actions))
    if (r.actions.indexOf('stopAll') >= 0) ok('跳走前先停播放/丢录音')
    else bad('跳走前没收尾')
    if (r.state.phase === 'idle') ok('跳走时语音模式退出(idle)')
    else bad('阶段没回 idle: ' + r.state.phase)
  }

  console.log('P. Task 6 考试翻题:说「上一题」-> 翻回去并接着读题')
  {
    const r = reduce(Object.assign({}, INITIAL, { mode: 'exam', phase: 'fixing', pick: [2] }),
      { type: 'recognized', kind: 'command', command: 'prev', indexes: [] })
    if (r.actions.join(',') === 'prev,play') ok('prev -> 动作恰好是 prev,play(翻页 + 读题)')
    else bad('prev 动作不对: ' + JSON.stringify(r.actions))
    if (r.state.phase === 'reading') ok('prev 后回到 reading')
    else bad('prev 后阶段不对: ' + r.state.phase)
    // 答案存在页面 data 里,reducer 只清语音侧的选择 —— 绝不能顺手 commit 一次(那会把上一题答案写坏)
    if (r.actions.indexOf('commit') < 0) ok('prev 不会替页面 commit(上一题已答内容不受影响)')
    else bad('prev 竟然带 commit: ' + JSON.stringify(r.actions))
    if (r.state.pick.length === 0) ok('prev 清空语音侧选择(不把本题 pick 带到上一题)')
    else bad('prev 没清 pick: ' + JSON.stringify(r.state.pick))
  }

  console.log('Q. Task 6 说「交卷」:任何模式都只提示,绝不提交')
  {
    // ⚠️ reduce 现在(mode 不认 submit 时)会返回 null —— 测试自己先兜住,免得 RED 直接崩在
    //    第一段,后面的 R/S 根本跑不到。「reduce 不许返回 null」由 T 段单独钉。
    const safe = (state, event) => reduce(state, event) || { state: {}, actions: [] }
    for (const mode of ['exam', 'practice']) {
      const r = safe(Object.assign({}, INITIAL, { mode, phase: 'reading' }),
        { type: 'recognized', kind: 'command', command: 'submit', indexes: [] })
      if (r.actions.join(',') === 'askManual') ok(mode + ' 只说一句提示,不提交')
      else bad(mode + ' 的 submit 动作不对: ' + JSON.stringify(r.actions))
      if (r.state.phase === 'waiting') ok(mode + ' 停在 waiting 等用户手点')
      else bad(mode + ' 没有停在 waiting: ' + r.state.phase)
    }
    // 录音窗开着时说「交卷」也一样(识别结果落在 recognizing 阶段)
    const inRec = safe(Object.assign({}, INITIAL, { mode: 'exam', phase: 'recognizing' }),
      { type: 'recognized', kind: 'command', command: 'submit', indexes: [] })
    if (inRec.actions.join(',') === 'askManual' && inRec.state.phase === 'waiting') {
      ok('recognizing 阶段说「交卷」也只提示')
    } else bad('recognizing 阶段交卷不对: ' + JSON.stringify(inRec))
  }

  console.log('R. Task 6 副作用层:askManual 只播本页提示,不碰答案/不提交')
  {
    const quizBehavior = require('../behaviors/voice-quiz')
    const ttsPath = path.join(__dirname, '..', 'utils', 'tts.js')
    // K 段已经塞好假 tts(require.cache);这里只换掉 play,把播出去的文案抓下来
    const fakeTts = require.cache[ttsPath].exports
    const played = []
    fakeTts.play = (text) => played.push(text)

    // 页面真实定义(L2 段同一手法):交卷提示是**页面**按 mode 给的
    let pageDef = null
    global.Page = (def) => { pageDef = def }
    const pagePath = require.resolve('../subpkg-exam/test-taking/index.js')
    delete require.cache[pagePath]
    require(pagePath)

    const q1 = {
      id: 'q1', question_type: 'single_choice', content: '题干',
      options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' },
        { key: 'C', text: '丙' }, { key: 'D', text: '丁' }],
    }
    function hostFor(mode) {
      const host = {
        data: Object.assign({}, pageDef.data, {
          mode, currentIndex: 0, questions: [q1], currentQuestion: q1,
          answers: { q1: 'D' }, markedQuestions: { q1: true }, answeredCount: 1,
          voiceMode: true, voicePhase: 'fixing', voicePick: [3],
        }),
        setData(o) { Object.assign(this.data, o) },
      }
      for (const k of Object.keys(pageDef)) {
        if (typeof pageDef[k] === 'function') host[k] = pageDef[k].bind(host)
      }
      for (const k of Object.keys(quizBehavior.methods)) host[k] = quizBehavior.methods[k].bind(host)
      return host
    }

    const texts = {}
    for (const mode of ['exam', 'practice']) {
      const host = hostFor(mode)
      let submits = 0
      // 三个提交入口都设成绊线:只要被碰到就说明"语音把不可逆动作执行了"
      host.onConfirmSubmit = () => { submits++ }
      host.submitTest = () => { submits++ }
      host.submitPractice = () => { submits++ }
      played.length = 0

      host.dispatch({ type: 'recognized', kind: 'command', command: 'submit', indexes: [] })
      texts[mode] = host.voiceTexts().manualConfirm

      if (played.length === 1 && played[0] === texts[mode]) {
        ok(mode + ' 只播本页提示:「' + texts[mode] + '」')
      } else bad(mode + ' 播的文案不对: ' + JSON.stringify(played) + ' 期望 ' + texts[mode])
      if (submits === 0) ok(mode + ' 说「交卷」没碰任何提交入口')
      else bad(mode + ' 竟然触发了提交入口 x' + submits)
      is(host.data.answers.q1, 'D', mode + ' 已答内容原封不动')
      is(host.data.submitting, false, mode + ' 没有进入 submitting 态')
      is(host.data.voicePhase, 'waiting', mode + ' 停在 waiting 等用户手点')
    }
    if (texts.exam !== texts.practice && /手动/.test(texts.exam)) {
      ok('考试与练习的交卷提示文案不同,且考试明确说「手动」')
    } else bad('两种模式文案没区分: exam=' + texts.exam + ' practice=' + texts.practice)
    if (texts.practice === '提交需要你自己点一下') ok('练习文案 = 提交需要你自己点一下')
    else bad('练习文案不对: ' + texts.practice)
  }

  console.log('S. Task 6 翻题:先翻页,再念**新**题(别把上一题再念一遍)')
  {
    const quizBehavior = require('../behaviors/voice-quiz')
    const ttsPath = path.join(__dirname, '..', 'utils', 'tts.js')
    const played = []
    require.cache[ttsPath].exports.play = (text) => played.push(text)

    const questions = [{ id: 'q1', stem: '第一题' }, { id: 'q2', stem: '第二题' }]
    const host = {
      data: {
        voiceMode: true, voicePhase: 'fixing', voicePick: [], voiceRetryCount: 0,
        currentIndex: 0, questions, currentQuestion: questions[0],
      },
      setData(o) { Object.assign(this.data, o) },
      voiceTexts() {
        return { question: '第 ' + (this.data.currentIndex + 1) + ' 题。' + this.data.currentQuestion.stem }
      },
      voiceOptions: () => [],
      voiceCommit() {},
      voiceGoto(d) {
        const i = this.data.currentIndex + d
        if (i < 0 || i >= this.data.questions.length) return
        this.setData({ currentIndex: i, currentQuestion: this.data.questions[i] })
      },
      voiceQtype: () => 'single_choice', voiceMode2: () => 'exam',
    }
    for (const k of Object.keys(quizBehavior.methods)) host[k] = quizBehavior.methods[k].bind(host)

    host.dispatch({ type: 'recognized', kind: 'command', command: 'next', indexes: [] })
    is(played[played.length - 1], '第 2 题。第二题', '说「下一题」-> 念的是翻页后的新题')
    is(host.data.currentIndex, 1, '「下一题」确实翻页了')

    played.length = 0
    host.dispatch({ type: 'recognized', kind: 'command', command: 'prev', indexes: [] })
    is(played[played.length - 1], '第 1 题。第一题', '说「上一题」-> 翻回去并念回上一题')
    is(host.data.currentIndex, 0, '「上一题」确实翻回去了')
  }

  console.log('T. Task 6 兜底:迟到的识别结果不能让 reduce 返回 null')
  {
    // 真实场景:5 秒窗结束已在上传识别,用户这时点了「跳过本题」→ 阶段翻到 reading,
    // 识别结果随后才回来。旧写法 `if (t === 'recognized') return handleCommand(...)` 会
    // 把 null 交给 behavior 的 dispatch → 读 r.state.phase 直接 TypeError。
    const late = reduce(Object.assign({}, INITIAL, { mode: 'exam', phase: 'reading' }),
      { type: 'recognized', kind: 'option', indexes: [3] })
    if (late && late.state && late.actions) ok('reading 里收到迟到的识别结果 -> 仍是合法 { state, actions }')
    else bad('reduce 返回了 ' + JSON.stringify(late) + '(behavior 会在这里抛 TypeError)')
    is(late.state.phase, 'reading', '迟到的结果被忽略,阶段不变')
    is(late.actions.length, 0, '迟到的结果不产生动作(不会把上一题的答案落到新题上)')

    // 只在 fixing 有意义的指令,落到 reading 时也不能返回 null
    const confirm = reduce(Object.assign({}, INITIAL, { phase: 'reading' }),
      { type: 'recognized', kind: 'command', command: 'confirm', indexes: [] })
    if (confirm && confirm.state) ok('reading 里收到「确认」(只在 fixing 有意义)也不返回 null')
    else bad('confirm 在 reading 返回了 null')
  }

  console.log('U. Task 6 考试改答案:赋值语义(说 D 再改说 C 就是 C,不是叠加)')
  {
    const quizBehavior = require('../behaviors/voice-quiz')
    let pageDef = null
    global.Page = (def) => { pageDef = def }
    const pagePath = require.resolve('../subpkg-exam/test-taking/index.js')
    delete require.cache[pagePath]
    require(pagePath)

    const q1 = {
      id: 'q1', question_type: 'single_choice', content: '题干',
      options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' },
        { key: 'C', text: '丙' }, { key: 'D', text: '丁' }],
    }
    const saved = []
    const host = {
      data: Object.assign({}, pageDef.data, {
        mode: 'exam', currentIndex: 0, questions: [q1], currentQuestion: q1,
        answers: {}, markedQuestions: {}, answeredCount: 0,
        voiceMode: true, voicePhase: 'fixing', voicePick: [3],
      }),
      setData(o) { Object.assign(this.data, o) },
    }
    for (const k of Object.keys(pageDef)) {
      if (typeof pageDef[k] === 'function') host[k] = pageDef[k].bind(host)
    }
    // 每题即时保存的副产物(网络)不在本段范围,只钉「最终落下的答案是什么」
    host.saveAnswer = (qid, v) => saved.push(qid + '=' + v)

    host.voiceCommit([3])   // 第一遍:说 D
    is(host.data.answers.q1, 'D', '说 D -> 记为 D')
    host.voiceCommit([2])   // 3 秒纠错窗里改说 C
    is(host.data.answers.q1, 'C', '改说 C -> 覆盖成 C(赋值语义,不是叠加)')
    is(Array.isArray(host.data.answers.q1), false, '答案仍是单个字符串(没被并成数组/多选)')
    is(saved.join(','), 'q1=D,q1=C', '两次都走页面既有保存入口(考试每题即时保存)')
    const selected = (host.data.currentQuestion._options || []).filter((o) => o._selected).map((o) => o.key)
    is(selected.join(','), 'C', '选项高亮只剩 C(界面不会 D、C 都亮)')

    // 多选才允许"集合"语义:说 A、C 再改说 A —— 必须只剩 A(而不是 A、C 残留)
    const q2 = {
      id: 'q2', question_type: 'multi_choice', content: '题干',
      options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }, { key: 'C', text: '丙' }],
    }
    host.data.mode = 'practice'   // 练习不写库,避免多一次 saveAnswer 干扰(逻辑同一条)
    host.data.questions = [q1, q2]
    host.data.currentQuestion = q2
    host.data.answers = { q2: ['A', 'C'] }
    host.voiceCommit([0])
    is((host.data.answers.q2 || []).join(','), 'A', '多选改答案:落下的是「完整集合」,多余的 C 被取消')
  }

  console.log('V. Task 9 录音必须先过授权,失败不能静默')
  {
    // ⚠️ Task 9(真机反馈「你这没有语音识别啊」)的两条根因:
    //    ① startWindow 裸调 asr.startRecord,跳过 asr.js:136 明写的 ensureRecordAuth;
    //    ② 只传 onDone、没传 onError —— asr.js:129 是 `if (s && s.handlers.onError)`,
    //       真机录音失败被完全吞掉:5 秒窗到点 → 停录 → 没文件 → 界面什么都不发生。
    //    本段把假 asr 的 ensureRecordAuth 换成"**不自动放行**"的版本,先证明有没有被调用。
    global.wx = {
      getStorageSync: () => true,
      setStorageSync: () => {},
      setKeepScreenOn: () => {},
      showToast: (o) => toasts.push(o && o.title),
      showModal: () => {},
      getSetting: (o) => o.success && o.success({ authSetting: { 'scope.record': true } }),
      authorize: (o) => o.success && o.success(),
    }

    const asrPath = path.join(__dirname, '..', 'utils', 'asr.js')
    const ttsPath = path.join(__dirname, '..', 'utils', 'tts.js')
    const toasts = []
    let authCalls = 0, started = 0, auth = null, recHooks = null
    const fakeAsr = Object.assign({}, require('../utils/asr'), {
      ensureRecordAuth: (h) => { authCalls++; auth = h || {} },   // 不自动放行:先看有没有被调用
      startRecord: (h) => { started++; recHooks = h || {} },
      stopRecord: () => {},
      transcribe: () => {},
      cleanupFile: () => {},
    })
    require.cache[asrPath] = { id: asrPath, filename: asrPath, loaded: true, exports: fakeAsr }
    require.cache[ttsPath] = { id: ttsPath, filename: ttsPath, loaded: true,
      exports: { stopAll() {}, play(t, o) {} } }
    delete require.cache[require.resolve('../behaviors/voice-quiz')]
    const def = require('../behaviors/voice-quiz')

    const host = {
      // ⚠️ Task 17:本段钉「自动听」那条支路(读完题自动开 5 秒窗)的授权握手 ——
      //    voiceAuto 默认 false 时读完题**不开窗**(主路径=按住说话,见 X 段),所以这里显式打开。
      data: { voiceMode: true, voicePhase: 'reading', voicePick: [], showStem: true, voiceAuto: true },
      setData(o) { Object.assign(this.data, o) },
      voiceTexts: () => ({ question: 'x' }), voiceOptions: () => [{ key: 'A', text: '甲' }],
      voiceQtype: () => 'single_choice', voiceMode2: () => 'practice',
      voiceCommit() {}, voiceGoto() {}, voiceReveal() {}, voiceRetry() {},
    }
    for (const k of Object.keys(def.methods)) host[k] = def.methods[k].bind(host)

    host.dispatch({ type: 'readEnd' })            // 读完题 -> 该开录音
    if (authCalls === 1) ok('开录音前调用了 ensureRecordAuth(不再裸调 startRecord)')
    else bad('没有走授权流程: authCalls=' + authCalls)
    if (started === 0) ok('授权没下来之前不许真的开录')
    else bad('授权未完成就开录了')
    is(host.data.voicePhase, 'listening', 'readEnd 后停在 listening(录音窗阶段)')

    // ⚠️ 硬要求③:授权后不立刻开录,先留 RECORD_ARM_MS 缓冲(真机上刚播完音抢音频通道
    //    容易 operateRecorder:fail)。契约值就在 utils/voice-quiz-core.js,和 WINDOW_MS/FIX_MS 放一起 ——
    //    别再挂到 Behavior 导出对象上(顶层字段只许框架认得的那几个,见 definitions.test.js A 段)。
    is(RECORD_ARM_MS, 250, 'RECORD_ARM_MS = 250(给扬声器让出音频通道)')
    auth && auth.onGranted()
    if (started === 0) ok('授权通过后不当场开录:先等 RECORD_ARM_MS 缓冲')
    else bad('授权一通过就抢着开录了(没有缓冲)')
    const waitMs = (typeof RECORD_ARM_MS === 'number' ? RECORD_ARM_MS : 250) + 50
    await new Promise((r) => setTimeout(r, waitMs))
    if (started === 1) ok('缓冲结束(>' + RECORD_ARM_MS + 'ms)才真的开录')
    else bad('缓冲之后仍然没开录音: started=' + started)

    // ⚠️ 硬要求②:startRecord 必须带 onError —— asr.js:129 只在回调存在时才转发,
    //    漏了就"录音失败什么都不发生"。这里直接调它,断言提示 + dispatch(error) 收尾。
    if (recHooks && typeof recHooks.onError === 'function') {
      ok('startRecord 传了 onError(录音失败不再被吞掉)')
      toasts.length = 0
      recHooks.onError('录音失败，请重试')
      if (toasts.some((t) => /录音失败|麦克风/.test(String(t)))) ok('录音失败 -> 给用户提示: ' + toasts.join(' / '))
      else bad('录音失败没有提示: ' + JSON.stringify(toasts))
      is(host.data.voicePhase, 'idle', '录音失败 -> dispatch(error) 收尾,不死在「正在听…」')
    } else {
      bad('startRecord 没传 onError(真机录音失败会被静默吞掉)')
    }

    // 出路③:没有授权也没有退路 —— 必须提示 + 自动关掉语音模式,不能卡在「正在听…」
    clearTimeout(host._win)
    host._recording = false
    host.data.voicePhase = 'reading'
    authCalls = 0
    auth = null
    toasts.length = 0
    host.dispatch({ type: 'recognized', kind: 'command', command: 'repeat', indexes: [] })
    host.dispatch({ type: 'readEnd' })   // 重念完 -> 又该开录音:这次被拒
    if (authCalls === 1 && auth && typeof auth.onDenied === 'function') {
      auth.onDenied()
      if (toasts.some((t) => /麦克风|权限/.test(String(t)))) ok('麦克风被拒 -> 提示先用打字: ' + toasts.join(' / '))
      else bad('被拒后没有提示退路: ' + JSON.stringify(toasts))
      is(host.data.voicePhase, 'idle', '被拒后自动关掉语音模式(不卡在「正在听…」)')
    } else bad('被拒分支没接线: authCalls=' + authCalls)

    // 收尾:本段起的定时器不能干扰别的段
    clearTimeout(host._win)
    clearTimeout(host._arm)
    clearTimeout(host._idle)
    clearTimeout(host._fix)
  }

  console.log('W. Task 16 录音交不出文件:不许永久停在「正在识别…」')
  {
    // ⚠️ Task 16(用户原话「感觉也没在识别」可能有一部分就是它):5 秒窗到点走的是
    //    stopWindow → stopRecord(false) → upload(),**录音 onDone 这时还没到**;
    //    若 onDone 最终交回的 tempFilePath 仍是空(录音被系统打断、或与扬声器抢通道失败),
    //    旧代码只会把 _uploadPending 再置一次 —— 没有任何超时 → 界面**永远**写着「正在识别…」,
    //    既不重念也不报错。本段钉三条硬要求:
    //      ① 等文件超时(UPLOAD_WAIT_MS)→ 说「没有录到声音」+ 收尾,不停在 recognizing;
    //      ② 录音 onDone 拿到空路径 → **当场**走失败分支(不是再置一次 pending);
    //      ③ voiceTeardown 清 `_uploadTimer`(退出后定时器不许再来报错)。
    const asrPath = path.join(__dirname, '..', 'utils', 'asr.js')
    const ttsPath = path.join(__dirname, '..', 'utils', 'tts.js')
    const toasts = []
    global.wx = {
      getStorageSync: () => true,
      setStorageSync: () => {},
      setKeepScreenOn: () => {},
      showToast: (o) => toasts.push(o && o.title),
      showModal: () => {},
      getSetting: (o) => o.success && o.success({ authSetting: { 'scope.record': true } }),
      authorize: (o) => o.success && o.success(),
    }

    // ⚠️ 假 asr 必须由**真实模块**派生(Task 4c 的教训:假实现比真实现宽会把真 bug 盖住)。
    //    先清掉前几段塞进来的替身,拿真模块当底,再只覆盖碰硬件/网络的那几个方法。
    delete require.cache[asrPath]
    const realAsr = require('../utils/asr')
    let recHooks = null
    let transcribeCalls = 0
    const fakeAsr = Object.assign({}, realAsr, {
      ensureRecordAuth: (h) => { if (h && h.onGranted) h.onGranted() },   // 直接放行,专心测"文件交不出来"
      startRecord: (h) => { recHooks = h || {} },
      stopRecord: () => {},                        // 真机这里异步回调 onStop;本段手动触发
      transcribe: () => { transcribeCalls++ },
      cleanupFile: () => {},
    })
    const extraKeys = Object.keys(fakeAsr).filter((k) => !(k in realAsr))
    if (!extraKeys.length) ok('假 asr 相对真实模块没多出方法(派生式:真实现是下限)')
    else bad('假 asr 多出真 asr 没有的方法: ' + extraKeys.join(','))

    require.cache[asrPath] = { id: asrPath, filename: asrPath, loaded: true, exports: fakeAsr }
    require.cache[ttsPath] = { id: ttsPath, filename: ttsPath, loaded: true,
      exports: { stopAll() {}, play() {} } }
    delete require.cache[require.resolve('../behaviors/voice-quiz')]
    const def = require('../behaviors/voice-quiz')

    function makeHost(over) {
      const host = {
        // ⚠️ Task 17:本段钉的是「自动听窗口」的失败分支(录音交不出文件),所以 voiceAuto 置 true;
        //    按住说话那条主路径对空文件走同一个 failNoAudio(),不复测。
        data: Object.assign({ voiceMode: true, voicePhase: 'reading', voicePick: [], voiceRetryCount: 0,
          showStem: true, voiceAuto: true }, over || {}),
        setData(o) { Object.assign(this.data, o) },
        voiceTexts: () => ({ question: 'x' }), voiceOptions: () => [{ key: 'A', text: '甲' }],
        voiceQtype: () => 'single_choice', voiceMode2: () => 'practice',
        voiceCommit() {}, voiceGoto() {}, voiceReveal() {}, voiceRetry() {},
      }
      for (const k of Object.keys(def.methods)) host[k] = def.methods[k].bind(host)
      return host
    }
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const ARM = (typeof RECORD_ARM_MS === 'number' ? RECORD_ARM_MS : 250) + 50
    const WAIT = (typeof UPLOAD_WAIT_MS === 'number' ? UPLOAD_WAIT_MS : 1500) + 250
    const NO_AUDIO = '（没有录到声音）'
    const saidNoAudio = () => toasts.some((t) => /没有录到声音|没录到声音/.test(String(t)))
    // 「开录 → 等实缓冲 → 手动收 5 秒窗」的公共前戏(测试不等真的 5 秒)
    async function armAndEndWindow(host) {
      host.dispatch({ type: 'readEnd' })      // -> listening,授权放行后走 RECORD_ARM_MS 缓冲再开录
      await sleep(ARM)
      clearTimeout(host._win)                 // 窗口手动收,不等 5 秒
      host.dispatch({ type: 'windowEnd' })    // stopRecord + transcribe:此时还没有文件
    }

    is(UPLOAD_WAIT_MS, 1500, 'UPLOAD_WAIT_MS = 1500(和 WINDOW_MS/FIX_MS 一起放 core,不挂 Behavior 导出)')

    // ── ① 录音回调**始终不来**:5 秒窗收掉之后必须靠超时说人话,而不是永远转圈
    {
      const host = makeHost()
      transcribeCalls = 0
      toasts.length = 0
      await armAndEndWindow(host)
      is(host.data.voicePhase, 'recognizing', '窗口到点先进入 recognizing(等录音回调交文件)')
      await sleep(WAIT)
      if (host.data.voicePhase !== 'recognizing') ok('等文件超时 -> 不再停在「正在识别…」')
      else bad('等文件超时仍停在 recognizing(界面永远转圈)')
      is(host.data.voicePhase, 'idle', '超时后收尾回 idle(退回手动答题)')
      is(host.data.voiceHeard, NO_AUDIO, '超时要说出来:voiceHeard = 没有录到声音')
      if (saidNoAudio()) ok('超时给用户提示: ' + toasts.join(' / '))
      else bad('超时一声不吭: ' + JSON.stringify(toasts))
      is(transcribeCalls, 0, '根本没文件就不该发识别请求')
    }

    // ── ②a 录音 onDone **当场**交回空路径(5 秒窗还没到):立刻失败,不许干等
    {
      const host = makeHost()
      transcribeCalls = 0
      toasts.length = 0
      host.dispatch({ type: 'readEnd' })
      await sleep(ARM)
      is(typeof (recHooks && recHooks.onDone), 'function', 'startRecord 交了 onDone(否则永远等不到文件)')
      recHooks.onDone({ tempFilePath: '' })          // 录音结束,但没交出文件
      await sleep(60)
      is(host.data.voicePhase, 'idle', 'onDone 空路径 -> 当场失败收尾(不在 listening 干等)')
      is(host.data.voiceHeard, NO_AUDIO, '空路径当场说「没有录到声音」')
      if (saidNoAudio()) ok('空路径当场给提示: ' + toasts.join(' / '))
      else bad('空路径一声不吭: ' + JSON.stringify(toasts))
      is(transcribeCalls, 0, '空路径不该发识别请求')
      clearTimeout(host._win)
    }

    // ── ②b 窗口已收、正在等文件时 onDone 交回空路径:立刻失败,不等 1.5 秒兜底
    {
      const host = makeHost()
      transcribeCalls = 0
      toasts.length = 0
      await armAndEndWindow(host)
      is(host.data.voicePhase, 'recognizing', '窗口收掉后进入等文件态')
      recHooks.onDone({ tempFilePath: '' })          // 回调到了,但没文件
      await sleep(60)                                // 远小于 UPLOAD_WAIT_MS
      is(host.data.voicePhase, 'idle', 'onDone 空路径 -> 当场失败,不靠 1.5 秒兜底')
      is(host.data.voiceHeard, NO_AUDIO, '这条路上也要说「没有录到声音」')
      is(transcribeCalls, 0, '空路径不该发识别请求')
    }

    // ── ③ 收尾要清 `_uploadTimer`:退出之后 1.5 秒到了不许再来报错
    {
      const host = makeHost()
      toasts.length = 0
      await armAndEndWindow(host)
      is(typeof host._uploadTimer, 'object', 'upload() 在等文件时挂了兜底定时器')
      host.voiceTeardown()
      is(host._uploadTimer, null, 'voiceTeardown 清掉 _uploadTimer(不留悬空定时器)')
      is(host._uploadPending, false, 'voiceTeardown 同时撤销"还在等文件"')
      toasts.length = 0
      await sleep(WAIT)
      if (!toasts.length) ok('退出后超时到点也不会再来报错(界面已经不在语音模式)')
      else bad('退出后悬空定时器又报了错: ' + JSON.stringify(toasts))
    }

    // ── ④ 反向护栏:文件**按时**交出来时照常识别,超时绝不能误杀一次正常的慢识别
    //    (腾讯云一句话识别超过 1.5 秒是常态 —— 两条分支必须互不打架)
    {
      const host = makeHost()
      transcribeCalls = 0
      toasts.length = 0
      await armAndEndWindow(host)
      recHooks.onDone({ tempFilePath: 'a.mp3' })     // 停止回调晚于窗口到点,但**交出了文件**
      is(transcribeCalls, 1, '回调交出文件 -> 照常上传识别')
      is(host.data.voicePhase, 'recognizing', '上传期间仍在 recognizing')
      await sleep(WAIT)                              // 识别比 1.5 秒还慢
      if (!toasts.length && host.data.voicePhase === 'recognizing') ok('识别慢于 1.5 秒也不会被超时误杀')
      else bad('文件已经交上来了还被超时误判: ' + JSON.stringify({ toasts, phase: host.data.voicePhase }))
      is(transcribeCalls, 1, '超时兜底不会重复发识别请求')
      host.voiceTeardown()
    }
  }

  console.log('X. Task 17 主路径:按住说话(起录必须在同一次手势里);自动听默认关')
  {
    // ⚠️ Task 17(真机反馈「ai 助手的语音识别可用,自主练习和正式考试和我的复习里的语音识别
    //    用不了一点,你要不然做成按键录音识别」)的根因:
    //      AI 助手(behaviors/voice-input.js)是**按住说话**(touchstart 起录 / touchend 停录)→ 能用;
    //      语音答题是**读完题自动开 5 秒窗**(在 TTS 的 onEnd 回调里起录)→ 用不了。
    //      后端是同一条 ASR 链路,差别只在"起录是不是用户手势":微信的授权/录音在非手势上下文里
    //      会静默失败 —— 所以自动开录这条路修不好,主路径改成按住说话,自动听降级为默认关的开关。
    //    本段钉三条硬要求:
    //      ① voiceAuto=false 时 readEnd 之后**绝不许**自动开录音;
    //      ② 按住时在**同一次手势**里先 ensureRecordAuth 再 startRecord;
    //      ③ 松手才停录并识别;按一下(<300ms)当误触,不产生回答。
    const asrPath = path.join(__dirname, '..', 'utils', 'asr.js')
    const ttsPath = path.join(__dirname, '..', 'utils', 'tts.js')

    // ⚠️ 假 asr 必须由**真实模块**派生(Task 4c 的教训:假实现比真实现宽会把真 bug 盖住)。
    //    先清掉前面几段塞进来的替身,拿真模块当底,再只覆盖碰硬件/网络的那几个方法。
    delete require.cache[asrPath]
    const realAsrBase = require('../utils/asr')
    let authCalls = 0, started = 0, stopped = 0, lastStopDiscard = null, transcribeCalls = 0
    let auth = null, recHooks = null, transcribeHooks = null
    const fakeAsr = Object.assign({}, realAsrBase, {
      ensureRecordAuth: (h) => { authCalls++; auth = h || {} },   // 不自动放行:先证明"按住时真的要过授权"
      startRecord: (h) => { started++; recHooks = h || {} },
      stopRecord: (d) => { stopped++; lastStopDiscard = !!d },
      transcribe: (p, h) => { transcribeCalls++; transcribeHooks = h || {} },
      cleanupFile: () => {},
    })
    const extraKeys = Object.keys(fakeAsr).filter((k) => !(k in realAsrBase))
    if (!extraKeys.length) ok('假 asr 相对真实模块没多出方法(派生式:真实现是下限)')
    else bad('假 asr 多出真 asr 没有的方法: ' + extraKeys.join(','))

    require.cache[asrPath] = { id: asrPath, filename: asrPath, loaded: true, exports: fakeAsr }
    require.cache[ttsPath] = { id: ttsPath, filename: ttsPath, loaded: true,
      exports: { stopAll() {}, play() {} } }
    delete require.cache[require.resolve('../behaviors/voice-quiz')]
    const def = require('../behaviors/voice-quiz')

    // ⚠️ 默认值本身是契约的一部分:voiceAuto 必须默认 false(而不是"页面记得关")。
    is(def.data.voiceAuto, false, '⚠️ voiceAuto 默认 false(自动听只是可选开关,默认关)')
    is(def.data.voicePress, false, 'voicePress 默认 false(没人在按住)')

    const pressHosts = []                                // 本段建的所有宿主(收尾统一清定时器)

    function makePressHost(over) {
      const host = {
        data: Object.assign({ voiceMode: true, voicePhase: 'idle', voicePick: [], voiceRetryCount: 0,
          showStem: true, voiceAuto: false, voicePress: false, voiceHeard: '' }, over || {}),
        setData(o) { Object.assign(this.data, o) },
        // 题目用"题干+选项",语音解析(A/B/C/D)才跑得通:识别到 B 必须落到 commit([1])
        voiceTexts: () => ({ question: '题干。A。甲。B。乙。C。丙。D。丁' }),
        voiceOptions: () => [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' },
          { key: 'C', text: '丙' }, { key: 'D', text: '丁' }],
        voiceQtype: () => 'single_choice', voiceMode2: () => 'practice',
        voiceCommit(indexes) { host.committed = indexes.slice() },
        voiceGoto() {}, voiceReveal() {}, voiceRetry() {},
      }
      for (const k of Object.keys(def.methods)) host[k] = def.methods[k].bind(host)
      pressHosts.push(host)                              // 收尾时统一清定时器
      return host
    }

    // ── ① 自动听关闭时,读完题**绝不许**自己开录(真机上这条路走不通)
    {
      const host = makePressHost()
      authCalls = 0; started = 0; stopped = 0; transcribeCalls = 0; auth = null
      host.data.voicePhase = 'reading'
      host.dispatch({ type: 'readEnd' })                 // 读完题
      await new Promise((r) => setTimeout(r, 320))       // 比 RECORD_ARM_MS 还长:真开了录这里必现
      is(started, 0, '⚠️ 自动听关闭时,读完题不许自己开录(真机上这条路走不通)')
      is(authCalls, 0, '自动听关闭时连授权都不去要(非手势上下文里 wx.authorize 也会静默失败)')
      is(host.data.voicePhase, 'listening', '仍进入 listening:等用户按住说话')
      is(host.data.voiceHint, '按住说答案', '提示改成「按住说答案」')
    }

    // ── ② 按住 → 同一次手势里 先授权 再开录;松手(>300ms)才停录并识别
    {
      const host = makePressHost({ voicePhase: 'listening' })
      authCalls = 0; started = 0; stopped = 0; transcribeCalls = 0; auth = null
      host.onVoicePressStart()                           // touchstart
      is(authCalls, 1, '按住时先授权(ensureRecordAuth)')
      is(started, 0, '授权还没下来之前不许开录')
      is(host.data.voicePress, true, '进入按住态(按钮变「松开就识别…」)')
      auth && auth.onGranted()                           // 授权通过
      // ⚠️ Task 19 改了这里的契约:以前是"授权通过立刻开录"(注释写着"不走 RECORD_ARM_MS 缓冲"),
      //    但真机上 TTS 刚停、音频通道没释放就抢 → operateRecorder:fail(用户看到「录音失败」)。
      //    现在按住这条路**也要**留缓冲(见 Y 段)。
      // ⚠️ Task 23(真机 20:35:朗读刚被掐掉就开录 → 录到的是静音):这条缓冲从
      //    RECORD_ARM_MS(250ms)加长到 **PRESS_ARM_MS(600ms)** —— iOS 的音频通道还在从
      //    "播放"切到"录音",250ms 只够拿到一段空气。所以这里必须按 PRESS_ARM_MS 等。
      is(started, 0, '⚠️ 授权通过后也不当场开录(Task 19/23:先等 PRESS_ARM_MS 让出音频通道)')
      await new Promise((r) => setTimeout(r, PRESS_ARM_MS + 60))   // 等实缓冲
      is(started, 1, '缓冲结束才真的开录(同一次手势的调用链上,只是晚 ' + PRESS_ARM_MS + 'ms)')
      // 真机上是"按住一段再松手":这一步不能省 —— 少了它 held<PRESS_MIN_MS,
      // 会被当成误触;Task 23 之后还要录满 MIN_RECORD_MS,否则停录会被推到补足定时器上
      // (那条路由 AA 段单独钉)。
      await new Promise((r) => setTimeout(r, MIN_RECORD_MS + 60))
      host.onVoicePressEnd()                             // touchend
      is(stopped, 1, '松手就停录(录够 MIN_RECORD_MS 时当场停)')
      is(lastStopDiscard, false, '松手 = 保留录音去识别(不是丢弃)')
      is(host.data.voicePress, false, '退出按住态')
      is(host.data.voicePhase, 'recognizing', '松手后进入 recognizing(等录音回调交文件)')
      is(transcribeCalls, 0, '录音文件还没交上来,先别发识别请求')

      // 录音停止回调异步交文件(真机上就是这样) → 才真的上传识别
      recHooks && recHooks.onDone && recHooks.onDone({ tempFilePath: 'a.mp3' })
      is(transcribeCalls, 1, '录音文件交上来后才发识别请求')
      // 识别成功 -> 复用既有点选入口落答案
      transcribeHooks && transcribeHooks.onDone && transcribeHooks.onDone('B')
      is(host.data.voiceHeard, 'B', '识别原文进 voiceHeard(用户能看到"它听成了什么")')
      is((host.committed || []).join(','), '1', '识别到 B -> voiceCommit([1]) 落答案(与自动听同一条链路)')
    }

    // ── ③ 误触:按一下就松(<300ms)不产生回答
    {
      const host = makePressHost({ voicePhase: 'listening' })
      authCalls = 0; started = 0; stopped = 0; transcribeCalls = 0; auth = null
      host.onVoicePressStart()
      host.onVoicePressEnd()                             // 立刻松手(<300ms)
      // ⚠️ 这里**要**先去要权限:startRecord 只能在 ensureRecordAuth 的授权回调里调,
      //    等判定完时长再要权限就晚了(手势已经过去 —— 那正是"用不了"的老毛病)。
      //    误触的代价只是多问一次已经授权过的 getSetting,既不录音也不识别。
      is(started, 0, '⚠️ 太短的一按不算回答:不录音')
      is(transcribeCalls, 0, '⚠️ 太短的一按不算回答:不识别')
      is(host.data.voicePress, false, '误触后不留按住态')
      is(host.data.voicePhase, 'listening', '误触后仍停在 listening(题目不用重念)')
    }

    // ── ④ 开关:自动听必须记住选择(与 showStem 同一套存储惯例)
    {
      // wx 桩:记录落盘的值(默认值必须是 false —— onVoiceAutoToggle 第一次调用是"打开")
      const saved = {}
      global.wx.getStorageSync = () => false
      global.wx.setStorageSync = (k, v) => { saved[k] = v }
      const host = makePressHost({ voicePhase: 'reading' })
      host.onVoiceAutoToggle()                           // 当前 false → 打开
      is(host.data.voiceAuto, true, '开关切到"开"')
      is(host.data.voiceHint, '读完自动听 5 秒', '打开自动听后提示随之改口')
      is(saved['voiceQuizAuto'], true, '自动听开关落 storage(下次进来还记得)')
      host.onVoiceAutoToggle()                           // → 关闭
      is(host.data.voiceAuto, false, '再切一次回到"关"(主路径仍是按住说话)')
      is(host.data.voiceHint, '按住说答案', '关闭后提示回到「按住说答案」')
      is(saved['voiceQuizAuto'], false, '关闭也要落 storage')
    }

    // 收尾:本段起的定时器不能干扰别的段
    for (const h of pressHosts) {
      clearTimeout(h._win); clearTimeout(h._arm); clearTimeout(h._idle); clearTimeout(h._fix)
      clearTimeout(h._minRec)   // ⚠️ Task 23:补足最短录音的定时器也要清(否则会去 stopRecord)
    }
  }

  console.log('Y. Task 19 真机反馈「按住说完答案什么都不发生」:按下瞬间必须进 listening')
  {
    // ⚠️ 现场(2026-10-01 19:55,用户):「自主练习按住说答案,但是说完答案呢,也没帮我答题啊」。
    //    根因(Lead 定位):Task 17 的 onVoicePressEnd 派发的是 **windowEnd** —— 而 windowEnd
    //    **只在 listening 阶段被处理**。用户按住说话时状态机还在 reading(正在读题),
    //    松手时 windowEnd 落到 reading = 没人处理 → 相位仍停在 reading;识别结果随后回来,
    //    走的是 reading 的 `recognized` 分支 —— 按设计当**迟到结果丢弃**(Task 6 那条护栏)。
    //    界面表现:说完了,什么都没发生。**按下的那一瞬间就必须把相位推进到 listening。**
    function st19(over) {
      return Object.assign({}, INITIAL, { mode: 'practice', qtype: 'single_choice' }, over || {})
    }
    const r1 = reduce(st19({ phase: 'reading' }), { type: 'pressStart' })
    is(r1.state.phase, 'listening',
      '⚠️ reading 阶段按住 → 立刻进 listening(这是"说了没反应"的根因)')
    is(r1.actions.join(','), 'stopAll',
      '按住时先停朗读,且**不发 record**(不要自己开录:录音由页面在手势里起)')
    is(r1.actions.indexOf('record'), -1, '按下这一下不许自己开录(会和页面手势里的起录抢录音器)')

    // 松手(windowEnd)→ recognizing;再收到识别结果 → fixing(以前在 reading 里被丢弃)
    const r2 = reduce(st19({ phase: 'listening' }), { type: 'windowEnd' })
    is(r2.state.phase, 'recognizing', '松手(windowEnd)→ recognizing')
    const r3 = reduce(r2.state, { type: 'recognized', kind: 'option', indexes: [2], command: null })
    is(r3.state.phase, 'fixing', '⚠️ 按住说话识别到 C 之后要进纠错窗(以前在 reading 里被丢弃)')
    has(r3.actions, 'commit', '识别命中要 commit(把答案落到页面上)')
    is(r3.state.pick.join(','), '2', '识别到 C 记为 pick=[2]')

    // 正在识别时再按:不许叠加(否则一次说话会被拆成两轮识别)
    const busy = reduce(st19({ phase: 'recognizing' }), { type: 'pressStart' })
    is(busy.state.phase, 'recognizing', '正在识别时再按不叠加')
    is(busy.actions.length, 0, '正在识别时再按不产生任何动作')

    // ── 副作用层:开录前必须留音频通道缓冲(真机上 TTS 刚停就抢通道 → operateRecorder:fail)
    const asrPath = path.join(__dirname, '..', 'utils', 'asr.js')
    const ttsPath = path.join(__dirname, '..', 'utils', 'tts.js')
    const toasts19 = []
    global.wx = {
      getStorageSync: () => true,
      setStorageSync: () => {},
      setKeepScreenOn: () => {},
      showToast: (o) => toasts19.push(o && o.title),
      showModal: () => {},
      getSetting: (o) => o.success && o.success({ authSetting: { 'scope.record': true } }),
      authorize: (o) => o.success && o.success(),
    }

    delete require.cache[asrPath]
    const realAsrBase19 = require('../utils/asr')
    let authCalls19 = 0, started19 = 0, stopped19 = 0, transcribeCalls19 = 0
    let auth19 = null, recHooks19 = null, transcribeHooks19 = null
    const fakeAsr19 = Object.assign({}, realAsrBase19, {
      ensureRecordAuth: (h) => { authCalls19++; auth19 = h || {} },   // 不自动放行:先看有没有要权限
      startRecord: (h) => { started19++; recHooks19 = h || {} },
      stopRecord: (d) => { stopped19++; },
      transcribe: (p, h) => { transcribeCalls19++; transcribeHooks19 = h || {} },
      cleanupFile: () => {},
    })
    const extra19 = Object.keys(fakeAsr19).filter((k) => !(k in realAsrBase19))
    if (!extra19.length) ok('假 asr 相对真实模块没多出方法(派生式:真实现是下限)')
    else bad('假 asr 多出真 asr 没有的方法: ' + extra19.join(','))

    require.cache[asrPath] = { id: asrPath, filename: asrPath, loaded: true, exports: fakeAsr19 }
    require.cache[ttsPath] = { id: ttsPath, filename: ttsPath, loaded: true,
      exports: { stopAll() {}, play() {} } }
    delete require.cache[require.resolve('../behaviors/voice-quiz')]
    const def19 = require('../behaviors/voice-quiz')

    is(RECORD_ARM_MS, 250, 'RECORD_ARM_MS = 250(按住这条路也要给扬声器让出音频通道)')

    const hosts19 = []
    function makeHost19(over) {
      const host = {
        data: Object.assign({ voiceMode: true, voicePhase: 'reading', voicePick: [], voiceRetryCount: 0,
          showStem: true, voiceAuto: false, voicePress: false, voiceHeard: '' }, over || {}),
        setData(o) { Object.assign(this.data, o) },
        voiceTexts: () => ({ question: '题干。A。甲。B。乙。C。丙。D。丁' }),
        voiceOptions: () => [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' },
          { key: 'C', text: '丙' }, { key: 'D', text: '丁' }],
        voiceQtype: () => 'single_choice', voiceMode2: () => 'practice',
        voiceCommit(indexes) { host.committed = indexes.slice() },
        voiceGoto() {}, voiceReveal() {}, voiceRetry() {},
      }
      for (const k of Object.keys(def19.methods)) host[k] = def19.methods[k].bind(host)
      hosts19.push(host)
      return host
    }
    const sleep19 = (ms) => new Promise((r) => setTimeout(r, ms))
    // ⚠️ Task 23:按住这条路的开录缓冲是 PRESS_ARM_MS(600ms),不再是 RECORD_ARM_MS(250ms) ——
    //    真机上朗读刚被 tts.stopAll() 掐掉时,音频通道还在从"播放"切到"录音"。
    const ARM19 = PRESS_ARM_MS + 60

    // ── ① 按下瞬间进 listening + 只 stopAll(不自己开录):录音归页面手势那条路
    {
      const host = makeHost19({ voicePhase: 'reading' })
      authCalls19 = 0; started19 = 0; stopped19 = 0
      host.onVoicePressStart()
      is(host.data.voicePhase, 'listening', '⚠️ 按下瞬间相位就是 listening(不是等松手才改)')
      is(authCalls19, 1, '按住时先要权限(ensureRecordAuth)')
      is(started19, 0, '按下不当场开录:先等 RECORD_ARM_MS 缓冲')
      is(host.data.voicePress, true, '进入按住态')
      auth19 && auth19.onGranted()
      is(started19, 0, '⚠️ 授权通过也不当场开录(真机上 TTS 刚停抢通道 → operateRecorder:fail)')
      await sleep19(ARM19)
      is(started19, 1, '缓冲(>' + RECORD_ARM_MS + 'ms)结束才真的开录')
      is(host._recording, true, '开录后 _recording = true(收口才知道"在录")')
      clearTimeout(host._win); clearTimeout(host._idle); clearTimeout(host._fix)
    }

    // ── ② 缓冲期间用户已松手:不许再开录(否则会留下一段没人管的录音)
    {
      const host = makeHost19({ voicePhase: 'reading' })
      authCalls19 = 0; started19 = 0
      toasts19.length = 0
      host.onVoicePressStart()
      host.onVoicePressEnd()                      // 授权还没回来就松手
      auth19 && auth19.onGranted()                // 授权这时候才下来
      await sleep19(ARM19)
      is(started19, 0, '⚠️ 松手之后授权/缓冲才到 → 绝不开录(不产生半截录音)')
      is(transcribeCalls19, 0, '没真的开录就不许发识别请求')
      is(host.data.voicePhase, 'listening', '这次不算作答:仍停在 listening(题目不重念)')
      if (toasts19.some((t) => /按住/.test(String(t)))) ok('提示「按住说完再松手」: ' + toasts19.join(' / '))
      else bad('松手过早没给提示: ' + JSON.stringify(toasts19))
      clearTimeout(host._win); clearTimeout(host._idle); clearTimeout(host._fix)
    }

    // ── ③ 正常按住:开录 → 松手 → 识别到 B → 落答案(端到端,用户那条路)
    {
      const host = makeHost19({ voicePhase: 'reading' })
      authCalls19 = 0; started19 = 0; stopped19 = 0; transcribeCalls19 = 0
      toasts19.length = 0
      host.onVoicePressStart()
      auth19 && auth19.onGranted()
      await sleep19(ARM19)
      await sleep19(320)                          // 真机上"按住 ≥300ms"才不算误触
      // ⚠️ Task 23:录满 MIN_RECORD_MS 才停 —— 只录几百毫秒时停录会被推到补足定时器上(AA 段钉)
      await sleep19(MIN_RECORD_MS + 60)
      host.onVoicePressEnd()
      is(stopped19, 1, '松手就停录(且只停一次)')
      is(host.data.voicePhase, 'recognizing', '松手后进入 recognizing(等录音回调交文件)')
      recHooks19 && recHooks19.onDone && recHooks19.onDone({ tempFilePath: 'a.mp3' })
      is(transcribeCalls19, 1, '录音文件交上来后才发识别请求')
      transcribeHooks19 && transcribeHooks19.onDone && transcribeHooks19.onDone('B')
      is((host.committed || []).join(','), '1', '⚠️ 识别到 B → voiceCommit([1]) 真的答题了(不再是"说了没反应")')
      is(host.data.voicePhase, 'fixing', '命中 → 进 3 秒纠错窗')
      clearTimeout(host._win); clearTimeout(host._idle); clearTimeout(host._fix)
    }

    // ── ④ 收尾必须清 _arm:退出语音后缓冲到点不许再开录
    {
      const host = makeHost19({ voicePhase: 'listening' })
      authCalls19 = 0; started19 = 0
      host.onVoicePressStart()
      auth19 && auth19.onGranted()                // 缓冲已挂上
      host.voiceTeardown()                        // 期间用户退出语音模式
      await sleep19(ARM19)
      is(started19, 0, '⚠️ voiceTeardown 清掉 _arm:退出后不许再开录(悬空定时器)')
      is(host._recording, false, '退出后缓冲到点也没有把 _recording 点亮(真的没开录)')
      is(host._pressAt, 0, 'voiceTeardown 复位 _pressAt(残留会让下次松手按过期时长判定)')
      clearTimeout(host._win); clearTimeout(host._idle); clearTimeout(host._fix)
    }

    for (const h of hosts19) {
      clearTimeout(h._win); clearTimeout(h._arm); clearTimeout(h._idle); clearTimeout(h._fix)
      clearTimeout(h._uploadTimer)
      clearTimeout(h._minRec)   // ⚠️ Task 23:补足最短录音的定时器也要清
    }
  }

  console.log('Z. Task 21 录音偶发失败(operateRecorder:fail)要自动重试一次')
  {
    // ⚠️ 现场:真机「我的复习」按住说话弹「录音失败,请重试」。Task 19 已给按住这条路补了
    //    RECORD_ARM_MS=250 缓冲(tts.stopAll() 本身会 stop()+destroy()),但真机上"刚播完就抢
    //    音频通道"偶发失败是常态 —— **一次失败直接弹提示体验太差**。
    //    本段钉三条硬要求:
    //      ① 第一次失败后**确实重试**(同一个按住轮内 startCalls === 2);
    //      ② 第一次失败**不弹提示**(还在重试,用户不该看见红字);
    //      ③ **两次都失败**才提示 + dispatch(error) 收尾(不许卡在 listening)。
    //    假 asr 仍由**真实模块**派生(Task 4c 的教训:假实现比真实现宽会把真 bug 盖住)。
    const asrPath = path.join(__dirname, '..', 'utils', 'asr.js')
    const ttsPath = path.join(__dirname, '..', 'utils', 'tts.js')
    const toasts21 = []
    global.wx = {
      getStorageSync: () => true,
      setStorageSync: () => {},
      setKeepScreenOn: () => {},
      showToast: (o) => toasts21.push(o && o.title),
      showModal: () => {},
      getSetting: (o) => o.success && o.success({ authSetting: { 'scope.record': true } }),
      authorize: (o) => o.success && o.success(),
    }

    delete require.cache[asrPath]
    const realAsrBase21 = require('../utils/asr')
    let auth21 = null, startCalls21 = 0, lastRecHooks21 = null, resetCalls21 = 0
    const fakeAsr21 = Object.assign({}, realAsrBase21, {
      ensureRecordAuth: (h) => { auth21 = h || {} },      // 手动放行:时机由测试掌握
      startRecord: (h) => { startCalls21++; lastRecHooks21 = h || {} },
      stopRecord: () => {},
      transcribe: () => {},
      cleanupFile: () => {},
    })
    // ⚠️ Task 22:自愈调用要能被观察到。**只在真实现有这个方法时**才装计数器 ——
    //    否则假 asr 比真实现宽,又会把"asr 根本没有 resetRecorder"这种 bug 盖住(Task 4c 的教训)。
    if (typeof realAsrBase21.resetRecorder === 'function') {
      fakeAsr21.resetRecorder = () => { resetCalls21++; realAsrBase21.resetRecorder() }
    }
    const extra21 = Object.keys(fakeAsr21).filter((k) => !(k in realAsrBase21))
    if (!extra21.length) ok('假 asr 相对真实模块没多出方法(派生式:真实现是下限)')
    else bad('假 asr 多出真 asr 没有的方法: ' + extra21.join(','))

    require.cache[asrPath] = { id: asrPath, filename: asrPath, loaded: true, exports: fakeAsr21 }
    // 记录 stopAll 次数:重试前必须**再停一次** TTS(这一轮里 TTS 可能又被动过)
    let ttsStops21 = 0
    require.cache[ttsPath] = { id: ttsPath, filename: ttsPath, loaded: true,
      exports: { stopAll: () => { ttsStops21++ }, play: () => {} } }
    delete require.cache[require.resolve('../behaviors/voice-quiz')]
    const def21 = require('../behaviors/voice-quiz')

    const hosts21 = []
    function makeHost21(over) {
      const host = {
        data: Object.assign({ voiceMode: true, voicePhase: 'reading', voicePick: [], voiceRetryCount: 0,
          showStem: true, voiceAuto: false, voicePress: false, voiceHeard: '' }, over || {}),
        setData(o) { Object.assign(this.data, o) },
        voiceTexts: () => ({ question: '题干' }),
        voiceOptions: () => [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
        voiceQtype: () => 'single_choice', voiceMode2: () => 'practice',
        voiceCommit() {}, voiceGoto() {}, voiceReveal() {}, voiceRetry() {},
      }
      for (const k of Object.keys(def21.methods)) host[k] = def21.methods[k].bind(host)
      hosts21.push(host)
      return host
    }
    const sleep21 = (ms) => new Promise((r) => setTimeout(r, ms))
    // ⚠️ Task 23:按住这条路的开录缓冲已加长到 PRESS_ARM_MS(600ms,给音频通道切换留时间)
    //    typeof 兜底只为 RED 可读:常量还没导出时退回旧缓冲,让本段跑到断言而不是崩在空回调上。
    const ARM21 = (typeof PRESS_ARM_MS === 'number' ? PRESS_ARM_MS : RECORD_ARM_MS) + 60

    // ── ① 第一次失败 → 自动重试(且不弹提示):同一轮按住内只重试一次
    {
      const host = makeHost21()
      startCalls21 = 0; toasts21.length = 0; ttsStops21 = 0; resetCalls21 = 0
      host.onVoicePressStart()
      auth21 && auth21.onGranted()
      await sleep21(ARM21)
      is(startCalls21, 1, '缓冲到点先开录第一次')
      // ⚠️ Task 22:开录前必须先自愈一次 —— wx.getRecorderManager() 是单例,
      //    上一次失败/被系统打断留下的"仍在录"状态会让这次 start() 直接 fail。
      is(resetCalls21 >= 1, true, '⚠️ 开录前先 asr.resetRecorder()(清掉卡住的单例状态)')
      const firstHooks21 = lastRecHooks21
      if (lastRecHooks21 && typeof lastRecHooks21.onError === 'function') {
        lastRecHooks21.onError('录音失败，请重试')          // 真机 operateRecorder:fail
        is(startCalls21, 1, '第一次失败不当场抢着再开录(要再等一轮缓冲)')
        is(toasts21.length, 0, '第一次失败不该直接弹提示(还在重试)')
        // ⚠️ Task 22:重试**之前**也要先自愈 —— 只重试不自愈等于再撞一次同一堵墙
        is(resetCalls21 >= 2, true, '⚠️ 失败后重试前也先 asr.resetRecorder()(先解开卡住的单例再重试)')
        await sleep21(ARM21)                               // 等第二次的缓冲
        is(startCalls21, 2, '⚠️ 第一次失败后自动重试了一次(startCalls=2)')
        is(toasts21.length, 0, '重试期间仍然不许弹提示')
        is(ttsStops21 >= 2, true, '每次开录前都再 tts.stopAll()(保险:这一轮 TTS 可能又被动过)')
        // 重试那次成功:松手照常走识别(重试不能把这条主路径弄丢)
        is(lastRecHooks21 === firstHooks21, false, '重试那次是**新的一次** startRecord(有自己的一套回调)')
        // 生产里真录音器起来后会回调 onStart(asr.js:114)—— 这里照做,否则测的就不是真时序
        lastRecHooks21.onStart && lastRecHooks21.onStart()
        is(host._recording, true, '重试那次真的进入录音态')
        await sleep21(320)                                 // 真机上"按住 ≥300ms"才不算误触
        // ⚠️ 顺序按生产来:松手先发生(windowEnd → recognizing + _uploadPending),
        //    录音回调是**异步**随后才到(asr.js 的 onDone)。
        host.onVoicePressEnd()
        is(host.data.voicePhase, 'recognizing', '重试成功后松手照常进 recognizing(主路径没被重试弄坏)')
        if (lastRecHooks21.onDone) lastRecHooks21.onDone({ tempFilePath: 'z1.mp3' })
        is(host.data.voicePhase, 'recognizing', '回调晚到也照常走识别(重试没弄坏"等文件"这条路)')
      } else {
        bad('startRecord 没传 onError(真机录音失败会被静默吞掉)')
      }
      clearTimeout(host._win); clearTimeout(host._idle); clearTimeout(host._fix); clearTimeout(host._uploadTimer)
      clearTimeout(host._minRec)   // ⚠️ Task 23:补足最短录音的定时器也要清
    }

    // ── ② 两次都失败 → 才提示 + 收尾(不许卡在 listening)
    {
      const host = makeHost21()
      startCalls21 = 0; toasts21.length = 0
      host.onVoicePressStart()
      auth21 && auth21.onGranted()
      await sleep21(ARM21)
      lastRecHooks21.onError('录音失败，请重试')            // 第一次失败(静默重试)
      await sleep21(ARM21)
      is(startCalls21, 2, '第二次开录确实发生了(重试那次)')
      is(toasts21.length, 0, '第一次失败时不许弹提示')
      lastRecHooks21.onError('录音失败，请重试')            // 第二次仍失败
      is(toasts21.length, 1, '⚠️ 重试仍失败才提示')
      if (toasts21.some((t) => /录音失败|麦克风|重试/.test(String(t)))) ok('提示是"人话": ' + toasts21.join(' / '))
      else bad('两次都失败后的提示不清楚: ' + JSON.stringify(toasts21))
      is(host.data.voicePhase, 'idle', '重试仍失败要收尾,不卡在 listening')
      is(host._recording, false, '两次都失败后 _recording 归零(不留"在录"标志)')
      clearTimeout(host._win); clearTimeout(host._idle); clearTimeout(host._fix); clearTimeout(host._uploadTimer)
    }

    for (const h of hosts21) {
      clearTimeout(h._win); clearTimeout(h._arm); clearTimeout(h._idle); clearTimeout(h._fix)
      clearTimeout(h._uploadTimer); clearTimeout(h._minRec)
    }
  }

  console.log('AA. Task 23 朗读刚被掐掉就开录:等音频通道切换(600ms)+最短录音 800ms+摊开录音信息')
  {
    // ⚠️ 现场(2026-10-01 20:28 / 20:35,用户两张图):
    //    20:28 AI 助手识别出了话 —— 同一台手机、同一个 `wx.getRecorderManager()` 单例、
    //    同一条后端,**麦克风与识别都正常**;那之前没有播放过音频。
    //    20:35 语音答题**在题目朗读过程中**按住说话 → 语音行显示「听到：（没听到声音）」→
    //    录到的文件是静音的(识别回来是空文本)。
    //    唯一差别:`pressStart` 会 `tts.stopAll()`(销毁 innerAudioContext),250ms 后开录时
    //    iOS 的音频通道**还在从"播放"切到"录音"**,于是只录到空气。
    //    本段钉三条硬要求:
    //      ① 按住后要等 **PRESS_ARM_MS = 600ms** 才开录(不是 250ms);
    //      ② 实际录音时长 < **MIN_RECORD_MS = 800ms** 时**不许立刻停**,要补到 800ms 再
    //         `stopRecord(false)` —— "按住的时长 ≠ 录音的时长",基准是**开录那一刻**;
    //      ③ ⚠️ Task 24 **推翻了这一条**:录音回调的 `duration` / `fileSize` 原来是落成
    //         data `voiceRecInfo`(形如「录音 0.8 秒 · 12KB」),但 mp3 是**固定码率** ——
    //         2 秒不论有没有声音都是 12~13KB,这个数字证明不了任何事(真机 20:45 那张图
    //         就是「录音 2.0 秒 · 13KB」+ 腾讯云返回空文本),**已删**。
    //         判据改成"识别为空时留下这段音频给用户「重听录音」" → 见 AB 段。
    //    假 asr 仍由**真实模块**派生(Task 4c 的教训:假实现比真实现宽会把真 bug 盖住)。
    const asrPath = path.join(__dirname, '..', 'utils', 'asr.js')
    const ttsPath = path.join(__dirname, '..', 'utils', 'tts.js')
    const toasts23 = []
    global.wx = {
      getStorageSync: () => true,
      setStorageSync: () => {},
      setKeepScreenOn: () => {},
      showToast: (o) => toasts23.push(o && o.title),
      showModal: () => {},
      getSetting: (o) => o.success && o.success({ authSetting: { 'scope.record': true } }),
      authorize: (o) => o.success && o.success(),
    }

    delete require.cache[asrPath]
    const realAsrBase23 = require('../utils/asr')
    let auth23 = null, recHooks23 = null, transHooks23 = null, transCalls23 = 0
    const startAt23 = [], stopCalls23 = []
    const fakeAsr23 = Object.assign({}, realAsrBase23, {
      ensureRecordAuth: (h) => { auth23 = h || {} },        // 手动放行:时机由测试掌握
      startRecord: (h) => { startAt23.push(Date.now()); recHooks23 = h || {} },
      stopRecord: (d) => { stopCalls23.push({ discard: !!d, at: Date.now() }) },
      transcribe: (p, h) => { transCalls23++; transHooks23 = h || {} },
      cleanupFile: () => {},
    })
    const extra23 = Object.keys(fakeAsr23).filter((k) => !(k in realAsrBase23))
    if (!extra23.length) ok('假 asr 相对真实模块没多出方法(派生式:真实现是下限)')
    else bad('假 asr 多出真 asr 没有的方法: ' + extra23.join(','))

    require.cache[asrPath] = { id: asrPath, filename: asrPath, loaded: true, exports: fakeAsr23 }
    require.cache[ttsPath] = { id: ttsPath, filename: ttsPath, loaded: true,
      exports: { stopAll() {}, play() {} } }
    delete require.cache[require.resolve('../behaviors/voice-quiz')]
    const def23 = require('../behaviors/voice-quiz')

    const hosts23 = []
    function makeHost23(over) {
      const host = {
        data: Object.assign({ voiceMode: true, voicePhase: 'listening', voicePick: [], voiceRetryCount: 0,
          showStem: true, voiceAuto: false, voicePress: false, voiceHeard: '' }, over || {}),
        setData(o) { Object.assign(this.data, o) },
        voiceTexts: () => ({ question: '题干。A。甲。B。乙。C。丙。D。丁' }),
        voiceOptions: () => [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' },
          { key: 'C', text: '丙' }, { key: 'D', text: '丁' }],
        voiceQtype: () => 'single_choice', voiceMode2: () => 'practice',
        voiceCommit(indexes) { host.committed = indexes.slice() },
        voiceGoto() {}, voiceReveal() {}, voiceRetry() {},
      }
      for (const k of Object.keys(def23.methods)) host[k] = def23.methods[k].bind(host)
      hosts23.push(host)
      return host
    }
    const sleep23 = (ms) => new Promise((r) => setTimeout(r, ms))
    // RED 友好:常量还没导出时也能跑到断言的"人话",而不是 sleep(NaN)
    const ARM23 = (typeof PRESS_ARM_MS === 'number' ? PRESS_ARM_MS : 600) + 80
    const MIN23 = (typeof MIN_RECORD_MS === 'number' ? MIN_RECORD_MS : 800)

    is(PRESS_ARM_MS, 600, 'PRESS_ARM_MS = 600(朗读刚被掐掉时,音频通道还在从播放切到录音)')
    is(MIN_RECORD_MS, 800, 'MIN_RECORD_MS = 800(太短的录音就是空气)')

    // ── ① 按住后要等 600ms 才开录:老的 250ms 缓冲只能录到静音
    {
      const host = makeHost23()
      startAt23.length = 0; stopCalls23.length = 0
      host.onVoicePressStart()
      auth23 && auth23.onGranted()
      await sleep23(RECORD_ARM_MS + 60)          // 老缓冲(250ms)早就该到点了
      is(host.data.voiceHoldText, '准备中，请继续按住', '录音器没准备好时不让用户提前说话')
      is(startAt23.length, 0, '⚠️ 按住后 ' + (RECORD_ARM_MS + 60) + 'ms 还不许开录(通道还在切换)')
      await sleep23(Math.max(ARM23 - (RECORD_ARM_MS + 60), 0))
      is(startAt23.length, 1, '按住 ' + PRESS_ARM_MS + 'ms 后才真的开录')
      if (recHooks23.onStart) recHooks23.onStart()
      is(host.data.voiceHoldText, '请说答案，松开识别', '录音器确认启动后再请用户开口')
      clearTimeout(host._win); clearTimeout(host._idle); clearTimeout(host._fix)
      clearTimeout(host._minRec)
    }

    // 模拟定时器提前 1ms 回调，不能提前停止或重复停止。
    {
      const host = makeHost23()
      const now = Date.now, timer = global.setTimeout
      let at = 10000, pending
      try {
        Date.now = () => at
        global.setTimeout = (fn, delay) => (pending = { fn, delay })
        host._recording = true
        host._recordStartedAt = at - 320
        host._pressAt = at - 920
        host.dispatch = () => {}
        stopCalls23.length = 0
        host.onVoicePressEnd()
        at += MIN23 - 321
        pending.fn()
        is(stopCalls23.length, 0, '录音 799ms 时继续等待')
        at++
        pending.fn()
        is(stopCalls23.length, 1, '录满 800ms 恰好停止一次')
      } finally {
        Date.now = now
        global.setTimeout = timer
      }
    }
    // ── ②③ 只录到几百毫秒:不许立刻停,补到 800ms;录音信息**不再**摊开(见上方 ③)
    {
      const host = makeHost23()
      startAt23.length = 0; stopCalls23.length = 0; transCalls23 = 0
      toasts23.length = 0
      host.onVoicePressStart()
      auth23 && auth23.onGranted()
      await sleep23(ARM23)
      is(startAt23.length, 1, '前置:这一轮确实开录了')
      await sleep23(320)                          // 真录音只有 ~320ms
      host.onVoicePressEnd()                      // 松手
      is(stopCalls23.length, 0, '⚠️ 只录到 ~320ms 时松手不许当场 stopRecord(那文件里是空气)')
      is(host.data.voicePhase, 'recognizing', '松手照常进 recognizing(补时长不改变流程)')
      await sleep23(MIN23 - 320 + 200)
      is(stopCalls23.length, 1, '补到 ' + MIN23 + 'ms 才 stopRecord(只停一次)')
      if (stopCalls23.length === 1) {
        is(stopCalls23[0].discard, false, '补足那次是 stopRecord(false):保留录音去识别(不是丢弃)')
        const realHeld = stopCalls23[0].at - startAt23[0]
        is(realHeld >= MIN23, true, '⚠️ 实际录音时长 ' + realHeld + 'ms ≥ ' + MIN23 +
          'ms(按住的时长 ≠ 录音的时长,用开录时刻算)')
      }

      // ③ 录音回调交文件 → 照常上传识别
      //    ⚠️ Task 24:不再摊开「录音 X 秒 · XKB」—— mp3 是固定码率,2 秒不论有声没声都是
      //    12~13KB,证明不了任何事(判据改成 AB 段那颗「重听录音」)。
      recHooks23 && recHooks23.onDone && recHooks23.onDone({ tempFilePath: 'a23.mp3', duration: 820, fileSize: 12040 })
      is(transCalls23, 1, '补足之后照常上传识别(补时长没弄坏主路径)')
      is(host.data.voiceRecInfo, undefined,
        '⚠️ Task 24:「录音 X 秒 · XKB」已删(mp3 是 CBR,文件大小证明不了有没有声音)')

      // ⚠️ 用户要求①：「空识别时用户能看出"录到的是空气"」—— 现在靠**留下这段音频供重听**
      //    (听到自己的声音 = 麦克风没问题;一片静音 = 麦克风确实没收到)
      transHooks23 && transHooks23.onDone && transHooks23.onDone('')
      is(host.data.voiceHeard, '（未识别出文字）', '空文本时不能推断用户没说话')
      is(host.data.voiceReplayPath, 'a23.mp3', '⚠️ 空识别时留下这段录音(「重听录音」要放的就是它)')

      // ⚠️ 隐私:识别**成功**时音频立刻删掉、重听入口清空(音频已交给识别服务,用户只要文本)
      transHooks23 && transHooks23.onDone && transHooks23.onDone('B')
      is(host.data.voiceHeard, 'B', '成功时 voiceHeard = 识别文本')
      is(host.data.voiceReplayPath, '', '⚠️ 成功时不留重听入口(音频已经删了,留着会播失败)')
      clearTimeout(host._win); clearTimeout(host._idle); clearTimeout(host._fix)
      clearTimeout(host._minRec); clearTimeout(host._uploadTimer)
    }

    // ── ④ 收尾要清 `_minRec`:退出语音后补足定时器到点不许再去 stopRecord
    {
      const host = makeHost23()
      startAt23.length = 0; stopCalls23.length = 0
      host.onVoicePressStart()
      auth23 && auth23.onGranted()
      await sleep23(ARM23)
      await sleep23(320)
      host.onVoicePressEnd()                      // 补足定时器已挂上
      const pendingOk = typeof host._minRec === 'object' || typeof host._minRec === 'number'
      is(pendingOk, true, '补足最短录音的定时器挂在 _minRec 上')
      host.voiceTeardown()
      is(host._minRec, null, '⚠️ voiceTeardown 清掉 _minRec(退出后不许再去 stopRecord)')
      is(host.data.voiceReplayPath, '', '收尾清掉 voiceReplayPath(下一轮不显示上一轮的录音)')
      const stoppedBefore = stopCalls23.length
      await sleep23(MIN23 + 300)
      is(stopCalls23.length, stoppedBefore, '⚠️ 退出后补足定时器到点也没再 stopRecord(没有悬空定时器)')
      clearTimeout(host._win); clearTimeout(host._idle); clearTimeout(host._fix); clearTimeout(host._uploadTimer)
    }

    for (const h of hosts23) {
      clearTimeout(h._win); clearTimeout(h._arm); clearTimeout(h._idle); clearTimeout(h._fix)
      clearTimeout(h._minRec); clearTimeout(h._uploadTimer)
    }
  }

  console.log('AB. Task 24 空识别给「重听录音」,不再给误导的「录音 X 秒 · XKB」')
  {
    // ⚠️ 现场(2026-10-01 20:45-20:46,用户 5 张图):
    //    AI 助手:说 cccc → 「谁谁谁谁。」、说 aaaa → 「AAAAA.」→ **同机同后端识别正常**;
    //    自主练习:按住说话 → 语音行「听到：（没听到声音）· 录音 2.0 秒 · 13KB」→ 腾讯云返回空文本。
    //    **Lead 纠错(自己加的东西反噬)**:那句「录音 X 秒 · XKB」证明不了麦克风有没有收到声音 ——
    //    mp3 是**固定码率**,2 秒不论有声没声都是 12~13KB。必须删掉,换成真正的判据:
    //    **把录到的音频放给用户听一遍**(听到自己的声音 = 麦克风没问题,问题在上传/识别;
    //    一片静音 = 麦克风确实没收到)。
    //    本段钉三条**互相牵制**的隐私规则(不能各写各的):
    //      ① 识别**成功** → 立刻 cleanupFile 并清空 voiceReplayPath(音频已交给识别服务);
    //      ② 识别**为空/失败** → **保留**文件(删了「重听」就会播失败);
    //      ③ 真正**收尾**(voiceTeardown 默认那条:关语音模式 / 离开页面)→ 清空并删文件;
    //         但状态机自己 'exit'(识别失败那条路走的是 voiceTeardown(false))**不许删** ——
    //         「识别失败 → 重听」正是最需要确认麦克风的场合。
    const asrPath = path.join(__dirname, '..', 'utils', 'asr.js')
    const ttsPath = path.join(__dirname, '..', 'utils', 'tts.js')
    const toasts24 = []
    const audios24 = []            // 每一次 createInnerAudioContext 都记下来
    global.wx = {
      getStorageSync: () => true,
      setStorageSync: () => {},
      setKeepScreenOn: () => {},
      showToast: (o) => toasts24.push(o && o.title),
      showModal: () => {},
      getSetting: (o) => o.success && o.success({ authSetting: { 'scope.record': true } }),
      authorize: (o) => o.success && o.success(),
      // 真机上是 wx.createInnerAudioContext();测试里只记下 src/play/onEnded/destroy 的调用
      createInnerAudioContext: () => {
        const a = {
          src: '', played: 0, destroyed: 0, onEndedCb: null, onErrorCb: null,
          play() { this.played++ },
          onEnded(cb) { this.onEndedCb = cb },
          onError(cb) { this.onErrorCb = cb },
          destroy() { this.destroyed++ },
        }
        audios24.push(a)
        return a
      },
    }

    // ⚠️ 假 asr 仍由**真实模块**派生(Task 4c 的教训:假实现比真实现宽会把真 bug 盖住)
    delete require.cache[asrPath]
    const realAsrBase24 = require('../utils/asr')
    let recHooks24 = null, transHooks24 = null, transCalls24 = 0
    const cleaned24 = []
    const fakeAsr24 = Object.assign({}, realAsrBase24, {
      ensureRecordAuth: (h) => { if (h && h.onGranted) h.onGranted() },
      startRecord: (h) => { recHooks24 = h || {} },
      stopRecord: () => {},
      transcribe: (p, h) => { transCalls24++; transHooks24 = h || {} },
      cleanupFile: (p) => cleaned24.push(p),
    })
    const extra24 = Object.keys(fakeAsr24).filter((k) => !(k in realAsrBase24))
    if (!extra24.length) ok('假 asr 相对真实模块没多出方法(派生式:真实现是下限)')
    else bad('假 asr 多出真 asr 没有的方法: ' + extra24.join(','))

    require.cache[asrPath] = { id: asrPath, filename: asrPath, loaded: true, exports: fakeAsr24 }
    // 记录 stopAll 次数:放录音前必须先掐掉朗读(音频通道只有一个,§Global Constraints 的严格交替)
    let ttsStops24 = 0
    require.cache[ttsPath] = { id: ttsPath, filename: ttsPath, loaded: true,
      exports: { stopAll: () => { ttsStops24++ }, play() {} } }
    delete require.cache[require.resolve('../behaviors/voice-quiz')]
    const def24 = require('../behaviors/voice-quiz')

    // ── 契约:误导的字段与它的写入点必须**一处不剩**,新的入口必须存在
    is(def24.data.voiceRecInfo, undefined,
      '⚠️ data.voiceRecInfo 已删(mp3 是 CBR:2 秒有声没声都是 12~13KB,证明不了任何事)')
    is(typeof def24.methods.setRecInfo, 'undefined', '⚠️ setRecInfo() 已删(不许再有第二处写这个数字)')
    is(def24.data.voiceReplayPath, '', 'data 新增 voiceReplayPath(空 = 没有可重听的音频)')
    is(typeof def24.methods.onReplayRecording, 'function', '新增 onReplayRecording()(把这段录音放一遍)')

    const hosts24 = []
    function makeHost24(over) {
      const host = {
        data: Object.assign({ voiceMode: true, voicePhase: 'recognizing', voicePick: [], voiceRetryCount: 0,
          showStem: true, voiceAuto: false, voicePress: false, voiceHeard: '' }, over || {}),
        setData(o) { Object.assign(this.data, o) },
        voiceTexts: () => ({ question: '题干。A。甲。B。乙' }),
        voiceOptions: () => [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
        voiceQtype: () => 'single_choice', voiceMode2: () => 'practice',
        voiceCommit() {}, voiceGoto() {}, voiceReveal() {}, voiceRetry() {},
      }
      for (const k of Object.keys(def24.methods)) host[k] = def24.methods[k].bind(host)
      hosts24.push(host)
      return host
    }

    // ── ① 识别为空:不许 cleanupFile;voiceReplayPath 留下**这一轮**的文件(「重听录音」要放它)
    {
      const host = makeHost24()
      cleaned24.length = 0; transCalls24 = 0
      host._lastFile = 'a24.mp3'
      host.upload()
      is(transCalls24, 1, '前置:这一轮真的发起了识别')
      transHooks24.onDone('')
      is(host.data.voiceReplayPath, 'a24.mp3', '⚠️ 空识别 → 留下文件路径,行尾才有「重听录音」')
      is(cleaned24.length, 0, '⚠️ 空识别**不许** cleanupFile(删了重听就会播失败)')
      is(host.data.voiceHeard, '（未识别出文字）', '空文本时不能推断用户没说话')

      // ── ② 这一轮识别成功:立刻删音频 + 清空重听入口(隐私:音频已交给识别服务)
      transHooks24.onDone('B')
      is(cleaned24.length, 1, '⚠️ 识别成功照旧立刻 cleanupFile(音频不再留在本地)')
      is(cleaned24[0], 'a24.mp3', '删的就是这一轮的文件')
      is(host.data.voiceReplayPath, '', '⚠️ 成功时不留重听入口(音频已删,留着会播失败)')
      is(host.data.voiceHeard, 'B', '成功时 voiceHeard = 识别文本')
    }

    // ── ③ 识别失败:也要留着文件供重听 —— 而它随后会 dispatch 'error' → 状态机自己 exit
    //      (voiceTeardown(false)),**那条路不许把文件删掉**,否则「失败 → 重听」当场失效
    {
      const host = makeHost24()
      cleaned24.length = 0; transCalls24 = 0; toasts24.length = 0
      host._lastFile = 'b24.mp3'
      host.upload()
      transHooks24.onFail()
      is(host.data.voiceReplayPath, 'b24.mp3', '⚠️ 识别失败 → 仍然留下文件供重听(这时最该确认麦克风)')
      is(cleaned24.length, 0, '⚠️ 失败后那条 exit 走的 voiceTeardown(false) 不许删这段录音')
      is(host.data.voiceHeard, '（识别失败）', '失败提示照旧')
      is(host.data.voicePhase, 'idle', '前置:失败确实把状态机收尾回 idle(所以这条路上真的调过 voiceTeardown)')

      // 用户真的离开语音模式 / 离开页面:这时候才删,入口也清掉(页面不留音频)
      host.voiceTeardown()
      is(host.data.voiceReplayPath, '', '收尾清空重听入口(下一轮不显示上一轮的录音)')
      is(cleaned24.length, 1, '收尾只删这一份(成功那份早就删过了)')
      is(cleaned24[0], 'b24.mp3', '⚠️ 收尾把这份录音真的删掉(离开页面不留音频)')
    }

    // ── ④ 「重听录音」:播一次,播完立刻 destroy(不占着音频通道);路径为空时安全返回
    {
      audios24.length = 0
      const host = makeHost24()
      host.setData({ voiceReplayPath: '' })
      ttsStops24 = 0
      let threwEmpty = null
      try { host.onReplayRecording() } catch (e) { threwEmpty = e }
      if (!threwEmpty) ok('⚠️ 没有可重听的音频时安全返回(不抛错、不弹错)')
      else bad('路径为空时 onReplayRecording 抛错: ' + (threwEmpty && threwEmpty.message))
      is(audios24.length, 0, '路径为空时连音频上下文都不建')
      is(ttsStops24, 0, '路径为空时是纯 no-op(连朗读都不动)')

      host.setData({ voiceReplayPath: 'c24.mp3' })
      ttsStops24 = 0
      let threwPlay = null
      try { host.onReplayRecording() } catch (e) { threwPlay = e }
      if (!threwPlay) ok('有录音时 onReplayRecording 不抛错')
      else bad('有录音时 onReplayRecording 抛错: ' + (threwPlay && threwPlay.message))
      is(ttsStops24 >= 1, true, '⚠️ 放录音前先 tts.stopAll()(识别为空后正好在重念题目,音频通道只有一个)')
      is(audios24.length, 1, '有录音 → 建一个 innerAudioContext')
      const a = audios24[0] || { src: '', played: 0, destroyed: 0 }
      is(a.src, 'c24.mp3', '⚠️ 播的就是这一轮录到的**原始音频**(听到自己的声音 = 麦克风没问题)')
      is(a.played, 1, '真的 play() 了一次')
      is(a.destroyed, 0, '还在播时不许 destroy(否则用户听一半被掐)')
      if (typeof a.onEndedCb === 'function') a.onEndedCb()
      is(a.destroyed, 1, '播完立刻 destroy(不占音频通道:否则下一次按住录音抢不到)')
      clearTimeout(host._win); clearTimeout(host._idle); clearTimeout(host._fix); clearTimeout(host._uploadTimer)
    }

    // ── ⑤ WXML/WXSS 契约:胶囊必须在(且必须 catchtap)、误导的文字一处不剩、标签改口
    {
      const fs24 = require('fs')
      const examDir = path.join(__dirname, '..', 'subpkg-exam', 'test-taking')
      const reviewDir = path.join(__dirname, '..', 'subpkg-learning', 'review')
      const examWxml = fs24.readFileSync(path.join(examDir, 'index.wxml'), 'utf8')
      const examWxss = fs24.readFileSync(path.join(examDir, 'index.wxss'), 'utf8')
      const reviewWxml = fs24.readFileSync(path.join(reviewDir, 'index.wxml'), 'utf8')

      is(examWxml.indexOf('catchtap="onReplayRecording"') >= 0, true,
        '⚠️ 答题页:「重听录音」胶囊必须 catchtap(防冒泡)')
      is(examWxml.indexOf('wx:if="{{voiceReplayPath}}"') >= 0, true,
        '答题页:「重听录音」只在 voiceReplayPath 非空时露出')
      is(examWxml.indexOf('voiceRecInfo') < 0, true, '答题页:voiceRecInfo 显示一处不剩')
      is(examWxml.indexOf('免手听题答题') < 0, true, '⚠️ 关闭态标签不再写「免手听题答题」')
      is(examWxml.indexOf('语音模式 · 按住说话答题') >= 0, true,
        '⚠️ 标签改成「语音模式 · 按住说话答题」(主路径早就改成按住说话了)')
      is(/\.voice-row\s+\.voice-pill\s*\{[^}]*flex:\s*0 0 auto/.test(examWxss), true,
        '⚠️ 行内胶囊不许参与收缩(否则小屏上会被压变形/把副文案挤没)')
      is(reviewWxml.indexOf('catchtap="onReplayRecording"') >= 0, true,
        '⚠️ 复习页:「重听录音」同样必须 catchtap(整行 bindtap 会把语音复习整个退出)')
      is(reviewWxml.indexOf('voiceRecInfo') < 0, true, '复习页:voiceRecInfo 显示一处不剩')
    }

    for (const h of hosts24) {
      clearTimeout(h._win); clearTimeout(h._arm); clearTimeout(h._idle); clearTimeout(h._fix)
      clearTimeout(h._minRec); clearTimeout(h._uploadTimer)
    }
    // 这一段的假 asr / 假 tts 不能漏给后面(本段是最后一段,留着也只是洁癖)
    delete require.cache[require.resolve('../behaviors/voice-quiz')]
  }

  console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
  process.exit(failed ? 1 : 0)
})()
