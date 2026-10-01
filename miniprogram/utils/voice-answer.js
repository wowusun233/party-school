/**
 * 语音答案解析(纯函数,零依赖,可单测)。
 * 输入:「B」「我选第二个」「A和C」「去掉C」「下一题」……
 * 输出:{ kind, indexes, command }
 *   kind: option(单选一个) / options(多选多个) / remove(从已选里减) / command(指令) / unknown
 *   ⚠️ 指令优先于选项:否则「下一题」里的字可能被当成选项。
 * @param {string} text 识别到的原文
 * @param {Array} options 选项 [{ key:'A', text:'...' }]
 * @param {string} [qtype] 'single_choice'(默认) / 'multi_choice' / 'true_false'
 *   ⚠️ Task 22:题型必须由调用方显式给 —— 单选题听到多个字母**绝不能**替用户选第一个
 *   (见 parseAnswer 第 5 步);不传时按最保守的单选题处理。
 */

const CN_NUM = { 一: 0, 二: 1, 两: 1, 三: 2, 四: 3, 五: 4, 六: 5 }

const COMMANDS = [
  ['next', ['下一题', '下一个', '下一项', '跳过', '不会', '不知道']],
  // Task 6:正式考试要能翻回上一题。⚠️「上一题」必须显式认成指令 —— 否则它会掉进下面的
  //    选项解析:pickIndexes 把「上一题」里的「一」当中文数字 → 解析成 option[0],
  //    考试里说「上一题」= 把本题答案改成 A(实测事故,不是理论风险)。
  ['prev', ['上一题', '上一个', '上一项', '前一个', '前一项']],
  ['repeat', ['再说一遍', '再念一遍', '再说一次', '重念', '重复', '没听清']],
  ['quit', ['退出', '结束', '不答了', '不做了', '停了']],
  ['reveal', ['查看对错', '对答案', '看答案', '看对错']],
  ['retry', ['重答', '重做', '再来一次', '再答一次']],
  ['confirm', ['确认', '对了', '好了', '就这样', '没问题']],
  // Task 6:「交卷/提交」是**不可逆动作**,识别出来只是为了让状态机播一句「要你自己点」。
  //    这里刻意不放「确认」这类会被日常答话误触发的词。
  ['submit', ['交卷', '提交', '提交答案', '交卷了']],
  ['redo', ['重选', '清空', '重新选', '都去掉']],
  // 用户实测:复习里要点卡片的「去读原文」是跳转到文章详情页(review/index.js:137 →
  // /subpkg-learning/content-detail/index?content_id=<source_id>),所以语音侧是"收尾 + 交给页面跳转"。
  ['source', ['查看原文', '去读原文', '读原文', '原文']],
]

function normalize(text) {
  return String(text == null ? '' : text)
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s,，。、！？!?.；;：:'"“”‘’（）()【】\[\]]/g, '')
    .toLowerCase()
}

/**
 * ⚠️ Task 15(真机反馈「我说了c，结果它没有帮我选择，还重新读题」):中文引擎(16k_zh)听中国人说
 * 英文字母,常转成**同音汉字**("C" -> 西/细/喜),parseAnswer 认不出 → 归 unknown →
 * 状态机按"没听清"把题目重念一遍(用户看到的就是"没帮我选、还重新读题")。
 *
 * 兜底**只认"整句就是一个音节"**(整串与下面这张表精确相等):
 *   绝不能放宽成"句子里出现这个字就算" —— 选项文案里到处是「地」「第」「西」
 *   (例如「实事求是」的选项、「第一个」的序数词),按"含字"兜底会把正常说话误判成选项。
 *   反例见 tests/voice-answer.test.js:「西区」「选西」必须仍是 unknown。
 */
const LETTER_HOMOPHONE = {
  诶: 0, 欸: 0, 哎: 0, 埃: 0, ay: 0, eh: 0,
  必: 1, 比: 1, 币: 1, 毕: 1, 逼: 1, bee: 1, be: 1,
  西: 2, 细: 2, 喜: 2, 希: 2, 溪: 2, see: 2, sea: 2,
  地: 3, 第: 3, 弟: 3, 低: 3, 滴: 3, dee: 3,
}

