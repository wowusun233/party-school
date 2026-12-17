// 只传给本次打开的助教，不把题目和评估数据写入 URL。
function askTutor(prompt) {
  wx.navigateTo({
    url: '/subpkg-ai/agent/index',
    success: res => res.eventChannel.emit('studyPrompt', prompt)
  })
}

function related(topic) {
  const query = topic ? '?kind=weak&topic=' + encodeURIComponent(topic) : ''
  wx.navigateTo({ url: '/subpkg-ai/recommendations/index' + query })
}

function beijingTime(value) {
  if (!value) return ''
  const iso = String(value).replace(' ', 'T')
  const t = Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + 'Z')
  if (!Number.isFinite(t)) return String(value).slice(0, 16)
  return new Date(t + 28800000).toISOString().slice(0, 16).replace('T', ' ')
}

module.exports = { askTutor, related, beijingTime }
