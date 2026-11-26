// AI 悬浮窗纯函数测试。用 node 直接跑：node miniprogram/tests/ai-float.test.js
const path = require('path')
const ai = require(path.join(__dirname, '..', 'utils', 'ai-float.js'))

let pass = 0, fail = 0
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected)
  if (a === e) { pass++; console.log('  ok   ' + label) }
  else { fail++; console.log('  FAIL ' + label + '\n       期望 ' + e + '\n       实际 ' + a) }
}

console.log('A. defaultState')
const d = ai.defaultState()
eq(d.open, false, '默认不展开')
eq(d.collapsed, true, '默认是收起态(小球)')
eq(d.messages, [], '默认无消息')
eq(d.sending, false, '默认不在发送中')

console.log('B. clampPos —— 位置边界夹紧')
const geo = { areaW: 375, areaH: 700, ballSize: 56, margin: 12 }
eq(ai.clampPos({ x: 900, y: 900 }, geo), { x: 375 - 56 - 12, y: 700 - 56 - 12 }, '超右下界 → 夹回右下')
eq(ai.clampPos({ x: -50, y: -50 }, geo), { x: 12, y: 12 }, '超左上界 → 夹到边距内')
eq(ai.clampPos({ x: 200, y: 300 }, geo), { x: 200, y: 300 }, '界内不动')
eq(ai.clampPos(null, geo), { x: 375 - 56 - 12, y: 200 }, 'null → 回默认位置')
eq(ai.clampPos({ x: NaN, y: 300 }, geo).x, 375 - 56 - 12, 'NaN → 回默认 x')

console.log('C. appendMessage —— 不可变')
const s1 = ai.defaultState()
const s2 = ai.appendMessage(s1, { role: 'user', content: '你好' })
eq(s1.messages.length, 0, '原 state 未被修改')
eq(s2.messages.length, 1, '新 state 有 1 条')
eq(s2.messages[0].content, '你好', '内容正确')
const s3 = ai.appendMessage(s2, { role: 'assistant', content: '在的' })
eq(s3.messages.length, 2, '追加第 2 条')
eq(s2.messages.length, 1, '又一次不可变')

console.log('D. lastAssistantText —— 取最后一条助手回复(收起气泡用)')
eq(ai.lastAssistantText(s3), '在的', '取到最后一条助手回复')
eq(ai.lastAssistantText(ai.defaultState()), '', '没有助手回复时返回空串')
const withUserOnly = ai.appendMessage(ai.defaultState(), { role: 'user', content: '喂' })
eq(ai.lastAssistantText(withUserOnly), '', '只有用户消息时仍返回空串')

console.log('E. toggleOpen')
eq(ai.toggleOpen(ai.defaultState(), true).open, true, '打开')
eq(ai.toggleOpen(ai.defaultState(), true).collapsed, false, '打开时展开(不是小球)')
const opened = ai.toggleOpen(ai.defaultState(), true)
eq(ai.toggleOpen(opened, false).collapsed, true, '关闭时收成小球')
eq(ai.toggleOpen(opened, false).open, false, '关闭时 open=false')

console.log('F. dismiss / reopen —— 球旁边那个小 ✕')
eq(ai.defaultState().dismissed, false, '默认没被关掉')
eq(ai.dismiss(opened).dismissed, true, 'dismiss → 标记为已关闭')
eq(ai.dismiss(opened).open, false, 'dismiss → 面板也要收起来')
eq(ai.dismiss(opened).messages.length, opened.messages.length, 'dismiss 不清空对话')
const dismissed = ai.dismiss(ai.appendMessage(opened, { role: 'assistant', content: '在的' }))
eq(ai.reopen(dismissed).dismissed, false, 'reopen → 取消关闭标记')
eq(ai.reopen(dismissed).open, true, 'reopen → 直接打开面板')
eq(ai.reopen(dismissed).collapsed, false, 'reopen → 不是球形态')
eq(ai.reopen(dismissed).messages.length, 1, 'reopen 保留原对话')

console.log('G. subscribe / notify —— 跨页唤醒')
let got = null
const un1 = ai.subscribe((st) => { got = st })
eq(typeof un1, 'function', 'subscribe 返回退订函数')
ai.notify(ai.reopen(ai.defaultState()))
eq(got && got.open, true, 'notify 把新状态推给订阅者')
got = null
un1()
ai.notify(ai.reopen(ai.defaultState()))
eq(got, null, '退订后不再收到通知')
let n = 0
const unA = ai.subscribe(() => { n++ })
const unB = ai.subscribe(() => { n++ })
ai.notify(ai.defaultState())
eq(n, 2, '多个订阅者都收到')
unA(); unB()
n = 0
ai.notify(ai.defaultState())
eq(n, 0, '全部退订后不再通知')
// 一个订阅者抛错不能连累其他订阅者
let m = 0
const unBad = ai.subscribe(() => { throw new Error('boom') })
const unGood = ai.subscribe(() => { m++ })
ai.notify(ai.defaultState())
eq(m, 1, '某个订阅者抛错不影响其他订阅者')
unBad(); unGood()

console.log('H. snapPos —— 松手吸附到左右边缘')
const g2 = { areaW: 375, areaH: 700, ballSize: 56, margin: 12 }
const RIGHT = 375 - 56 - 12, LEFT = 12
eq(ai.snapPos({ x: 300, y: 200 }, g2).x, RIGHT, '靠右 → 吸右边')
eq(ai.snapPos({ x: 20, y: 200 }, g2).x, LEFT, '靠左 → 吸左边')
eq(ai.snapPos({ x: 157, y: 200 }, g2).x, LEFT, '中心偏左(157+28=185<187.5) → 吸左边')
eq(ai.snapPos({ x: 160, y: 200 }, g2).x, RIGHT, '中心偏右(160+28=188>187.5) → 吸右边')
eq(ai.snapPos({ x: 300, y: 200 }, g2).y, 200, '吸附只改 x,不动 y')
eq(ai.snapPos({ x: 300, y: 9999 }, g2).y, 700 - 56 - 12, 'y 仍然夹紧')
eq(ai.snapPos(null, g2).x, RIGHT, 'null → 默认吸右边')

console.log('I. sources —— 参考资料')
// 这几条是**回归护栏**：appendMessage 用 Object.assign 原样放消息对象，本来就不会丢字段，
// 所以它们应当直接 PASS。留着是为了防止以后有人给 appendMessage 加白名单把 sources 过滤掉
// （那会让「参考资料」静默消失，界面上看不出任何异常）。
// 消息对象允许带 sources / sourcesOpen，且默认不展开
const withSources = ai.appendMessage(ai.defaultState(), {
  role: 'assistant', content: '答案', sources: [], sourcesOpen: false,
})
eq(withSources.messages[0].sources, [], '消息可携带 sources 数组')
eq(withSources.messages[0].sourcesOpen, false, '参考资料默认收起')
// lastAnswer 只取正文，不能被 sources 污染（收起成小球时气泡显示的是它）
const withS = ai.appendMessage(ai.defaultState(), {
  role: 'assistant', content: '正文', sources: [{ title: 'x' }],
})
eq(ai.lastAssistantText(withS), '正文', 'lastAnswer 只含正文')

console.log('\n' + (fail ? 'FAIL (' + fail + ')' : pass + ' passed, 0 failed'))
process.exit(fail ? 1 : 0)
