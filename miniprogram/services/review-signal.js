const store = require('../stores/userStore')

const FIVE_MINUTES = 5 * 60 * 1000
const DAY = 86400000, BEIJING = 28800000
const count = v => Number.isInteger(v) && v >= 0 ? v : null
let observed, revision = 0, changes = 0

// Observe the application's existing review badge read. The older server's
// review GET may initialize the review queue; answering a plan must not add a GET.
function observeReview(work) {
  const generation = store.generation
  const current = ++revision
  return work.then(response => {
    if (generation !== store.generation || current !== revision || !response) return response
    const dueToday = count(response.due_today), overdue = count(response.overdue)
    if (dueToday != null && overdue != null) {
      const total = count(response.total_pending)
      observed = { generation, at: Date.now(), dueToday, overdue,
        future: total != null && total >= dueToday + overdue ? total - dueToday - overdue : null }
    }
    return response
  })
}

function latestReview(now = Date.now()) {
  if (!observed || observed.generation !== store.generation || now < observed.at || now - observed.at > FIVE_MINUTES
      || Math.floor((now + BEIJING) / DAY) !== Math.floor((observed.at + BEIJING) / DAY)) return null
  return { dueToday: observed.dueToday, overdue: observed.overdue, future: observed.future }
}

function invalidateReview() { revision++; changes++; observed = null }
// 只在进度改变时更新，避免刷新角标或切到后台打断语音复习。
function reviewVersion() { return changes }

module.exports = { observeReview, latestReview, invalidateReview, reviewVersion }
