/**
 * 复习队列 → 语音复习脚本(纯函数)护栏(零依赖)。
 * 运行: node miniprogram/tests/voice-review.test.js
 *
 * 分工:
 *   utils/voice-review.js       —— 队列 → 播放脚本 / 完成总结(本文件盯)
 *   behaviors/voice-quiz.js     —— 状态机 + 5 秒录音窗(voice-quiz.test.js 盯)
 *   subpkg-learning/review/*    —— 队列驱动 / 跳文章 / 暂停续播(页面级,无单测)
 */
const { buildQueueScript, summarize } = require('../utils/voice-review')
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

console.log('B. 完成总结')
eq(summarize({ total: 6, right: 4, wrong: 2, mastered: 1 }),
  '今天复习完成：6 项过了一遍，答对 4 题、答错 2 题，2 题明天再来，1 项已掌握移出队列',
  '总结一句话')

console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
process.exit(failed ? 1 : 0)
