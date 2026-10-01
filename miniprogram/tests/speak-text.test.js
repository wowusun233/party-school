/**
 * utils/speak-text.js 的断言测试(零依赖)。
 * 运行:node miniprogram/tests/speak-text.test.js
 */
const assert = require('node:assert')
const speak = require('../utils/speak-text')

let passed = 0
const failures = []

function it(name, fn) {
  try {
    fn()
    passed++
    console.log('  ok   ' + name)
  } catch (e) {
    failures.push(name)
    console.log('  FAIL ' + name + '\n       ' + e.message)
  }
}

console.log('homeText')
it('问候 + 待复习数 + 引导语', () => {
  assert.strictEqual(speak.homeText({ greeting: '下午好', userName: 'zw', reviewDue: 5 }),
    '下午好，zw。今天有5项内容需要复习。下面可以去学习、考试或复习。')
})
it('没有待复习时不提数字', () => {
  assert.strictEqual(speak.homeText({ greeting: '早上好', userName: 'zw', reviewDue: 0 }),
    '早上好，zw。今天没有需要复习的内容。下面可以去学习、考试或复习。')
})
it('没有姓名返回空串(未登录/未加载)', () => {
  assert.strictEqual(speak.homeText({ greeting: '下午好' }), '')
  assert.strictEqual(speak.homeText(), '')
})

console.log('learningText')
it('复习 + 任务进度', () => {
  assert.strictEqual(speak.learningText({ reviewDue: 5, taskCount: 1, taskPercent: 8 }),
    '今日有5项内容到了复习时间。学习任务共1项，已完成8%。')
})
it('有任务无复习', () => {
  assert.strictEqual(speak.learningText({ reviewDue: 0, taskCount: 2, taskPercent: 50 }),
    '学习任务共2项，已完成50%。')
})
it('无任务无复习', () => {
  assert.strictEqual(speak.learningText({ reviewDue: 0, taskCount: 0 }), '当前没有学习任务。')
})
it('数据未到位返回空串', () => {
  assert.strictEqual(speak.learningText({}), '')
  assert.strictEqual(speak.learningText(), '')
})

console.log('examsText')
it('有待参加和进行中', () => {
  assert.strictEqual(speak.examsText({ pendingCount: 2, ongoingCount: 1 }),
    '有1场考试正在进行，请尽快完成。还有2场考试未开始。')
})
it('都没有时给练习引导', () => {
  assert.strictEqual(speak.examsText({ pendingCount: 0, ongoingCount: 0 }),
    '暂时没有待参加的考试，您可以点上面的自主练习。')
})
it('数据未到位返回空串', () => {
  assert.strictEqual(speak.examsText({}), '')
})

console.log('profileText')
it('姓名 + 支部 + 三项统计', () => {
  assert.strictEqual(speak.profileText({ name: 'zw', orgName: '一支部', minutes: 320, tests: 10, avgScore: 86 }),
    'zw，一支部。累计学习320分钟。完成考试10次。平均分86分。')
})
it('没有支部和统计时只念姓名', () => {
  assert.strictEqual(speak.profileText({ name: 'zw' }), 'zw。')
})
it('没有姓名返回空串', () => {
  assert.strictEqual(speak.profileText({ orgName: '一支部' }), '')
})

console.log('taskDetailText')
it('必修任务完整信息', () => {
  assert.strictEqual(speak.taskDetailText({ title: 'test1', isMandatory: true, orgName: '一支部', endDate: '2026-09-28', percent: 8 }),
    '任务test1，必修。一支部下发。截止2026-09-28。您已完成8%。')
})
it('缺少可选字段时不念空话', () => {
  assert.strictEqual(speak.taskDetailText({ title: 'test1', isMandatory: false, percent: 0 }),
    '任务test1，选修。您已完成0%。')
})
it('没有标题返回空串', () => {
  assert.strictEqual(speak.taskDetailText({ percent: 10 }), '')
})

console.log('reviewText')
it('用"可以补上"替代"已逾期"', () => {
  assert.strictEqual(speak.reviewText({ dueToday: 5, overdue: 45, firstTitle: '党的性质' }),
    '今天有5项需要复习，另有45项可以补上。第一项是党的性质。')
})
it('没有逾期项时不提逾期', () => {
  assert.strictEqual(speak.reviewText({ dueToday: 3 }), '今天有3项需要复习。')
})
it('都没有时给休息提示', () => {
  assert.strictEqual(speak.reviewText({ dueToday: 0, overdue: 0 }), '今天没有需要复习的内容，休息一下吧。')
})
it('数据未到位返回空串', () => {
  assert.strictEqual(speak.reviewText({}), '')
})

console.log('testResultText')
it('正式考试已通过', () => {
  assert.strictEqual(speak.testResultText({ score: 85, passed: true, correctCount: 17, wrongCount: 3 }),
    '本次考试85分，已通过。答对17题，答错3题。')
})
it('练习模式不说"未通过"', () => {
  assert.strictEqual(speak.testResultText({ score: 60, isPractice: true, correctCount: 6, wrongCount: 4 }),
    '本次练习得分60分。答对6题，答错4题。')
})
it('数据未到位返回空串', () => {
  assert.strictEqual(speak.testResultText({}), '')
})

console.log('evaluationText')
it('分数 + 等级 + 评语', () => {
  assert.strictEqual(speak.evaluationText({ totalScore: 30, scoreLevel: '待提升', comments: '建议加强学习投入。' }),
    '综合评估30分，等级待提升。建议加强学习投入。')
})
it('没有评语时只念分数等级', () => {
  assert.strictEqual(speak.evaluationText({ totalScore: 88, scoreLevel: '优秀' }), '综合评估88分，等级优秀。')
})
it('数据未到位返回空串', () => {
  assert.strictEqual(speak.evaluationText({}), '')
})

console.log('\n' + passed + ' passed, ' + failures.length + ' failed')
if (failures.length) {
  console.log('失败用例:\n  - ' + failures.join('\n  - '))
  process.exit(1)
}
