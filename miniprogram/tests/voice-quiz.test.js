const { reduce, INITIAL } = require('../behaviors/voice-quiz')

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
has(r.actions, 'play', '20 秒没动静只播一句提醒,不自动跳题')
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

console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
process.exit(failed ? 1 : 0)
