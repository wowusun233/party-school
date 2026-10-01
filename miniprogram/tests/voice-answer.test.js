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

console.log('C. 多选题:多个选项(⚠️ Task 22 起必须显式传 qtype=multi_choice)')
// ⚠️ Task 22:题型必须由调用方**显式**告诉 parseAnswer —— 判断题型的代价是"默默选 A"
//    (见下面 I 段)。不传 qtype 时按最保守的单选题处理。
eq(parseAnswer('A和C', SINGLE, 'multi_choice'),
  { kind: 'options', indexes: [0, 2], command: null }, 'A和C')
eq(parseAnswer('第一个和第三个', SINGLE, 'multi_choice'),
  { kind: 'options', indexes: [0, 2], command: null }, '序数词相加')
eq(parseAnswer('A、C、D', SINGLE, 'multi_choice'),
  { kind: 'options', indexes: [0, 2, 3], command: null }, '顿号分隔')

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

console.log('H3. 字母同音兜底(中文引擎把 C 听成"西")')
// ⚠️ Task 15 真机反馈「我说了c，结果它没有帮我选择，还重新读题」:16k_zh 引擎听中国人说英文字母,
//    常转成同音汉字("C" -> 西/细/喜),parseAnswer 认不出 → 归 unknown → 状态机按"没听清"重念题目。
//    兜底**只认"整句就是一个音节"** —— 绝不能放宽成"句子里出现这个字就算":
//    选项文案里到处是「地」「第」「西」,放宽会把正常说话误判成选项。
const FOUR = [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }, { key: 'C', text: '丙' }, { key: 'D', text: '丁' }]
eq(parseAnswer('西', FOUR).indexes, [2], '"西" -> C')
eq(parseAnswer('细', FOUR).indexes, [2], '"细" -> C')
eq(parseAnswer('必', FOUR).indexes, [1], '"必" -> B')
eq(parseAnswer('第', FOUR).indexes, [3], '"第" -> D')
eq(parseAnswer('诶', FOUR).indexes, [0], '"诶" -> A')
eq(parseAnswer('see', FOUR).indexes, [2], '"see" -> C(英文读音)')
eq(parseAnswer('西区', FOUR).kind, 'unknown', '⚠️ 只有整句就一个字才兜底,"西区"这种不能瞎猜')
eq(parseAnswer('选西', FOUR).kind, 'unknown', '「选西」不是单个音节,同样不兜底')

console.log('I. Task 22:单选题听到多个字母 —— 不许瞎猜')
// ⚠️ 真机(2026-10-01 20:26,用户):AI 助手输入框里出现「ABCD.」—— 说明一次字母语音会被
//    整串识别成多个字母。单选题遇到多字母原来是 `slice(0, 1)` **默默选 A**:
//    用户说了 ABCD,界面却把 A 标成答案,而且没有任何提示 —— 这比"没听清"危险得多。
//    只要题型不是多选,多字母一律 unknown(让状态机按"没听清"重念,绝不替用户决定)。
eq(parseAnswer('ABCD', FOUR).kind, 'unknown', '⚠️ 单选听到 ABCD 不能默默选 A')
eq(parseAnswer('ABCD', FOUR).indexes, [], 'unknown 时不带任何选项下标(不落答案)')
eq(parseAnswer('A和C', FOUR).kind, 'unknown', '单选听到 A和C 也不猜')
eq(parseAnswer('A', FOUR).indexes, [0], '单选听到 A 照常')
// 多选题**不受影响**(这才是"不瞎猜"与"多选照常"的分界):
eq(parseAnswer('A和C', FOUR, 'multi_choice').indexes, [0, 2], '多选 A和C 仍然正常')
eq(parseAnswer('ABCD', FOUR, 'multi_choice').kind, 'options', '多选听到 ABCD 仍是多个选项')

