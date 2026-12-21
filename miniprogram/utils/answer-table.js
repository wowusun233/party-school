// Keep the original reply intact for copying, speech and conversation history.
function answerTable(content) {
  const lines = (content || '').split('\n')
  const start = lines.findIndex(line => line === '考试及日期｜得分/满分｜结果' || line === '评估维度｜得分｜实际权重')
  if (start < 0) return null
  const headers = lines[start].split('｜')
  const exam = headers[0] === '考试及日期'
  const rows = []
  let i = start + 1
  for (; i < lines.length && lines[i].includes('｜'); i++) {
    const cells = lines[i].split('｜')
    if (cells.length !== 3) return null
    const [label, score, result] = cells
    const date = exam && label.match(/ (\d{4}-\d{2}-\d{2})$/)
    const parts = score.split('/')
    if (parts.length !== (exam ? 2 : 1)) return null
    const value = Number(parts[0])
    const max = exam ? Number(parts[1]) : 100
    const valid = parts[0].trim() && Number.isFinite(max) && max > 0 && value >= 0 && value <= max
    rows.push({ name: date ? label.slice(0, -11) : label, date: date ? date[1] : '',
      score, result, percent: valid ? Math.round(value / max * 1000) / 10 : null })
  }
  return rows.length ? { headers, rows, before: lines.slice(0, start).join('\n').trim(),
    after: lines.slice(i).join('\n').trim() } : null
}

module.exports = { answerTable }
