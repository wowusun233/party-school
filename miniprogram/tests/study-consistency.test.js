const test = require('node:test')
const assert = require('node:assert/strict')
const { legacyStudy, durationText, taskView } = require('../services/study')

test('剩余时长只取有效秒数，缺失时不按综合百分比猜测', () => {
  const meta = {body_text: '<p>' + '文'.repeat(13000) + '</p>'}
  assert.equal(durationText(legacyStudy(meta)), '约需4分钟')
  const r = {duration_seconds: 7, progress_percent: 100, read_ratio:1}
  assert.equal(durationText(legacyStudy(meta,r)), '还需3分53秒')
  assert.equal(durationText(legacyStudy(meta,{progress_percent:37})), '暂无时长信息')
  assert.equal(durationText({remaining_seconds:0, read_ratio:0.7}), '请继续阅读正文')
  assert.equal(durationText({remaining_seconds:0,is_completed:true}), '已完成')
  assert.equal(durationText({remaining_seconds:45,studied_seconds:195}), '还需45秒')
  assert.equal(durationText(legacyStudy({video_duration:301},{duration_seconds:240},true)), '还需1秒')
})

test('北京时间按日判断任务状态，旧接口保留补学能力', () => {
  const task = {status:'active', end_date:'2026-11-30'}
  const now = Date.parse('2026-12-16T16:01:00Z')
  assert.equal(taskView(task,now).state.label, '已逾期17天，可补学')
  assert.equal(taskView({...task,allow_makeup:false},now).state.can_study,false)
  assert.equal(taskView({...task,status:'closed'},now).state.label,'任务已关闭')
  assert.equal(taskView({...task,end_date:'2026-12-17'},now).state.label,'今日截止')
  assert.equal(taskView({...task,end_date:'2026-12-19'},now).state.label,'剩余2天')
})
