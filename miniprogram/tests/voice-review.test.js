/**
 * 复习队列 → 语音复习脚本(纯函数)护栏(零依赖)。
 * 运行: node miniprogram/tests/voice-review.test.js
 *
 * 分工:
 *   utils/voice-review.js       —— 队列 → 播放脚本 / 完成总结(本文件盯)
 *   behaviors/voice-quiz.js     —— 状态机 + 5 秒录音窗(voice-quiz.test.js 盯)
 *   subpkg-learning/review/*    —— 队列驱动 / 跳文章 / 暂停续播(页面级,无单测)
 */
const { buildQueueScript, summarize, cardIntroText, pickBodyText, cardWindowDecision } = require('../utils/voice-review')
let passed = 0, failed = 0
const ok = (m) => { passed++; console.log('  ok   ' + m) }
const bad = (m) => { failed++; console.log('  FAIL ' + m) }
const eq = (a, e, m) => JSON.stringify(a) === JSON.stringify(e) ? ok(m) : bad(m + ' 期望 ' + JSON.stringify(e) + ' 实际 ' + JSON.stringify(a))

console.log('A. 队列 -> 播放脚本')
const groups = [{
  key: 'due', label: '今天到期', items: [
    { id: 1, action: 'card', title: '党的三大作风', summary: '理论联系实际、密切联系群众、批评与自我批评' },
    { id: 2, action: 'quiz', title: '党的思想路线的核心', stem: '党的思想路线的核心是（　）。' },
    { id: 3, action: 'card', title: '党的最高理想', summary: '实现共产主义' },
  ],
}]
const script = buildQueueScript(groups)
eq(script.length, 3, '三种项都进脚本')
eq(script.map((s) => s.type), ['card', 'quiz', 'card'], '顺序保持原队列顺序')
eq(script[0].text, '党的三大作风。理论联系实际、密切联系群众、批评与自我批评', '卡片朗读稿 = 标题 + 摘要')
eq(script[1].stem, '党的思想路线的核心是（　）。', '微测验保留题干')

console.log('A2. 卡片要带上 source_id(「去读原文」靠它跳文章)')
const withSrc = buildQueueScript([{ key: 'due', items: [{ id: 9, action: 'card', source_id: 42, title: '中华人民共和国宪法修正案' }] }])
eq(withSrc[0].source_id, 42, 'source_id 透传')
eq(withSrc[0].text, '中华人民共和国宪法修正案', '没有摘要时朗读稿只有标题(不能出现多余的句号)')

console.log('C. 卡片:念标题没用,要能取到正文')
// ⚠️ Task 11→12:Task 11 时念正文期间**没有录音窗**,开场白写「说『下一项』可以跳过」就是
//    说了做不到,所以当时改成只指屏幕上的胶囊。Task 12 把插话窗做出来了(每块 2.5 秒,
//    只认「下一项 / 退出 / 再说一遍」),开场白**重新承诺语音**,两条路并存(说 或 点)。
eq(cardIntroText('中华人民共和国宪法修正案'), '要点卡片：中华人民共和国宪法修正案。正在朗读正文，想跳过就说「下一项」，或点屏幕上的「下一项」。', '开场白重新承诺语音可跳过(Task 12 插话窗)')
eq(pickBodyText({ body_text: '<p>第一条　中华人民共和国是工人阶级领导的、以工农联盟为基础的人民民主专政的社会主义国家。</p>' }),
  '第一条　中华人民共和国是工人阶级领导的、以工农联盟为基础的人民民主专政的社会主义国家。', '取 body_text 并去标签')
eq(pickBodyText({ body: '正文在 body 字段' }), '正文在 body 字段', '退回 body 字段')
eq(pickBodyText({}), '', '没有正文时返回空串(调用方据此跳过,而不是念标题)')
eq(pickBodyText({ content: '<div>正文在 content 字段</div>' }), '正文在 content 字段', '退回 content 字段(与 content-detail 同一口径)')
eq(pickBodyText({ body_text: '甲&nbsp;乙' }), '甲 乙', '&nbsp; 变普通空格')
eq(pickBodyText(null), '', 'content 为空也不炸')
eq(cardIntroText(''), '要点卡片：。正在朗读正文，想跳过就说「下一项」，或点屏幕上的「下一项」。', '没有标题也不炸(不产生 undefined)')

console.log('D. 朗读正文时的插话窗:只认指令,听不懂就忽略')
// ⚠️ Task 12(A 方案):念正文每念完一块开 2.5 秒录音窗,只听三条指令。
//    这一段的第 4 条是核心护栏:说「B」/洗衣机噪音/无关说话**都不能跳题**,
//    只当没听见、继续往下念(环境音乱跳题比"要用手点"糟糕得多)。
eq(cardWindowDecision({ kind: 'command', command: 'next', indexes: [] }), 'next', '下一题/下一项 -> next')
eq(cardWindowDecision({ kind: 'command', command: 'quit', indexes: [] }), 'quit', '退出 -> quit')
eq(cardWindowDecision({ kind: 'command', command: 'repeat', indexes: [] }), 'repeat', '再说一遍 -> repeat')
eq(cardWindowDecision({ kind: 'option', command: null, indexes: [1] }), 'ignore', '⚠️ 选项字母不算指令(洗衣机噪音别乱跳题)')
eq(cardWindowDecision({ kind: 'options', command: null, indexes: [0, 2] }), 'ignore', '多选也不算指令')
eq(cardWindowDecision({ kind: 'remove', command: null, indexes: [0] }), 'ignore', '「去掉A」也不算')
eq(cardWindowDecision({ kind: 'command', command: 'confirm', indexes: [] }), 'ignore', '确认/其他的不认')
eq(cardWindowDecision({ kind: 'command', command: 'retry', indexes: [] }), 'ignore', '「重答」不在三条之内')
eq(cardWindowDecision({ kind: 'command', command: 'source', indexes: [] }), 'ignore', '「查看原文」不在三条之内(念正文时不跳走)')
eq(cardWindowDecision({ kind: 'unknown', command: null, indexes: [] }), 'ignore', '听不懂 -> 继续念')
eq(cardWindowDecision(undefined), 'ignore', 'undefined 不崩')
eq(cardWindowDecision(null), 'ignore', 'null 不崩')

console.log('B. 完成总结')
eq(summarize({ total: 6, right: 4, wrong: 2, mastered: 1 }),
  '今天复习完成：6 项过了一遍，答对 4 题、答错 2 题，2 题明天再来，1 项已掌握移出队列',
  '总结一句话')

console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
process.exit(failed ? 1 : 0)
