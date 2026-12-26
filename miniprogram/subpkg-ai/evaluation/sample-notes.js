// 对应 learning_metrics.evaluate 第 2 版口径，仅用于展开说明，不重新判分。
const activity = { label: '活跃', minimum: 3, unit: '天',
  note: '有学习时长、学完内容或完成今日复习都算活跃，同一天只算一次。只做普通练习不增加活跃天数。' }
const rules = {
  学习投入度: activity,
  学习持续性: activity,
  知识掌握度: { label: '普通练习和原题微测首答共', minimum: 5, unit: '题',
    note: '同一题在每类中只计首次，答错也算。学习路径中的个性化练习不计入此项。' },
  任务完成度: { label: '本期纳入评估的任务共', minimum: 3, unit: '项' },
  考试表现力: { label: '有效正式考试共', minimum: 3, unit: '场', note: '同一场考试多次作答只计一次。' },
  综合素养: { label: '练习领域、已学完的内容分类、变式题和高难练习首答共', minimum: 3, unit: '项' }
}

function sampleNotes(evidence) {
  const ev = evidence || {}
  const rows = []
  if (ev.version !== 2) return rows
  for (const { name, count, status, weight, score } of ev.details || []) {
    if (!(weight > 0)) continue
    const rule = rules[name]
    if (!rule || !Number.isInteger(count) || count < 0 || count >= rule.minimum) continue
    if (score == null ? status !== '暂无数据' : status !== '样本不足') continue
    const { label, minimum, unit, note } = rule
    const text = label + ' ' + count + ' ' + unit + '，参考标准为 ' + minimum + ' ' + unit +
      (score == null ? '。本期未计分。' : '，还差 ' + (minimum - count) + ' ' + unit + '。') + (note || '')
    // 活跃天数同时用于投入度和持续性，差额只列一次。
    const shared = rows.find(row => row.text === text)
    if (shared) shared.name += '、' + name
    else rows.push({name, text})
  }
  return rows
}

function organizationNote(ev) {
  const note = ev && ev.organization_note
  if (!note || !note.includes('可比较样本不足')) return note
  const count = ev.comparable_count
  const people = Number.isInteger(count) && count >= 0 ? '本期可比较的有 ' + count + ' 人。' : ''
  return note.replace(/可比较样本不足(?:，暂不展示评估排名)?。?/,
    '暂不展示组织排名。' + people + '同组织同期至少要有 2 人（含本人）按相同标准计分才能排名。可比较人数不影响个人综合分。')
}

module.exports = { sampleNotes, organizationNote }