console.log('J. Task 26 真机实测(2026-10-01 21:12):相似音与重复音')
// ⚠️ 这些**不是编的**,是腾讯云在用户真机上对这些语音返回的原文:
//    - `She.`        = 「C」的英语发音 /siː/ 被识别成单词 she
//    - `谁谁谁谁。`  = 「C」被识别成「谁(shéi)」,而且重复了四遍
//    - `BBB BB.` / `AAA.` = 同一个字母被拖长,识别成重复字母(引擎把句号也带回来了)
//    规则升级为「**整串**归一化 + 重复音」:把整串里的同音词/字逐个换成字母,归一化后
//    若只剩**同一个**字母(CCCC / BBBBB / C),就选那一个。英文词按**整词**匹配 ——
//    否则 `see` 里的 `ee` 会被拆错。
eq(parseAnswer('She.', FOUR).indexes, [2], '⚠️真机 She. -> C(「C」的英语发音)')
eq(parseAnswer('She.', FOUR).kind, 'option', 'She. 是"选中",不是"没听清"')
eq(parseAnswer('谁谁谁谁。', FOUR).indexes, [2], '⚠️真机 谁谁谁谁。-> C(谁=shéi≈C,重复四遍)')
eq(parseAnswer('BBB BB.', FOUR).indexes, [1], '⚠️真机 BBB BB. -> B(重复同一个音)')
eq(parseAnswer('AAA.', FOUR).indexes, [0], '⚠️真机 AAA. -> A(重复同一个音)')
eq(parseAnswer('sea', FOUR).indexes, [2], 'sea -> C(整词)')
eq(parseAnswer('dee', FOUR).indexes, [3], 'dee -> D(整词)')
eq(parseAnswer('bee', FOUR).indexes, [1], 'bee -> B(整词)')
eq(parseAnswer('谁', FOUR).indexes, [2], '单个「谁」 -> C')
eq(parseAnswer('地地地', FOUR).indexes, [3], '地地地 -> D')
// 边界:整串**必须**由同音词/字母构成 —— 混进别的字就一律 unknown
eq(parseAnswer('地铁是第几项', FOUR).kind, 'unknown', '⚠️「地铁是第几项」整句不是同音词,不能因为含"地"就选 D')
eq(parseAnswer('这个选西', FOUR).kind, 'unknown', '⚠️「这个选西」同上')
eq(parseAnswer('see you', FOUR).kind, 'unknown', '⚠️「see you」里有个没归一化的词,不能猜 C')

console.log('K. Task 26:单选听到多个**不同**字母 —— 不猜,但要能说明原因')
// ⚠️ 真机 `A.C.`(用户说 "AC"):两个不同字母。
//    单选**保持"没听清"**(绝不替用户选),但 parseAnswer 要带上可区分的 reason,
//    页面才能说到底为什么(「听到多个选项,请只说一个」而不是"没听清")。
eq(parseAnswer('A.C.', FOUR).kind, 'unknown', '⚠️ 单选 A.C. 不猜')
eq(parseAnswer('A.C.', FOUR).reason, 'multi_letters', '⚠️ 单选多字母:带 reason=multi_letters 给页面说清楚')
eq(parseAnswer('A和C', FOUR).kind, 'unknown', '单选 A和C 仍是"没听清"')
eq(parseAnswer('ABCD', FOUR).reason, 'multi_letters', '单选 ABCD 也带同一个 reason')
eq(parseAnswer('地铁是第几项', FOUR).reason, undefined, '普通听不懂**不带** reason(别混为一谈)')
// 多选契约**不变**:
eq(parseAnswer('A和C', FOUR, 'multi_choice').indexes, [0, 2], '多选 A和C 照旧 [0,2]')
eq(parseAnswer('A.C.', FOUR, 'multi_choice').indexes, [0, 2], '多选 A.C. 照旧 [0,2]')
eq(parseAnswer('谁谁谁谁。', FOUR, 'multi_choice').indexes, [2], '多选听到重复的同一个音 -> 单个选项')

console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
process.exit(failed ? 1 : 0)
