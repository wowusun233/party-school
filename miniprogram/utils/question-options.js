// 新版判断题可只保存“正确/错误”，自主练习接口返回字典，考试和复习接口返回数组。
function questionOptions(q) {
  const raw = q.options || q.choices || []
  const options = Array.isArray(raw) ? raw : Object.keys(raw).map(key => ({ key, text: raw[key] }))
  if (!options.length && (q.question_type || q.type) === 'true_false') {
    return ['正确', '错误'].map(key => ({ key, text: key }))
  }
  return options.map(o => typeof o === 'string' ? { key: o, text: o } :
    { ...o, key: String(o.key ?? o.value ?? '') })
}

// 只用于核对及回显，与服务端 _compare_answer 的多选分隔符、判断题含义保持一致。
function answerKeys(answer, type, options) {
  const raw = String(answer ?? '').trim()
  if (!raw) return []
  if (type === 'multi_choice' || type === 'multi') {
    const parts = /[,，]/.test(raw) ? raw.split(/[,，]/) : Array.from(raw)
    return [...new Set(parts.map(k => k.trim()).filter(Boolean))]
  }
  if (type === 'true_false') {
    const meaning = value => {
      const key = value.trim().toUpperCase()
      const opt = options.find(o => o.key === key)
      const text = opt ? String(opt.text).trim() : key
      if (text === 'A' || text === '对') return '正确'
      if (text === 'B' || text === '错') return '错误'
      return text
    }
    const expected = meaning(raw)
    return options.filter(o => meaning(o.key) === expected).map(o => o.key)
  }
  const match = options.find(o => o.key.toLowerCase() === raw.toLowerCase())
  return [match ? match.key : raw]
}

module.exports = { questionOptions, answerKeys }
