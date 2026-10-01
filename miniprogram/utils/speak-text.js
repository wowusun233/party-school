/**
 * 关怀模式语音播报文案(纯函数)。
 *
 * 设计约束:
 * - 不引用 wx、不读 storage —— 因此可以在 Node 里直接断言(本系统第一块可自动化验证的逻辑);
 * - 关键字段缺失(页面尚未加载完)时返回空串,胶囊据此不渲染,绝不产出半句话;
 * - 措辞面向听觉:不用 · › | 等视觉分隔符,不用"已逾期"这类带压力的说法。
 */

function isNum(v) {
  return typeof v === 'number' && isFinite(v)
}

/** 关怀版首页:问候 + 今日待复习 + 引导语 */
function homeText(d) {
  const x = d || {}
  if (!x.userName) return ''
  let s = (x.greeting || '您好') + '，' + x.userName + '。'
  s += x.reviewDue > 0
    ? '今天有' + x.reviewDue + '项内容需要复习。'
    : '今天没有需要复习的内容。'
  s += '下面可以去学习、考试或复习。'
  return s
}

/** 学习中心:复习数量 + 任务进度 */
function learningText(d) {
  const x = d || {}
  if (!isNum(x.reviewDue) && !isNum(x.taskCount)) return ''
  let s = ''
  if (x.reviewDue > 0) s += '今日有' + x.reviewDue + '项内容到了复习时间。'
  if (x.taskCount > 0) {
    s += '学习任务共' + x.taskCount + '项，已完成' + (x.taskPercent || 0) + '%。'
  } else {
    s += '当前没有学习任务。'
  }
  return s
}

/** 考试中心:待参加 / 进行中 */
function examsText(d) {
  const x = d || {}
  if (!isNum(x.pendingCount)) return ''
  const ongoing = x.ongoingCount || 0
  if (x.pendingCount === 0 && ongoing === 0) {
    return '暂时没有待参加的考试，您可以点上面的自主练习。'
  }
  let s = ''
  if (ongoing > 0) s += '有' + ongoing + '场考试正在进行，请尽快完成。'
  if (x.pendingCount > 0) s += '还有' + x.pendingCount + '场考试未开始。'
  return s
}

/** 我的:身份 + 三项统计 */
function profileText(d) {
  const x = d || {}
  if (!x.name) return ''
  let s = x.name
  if (x.orgName) s += '，' + x.orgName
  s += '。'
  if (isNum(x.minutes)) s += '累计学习' + x.minutes + '分钟。'
  if (isNum(x.tests)) s += '完成考试' + x.tests + '次。'
  if (isNum(x.avgScore)) s += '平均分' + x.avgScore + '分。'
  return s
}

/** 任务详情 */
function taskDetailText(d) {
  const x = d || {}
  if (!x.title) return ''
  let s = '任务' + x.title + '，' + (x.isMandatory ? '必修' : '选修') + '。'
  if (x.orgName) s += x.orgName + '下发。'
  if (x.endDate) s += '截止' + x.endDate + '。'
  s += '您已完成' + (x.percent || 0) + '%。'
  return s
}

/** 复习页 */
function reviewText(d) {
  const x = d || {}
  if (!isNum(x.dueToday)) return ''
  const overdue = x.overdue || 0
  if (x.dueToday === 0 && overdue === 0) return '今天没有需要复习的内容，休息一下吧。'
  let s = '今天有' + x.dueToday + '项需要复习'
  if (overdue > 0) s += '，另有' + overdue + '项可以补上'
  s += '。'
  if (x.firstTitle) s += '第一项是' + x.firstTitle + '。'
  return s
}

/** 考试/练习结果 */
function testResultText(d) {
  const x = d || {}
  if (!isNum(x.score)) return ''
  let s = x.isPractice
    ? '本次练习得分' + x.score + '分。'
    : '本次考试' + x.score + '分，' + (x.passed ? '已通过' : '未通过') + '。'
  if (isNum(x.correctCount) || isNum(x.wrongCount)) {
    s += '答对' + (x.correctCount || 0) + '题，答错' + (x.wrongCount || 0) + '题。'
  }
  return s
}

/** AI 综合素质评估 */
function evaluationText(d) {
  const x = d || {}
  if (!isNum(x.totalScore)) return ''
  let s = '综合评估' + x.totalScore + '分'
  if (x.scoreLevel) s += '，等级' + x.scoreLevel
  s += '。'
  if (x.comments) s += x.comments
  return s
}

module.exports = {
  homeText,
  learningText,
  examsText,
  profileText,
  taskDetailText,
  reviewText,
  testResultText,
  evaluationText,
}
