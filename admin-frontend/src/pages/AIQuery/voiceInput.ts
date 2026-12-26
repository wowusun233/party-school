// 只有完整的统计问句才纠正「进」。不从零碎预览猜测缺失的天数或指令。
function correctDays(text: string) {
  const match = text.match(/^([^进]*)进([1-9]\d?|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])天(.*)$/)
  if (!match) return text
  const [, prefix, days, metric] = match
  if (!/^请?(?:帮我)?(?:查看|看看|查询|查一下|统计|分析)?(?:全校|本支部|各支部)?最?$/.test(prefix)) return text
  if (!/^的?(?:全校|本支部|各支部)?的?(?:学习(?:情况|数据|时长|进度|完成率|人数)|(?:自主)?练习正确率|考试(?:情况|成绩|通过率))[？?。]?$/.test(metric)) return text
  return prefix + '近' + days + '天' + metric
}

// Vosk separates Chinese words with spaces. Convert spoken query quantities
// only where the analytics parser expects digits, leaving names untouched.
export function transcript(text: string) {
  const compact = correctDays(text.replace(/\s+/g, ''))
  const digit = (v: string) => '零一二三四五六七八九'.indexOf(v === '两' ? '二' : v)
  return compact.replace(/(?:[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])(?=(天|分钟|道题|篇文章|名))/g, (n, unit, index) => {
    const before = compact[index - 1]
    if (unit === '天' && before !== '近') return n
    if (unit === '名' && before !== '第' && before !== '前') return n
    if (/[零〇一二两三四五六七八九十百千万]/.test(before)) return n
    if (!n.includes('十')) return String(digit(n))
    const [tens, ones] = n.split('十')
    return String((tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0))
  })
}

// 用整帧的均方根显示音量。音量不代表人声，不用它判断识别结果。
export function inputLevel(samples: Float32Array) {
  if (!samples.length) return 0
  let power = 0
  for (const sample of samples) power += sample * sample
  return Math.min(100, Math.round(Math.sqrt(power / samples.length) * 1000))
}
