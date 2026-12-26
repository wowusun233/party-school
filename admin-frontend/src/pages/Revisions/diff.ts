/** Keep the source intact. Each run is rendered as plain text, including pasted HTML. */
export interface Run { text: string; changed: boolean }

export function compareText(before: string, after: string): [Run[], Run[]] {
  const left: Run[] = [], right: Run[] = []
  function append(runs: Run[], text: string, changed: boolean) {
    if (!text) return
    const last = runs[runs.length - 1]
    if (last?.changed === changed) last.text += text
    else runs.push({ text, changed })
  }

  // Work in code points so the two halves of a supplementary character stay together.
  const a = Array.from(before), b = Array.from(after)
  let start = 0, endA = a.length, endB = b.length
  while (start < endA && start < endB && a[start] === b[start]) start++
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const m = endA - start, n = endB - start
  for (const side of [left, right]) append(side, a.slice(0, start).join(''), false)
  if (!m || !n || m * n > 250_000) {
    // Very long clauses use a single highlighted span to bound memory and rendering time.
    append(left, a.slice(start, endA).join(''), true)
    append(right, b.slice(start, endB).join(''), true)
  } else {
    const lengths = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1))
    for (let i = m - 1; i >= 0; --i) {
      for (let j = n - 1; j >= 0; --j) {
        lengths[i][j] = a[start + i] === b[start + j]
          ? 1 + lengths[i + 1][j + 1]
          : Math.max(lengths[i][j + 1], lengths[i + 1][j])
      }
    }
    let i = 0, j = 0
    while (i < m || j < n) {
      if (i < m && j < n && a[start + i] === b[start + j]) {
        append(left, a[start + i++], false)
        append(right, b[start + j++], false)
      } else if (i < m && (j === n || lengths[i + 1][j] >= lengths[i][j + 1])) {
        append(left, a[start + i++], true)
      } else {
        append(right, b[start + j++], true)
      }
    }
  }
  for (const side of [left, right]) append(side, a.slice(endA).join(''), false)
  return [left, right]
}

export function choiceKeys(answer: string | string[], type: string) {
  if (Array.isArray(answer)) return answer
  if (type !== 'multi_choice') return answer ? [answer] : []
  return answer?.replace(/[,，\s]/g, '').split('') ?? []
}

export function quizProblem(group: { stem: string; answer: string; analysis: string }[]) {
  if (group.length !== 4 || group.some(q => !q.stem.trim() || !q.analysis.trim())) return '请补全四道题的题干和解析。'
  if (new Set(group.map(q => q.stem.trim())).size < 4) return '四道题的题干不能重复。'
  if (group[0].answer !== group[1].answer || group[0].answer === group[2].answer)
    return '前两道题的答案应相同，改变条件后的第三题答案应与前两题相反。'
}
