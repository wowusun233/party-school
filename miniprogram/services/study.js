// 旧服务器只在能核对原始秒数时计算。综合进度不能反推出有效时长。
function secondsText(n) {
  const m = Math.floor(n / 60), s = n % 60
  return m ? m + (s ? '分' + s + '秒' : '分钟') : s + '秒'
}

function durationText(r) {
  if (r.is_completed || r.status === 'completed') return '已完成'
  const studied = r.studied_seconds == null ? r.duration_seconds : r.studied_seconds
  let left = r.remaining_seconds
  if (left == null && r.target_seconds > 0 && studied != null) {
    left = Math.max(0, Math.ceil(r.target_seconds * 0.8) - studied)
  }
  if (!Number.isFinite(left) || left < 0) return '暂无时长信息'
  if (!left) return r.content_type !== 'video' && r.read_ratio != null && r.read_ratio < 0.9
    ? '请继续阅读正文' : '等待完成状态同步'
  return (studied > 0 || r.read_ratio > 0 ? '还需' : '约需') + secondsText(left)
}

function legacyStudy(meta, record, video) {
  const r = record || {}
  let target = r.target_seconds
  if (!(target > 0)) {
    if (video && meta.video_duration > 0) target = Math.max(30, Math.min(3600, meta.video_duration))
    if (!video && meta.body_text) {
      const plain = String(meta.body_text).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>|<!--[\s\S]*?-->|<[^>]+>/gi, '')
        .replace(/&(?:nbsp|ensp|emsp|thinsp|zwnj|zwj|shy);|[\s\u200b-\u200f\u2060\ufeff\xad]/gi, '')
        .replace(/&(?:#\d+|#x[\da-f]+|[a-z]+);/gi, '字')
      target = Math.max(10, Math.min(300, Math.floor(Array.from(plain).length / 30)))
    }
  }
  const studied = !record ? 0 : r.duration_seconds
  const required = target > 0 ? Math.ceil(target * 0.8) : null
  const done = r.status === 'completed'
  return { target_seconds: target, required_seconds: required, studied_seconds: studied,
    remaining_seconds: done ? 0 : required != null && studied != null ? Math.max(0, required - studied) : null,
    is_completed: done, read_ratio: r.read_ratio }
}

function taskView(t, now = Date.now()) {
  const day = Math.floor((now + 28800000) / 86400000)
  const dateDay = d => d ? Date.parse(String(d).slice(0, 10) + 'T00:00:00Z') / 86400000 : NaN
  const days = dateDay(t.end_date) - day
  let state = t.task_state
  if (!state) {
    let code = 'active', label = '进行中'
    if (t.my_progress_percent >= 100) { code = 'completed'; label = '已完成' }
    else if (t.status === 'closed') { code = 'closed'; label = '任务已关闭' }
    else if (t.status === 'draft' || dateDay(t.start_date) > day) { code = 'upcoming'; label = '尚未开放' }
    else if (days < 0 && t.allow_makeup === false) { code = 'expired'; label = '已截止' }
    else if (days < 0) { code = 'overdue'; label = '已逾期' + -days + '天，可补学' }
    else if (days === 0) { code = 'today'; label = '今日截止' }
    else if (days <= 3) { code = 'soon'; label = '剩余' + days + '天' }
    state = { code, label, can_study: ['today','soon','active','overdue'].includes(code) }
  }
  const left = t.remaining_seconds
  const time = left > 0 ? '还需' + secondsText(left) : left === 0 && state.can_study ? '请继续阅读正文' : ''
  const action = !state.can_study ? state.label : state.code === 'overdue' ? '去补学'
    : t.my_progress_percent || (t.content_items || []).some(i => i.study && i.study.studied_seconds > 0) ? '继续学习' : '开始学习'
  return { ...t, state, time, action }
}

module.exports = { durationText, legacyStudy, secondsText, taskView }
