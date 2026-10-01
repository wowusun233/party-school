const { parseAnswer, normalize } = require('../utils/voice-answer')

let passed = 0, failed = 0
function ok(m) { passed++; console.log('  ok   ' + m) }
function bad(m) { failed++; console.log('  FAIL ' + m) }
function eq(actual, expected, m) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected)
  if (a === e) ok(m); else bad(m + '  期望 ' + e + ' 实际 ' + a)
}

const SINGLE = [
  { key: 'A', text: '实现社会主义' },
  { key: 'B', text: '实现共产主义' },
  { key: 'C', text: '实现中国特色社会主义' },
  { key: 'D', text: '实现中华民族伟大复兴' },
]
const TF = [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }]

console.log('A. 归一化')
eq(normalize('  选 B ！'), '选b', '去空白与标点 + 转小写')
eq(normalize('Ｂ'), 'b', '全角字母转半角')

console.log('B. 选项的各种说法')
eq(parseAnswer('B', SINGLE), { kind: 'option', indexes: [1], command: null }, '单字母 B')
eq(parseAnswer('b', SINGLE), { kind: 'option', indexes: [1], command: null }, '小写 b')
eq(parseAnswer('Ｂ', SINGLE), { kind: 'option', indexes: [1], command: null }, '全角 Ｂ')
eq(parseAnswer('我选B', SINGLE), { kind: 'option', indexes: [1], command: null }, '我选B')
eq(parseAnswer('第二个', SINGLE), { kind: 'option', indexes: [1], command: null }, '第二个')
eq(parseAnswer('第2个', SINGLE), { kind: 'option', indexes: [1], command: null }, '第2个')
eq(parseAnswer('2', SINGLE), { kind: 'option', indexes: [1], command: null }, '阿拉伯数字 2')
eq(parseAnswer('二', SINGLE), { kind: 'option', indexes: [1], command: null }, '中文数字 二')

console.log('C. 多选题:多个选项')
eq(parseAnswer('A和C', SINGLE), { kind: 'options', indexes: [0, 2], command: null }, 'A和C')
eq(parseAnswer('第一个和第三个', SINGLE), { kind: 'options', indexes: [0, 2], command: null }, '序数词相加')
eq(parseAnswer('A、C、D', SINGLE), { kind: 'options', indexes: [0, 2, 3], command: null }, '顿号分隔')

console.log('D. 从已选中减掉')
eq(parseAnswer('去掉C', SINGLE), { kind: 'remove', indexes: [2], command: null }, '去掉C')
eq(parseAnswer('取消第二个', SINGLE), { kind: 'remove', indexes: [1], command: null }, '取消第二个')

console.log('E. 指令(优先于选项)')
const cmds = [['下一题', 'next'], ['跳过', 'next'], ['不知道', 'next'],
  ['再说一遍', 'repeat'], ['重念', 'repeat'],
  ['退出', 'quit'], ['结束', 'quit'],
  ['查看对错', 'reveal'], ['重答', 'retry'], ['再来一次', 'retry'],
  ['确认', 'confirm'], ['就这样', 'confirm'],
  ['重选', 'redo'], ['清空', 'redo'],
  ['查看原文', 'source'], ['去读原文', 'source'], ['原文', 'source'],
  // Task 6:考试要能翻回上一题 / 说「交卷」
  ['上一题', 'prev'], ['前一个', 'prev'],
  ['交卷', 'submit'], ['提交', 'submit']]
for (const [word, cmd] of cmds) {
  eq(parseAnswer(word, SINGLE), { kind: 'command', indexes: [], command: cmd }, word + ' -> ' + cmd)
}

console.log('F. 判断题:按选项文本匹配,不写死下标')
eq(parseAnswer('对', TF), { kind: 'option', indexes: [0], command: null }, '对 -> 文案含正确的项')
eq(parseAnswer('错', TF), { kind: 'option', indexes: [1], command: null }, '错 -> 文案含错误的项')
eq(parseAnswer('对', TF.slice().reverse()), { kind: 'option', indexes: [1], command: null },
  '选项顺序反过来也对(证明没写死下标)')
eq(parseAnswer('错', SINGLE), { kind: 'unknown', indexes: [], command: null },
  '普通单选题里说「错」不该被判断题规则吃掉')

console.log('G. 听不懂 / 空')
eq(parseAnswer('', SINGLE), { kind: 'unknown', indexes: [], command: null }, '空串')
eq(parseAnswer('今天洗衣机响了', SINGLE), { kind: 'unknown', indexes: [], command: null }, '无关内容')
eq(parseAnswer(null, SINGLE), { kind: 'unknown', indexes: [], command: null }, 'null 不崩')

console.log('H. Task 6:「上一题」必须是指令,不能掉进选项解析')
// ⚠️ 这条是 Task 6 的真 bug 证据:不显式认「上一题」时,pickIndexes 会把「一」当中文数字,
//    解析成 option[0] —— 考试里说「上一题」= 把本题答案改成 A。
eq(parseAnswer('上一题', SINGLE), { kind: 'command', indexes: [], command: 'prev' },
  '上一题 -> prev(而不是选 A)')
eq(parseAnswer('返回上一题', SINGLE), { kind: 'command', indexes: [], command: 'prev' }, '返回上一题 -> prev')
eq(parseAnswer('前一个', SINGLE), { kind: 'command', indexes: [], command: 'prev' }, '前一个 -> prev')

console.log('H2. Task 6:交卷 / 提交')
eq(parseAnswer('交卷', SINGLE), { kind: 'command', indexes: [], command: 'submit' }, '交卷 -> submit')
eq(parseAnswer('交卷了', SINGLE), { kind: 'command', indexes: [], command: 'submit' }, '交卷了 -> submit')
eq(parseAnswer('提交答案', SINGLE), { kind: 'command', indexes: [], command: 'submit' }, '提交答案 -> submit')

console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
process.exit(failed ? 1 : 0)