/** 整句只有一个音节且是同音字/英文读音时返回字母下标(0-3);否则 -1 */
function letterHomophone(text) {
  const t = String(text == null ? '' : text)
    .replace(/[\s。，,.!！?？、]/g, '')
    .toLowerCase()
  return Object.prototype.hasOwnProperty.call(LETTER_HOMOPHONE, t) ? LETTER_HOMOPHONE[t] : -1
}

/** 从一段文字里抽出选项下标:字母 a-d / 数字 1-4 / 中文一二三四 / 序数词「第二个」 */
function pickIndexes(s) {
  const out = []
  const re = /(第)?([a-d]|[1-4]|[一二两三四])/g
  let m
  while ((m = re.exec(s)) !== null) {
    const t = m[2]
    let idx = -1
    if (/[a-d]/.test(t)) idx = t.charCodeAt(0) - 97
    else if (/[1-4]/.test(t)) idx = Number(t) - 1
    else idx = CN_NUM[t]
    if (idx >= 0 && out.indexOf(idx) === -1) out.push(idx)
  }
  return out.sort((a, b) => a - b)
}

/** 判断题:按选项文案匹配(「正确/错误」),不写死下标 */
function pickTrueFalse(s, options) {
  const texts = (options || []).map((o) => normalize(o && o.text))
  const find = (kw) => texts.findIndex((t) => t.indexOf(kw) >= 0)
  if (/^(对|正确|是的|是|√|✓)$/.test(s)) {
    const i = find('正确')
    if (i >= 0) return [i]
  }
  if (/^(错|错误|不对|×|✗)$/.test(s)) {
    const i = find('错误')
    if (i >= 0) return [i]
  }
  return null
}

function parseAnswer(text, options, qtype) {
  const s = normalize(text)
  if (!s) return { kind: 'unknown', indexes: [], command: null }
  // 题型:不传就当单选题(保守 —— 宁可"没听清"重念,也不替用户决定答案)
  const multi = String(qtype || '') === 'multi_choice'

  // 1) 指令优先(去掉 X 这种带参数的除外)
  for (const [command, words] of COMMANDS) {
    for (const w of words) {
      if (s === w || s.indexOf(w) >= 0) return { kind: 'command', indexes: [], command }
    }
  }

  // 2) 字母同音兜底(放指令之后:本文件的第一条规矩是"指令优先于选项")。
  //    整句精确等于表里的某一个音节才认 —— 所以它不可能和任何指令词撞车(指令都是多字词)。
  const homophone = letterHomophone(s)
  if (homophone >= 0) return { kind: 'option', indexes: [homophone], command: null }

  // 3) 「去掉 C / 取消第二个」
  const removeRe = /(去掉|取消|不要|删掉)(.+)/
  const rm = s.match(removeRe)
  if (rm) {
    const idx = pickIndexes(rm[2])
    if (idx.length) return { kind: 'remove', indexes: idx, command: null }
  }

  // 4) 判断题
  const tf = pickTrueFalse(s, options)
  if (tf) return { kind: 'option', indexes: tf, command: null }

  // 5) 选项(多选就是多个)
  const idx = pickIndexes(s)
  if (idx.length === 1) return { kind: 'option', indexes: idx, command: null }
  if (idx.length > 1) {
    // ⚠️ Task 22(真机 2026-10-01 20:26,用户):AI 助手输入框里出现「ABCD.」—— 一次字母语音
    //    会被整串识别成多个字母。单选题原来把多字母交给状态机 `slice(0, 1)` → **默默选 A**,
    //    用户说了 ABCD 却发现自己选了 A,而且没有任何提示。
    //    单选题只认"恰好一个选项":多个字母一律 unknown,让状态机按"没听清"重念题目。
    //    多选题**不受影响**(组合答案本来就该是多个)。
    if (multi) return { kind: 'options', indexes: idx, command: null }
    return { kind: 'unknown', indexes: [], command: null }
  }

  return { kind: 'unknown', indexes: [], command: null }
}

module.exports = { parseAnswer, normalize }
