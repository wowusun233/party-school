const { taskView } = require("./study")
const api = require('./api')
const store = require('../stores/userStore')

// 接口按创建时间分页，需要跨页比较截止日。只合并同一账号并发中的读取。
let active
async function collect(generation) {
  const tasks = []
  for (let page = 1; ; page++) {
    const res = await api.getMyTasks({ page, page_size: 100 })
    if (generation !== store.generation) throw new Error('账号已切换')
    tasks.push(...res.items.map(t => taskView(t)).filter(t => t.state.can_study))
    if (!res.items.length || !(page < res.total_pages)) break
  }
  const deadline = t => Date.parse(t.end_date || '') || Infinity
  const priority = t => !t.is_mandatory ? 3 : ['today','soon'].includes(t.state.code) ? 0 : t.state.code === 'overdue' ? 1 : 2
  return tasks.sort((a, b) => priority(a) - priority(b) || deadline(a) - deadline(b) || a.id - b.id).slice(0, 5)
}

function loadPlan() {
  const generation = store.generation
  if (!active || active.generation !== generation) {
    const promise = collect(generation).finally(() => {
      if (active.promise === promise) active = null
    })
    active = { generation, promise }
  }
  return active.promise
}

function describePlan(tasks) {
  if (!tasks.length) return '目前没有待完成的学习任务。'
  return '建议按以下顺序学习：\n' + tasks.map((t, i) =>
    (i + 1) + '. ' + t.title + '（' + t.state.label + (t.time ? '，' + t.time : '') + '，' + (t.end_date ? '截止 ' + t.end_date.slice(0, 10) : '无截止日期') +
    '，已完成 ' + (t.my_progress_percent || 0) + '%）'
  ).join('\n')
}

module.exports = { loadPlan, describePlan }
