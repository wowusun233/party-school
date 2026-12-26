const api = require('../../services/api')
const credentials = require('../../services/session-credentials')
const store = require('../../stores/userStore')
const careMode = require('../../utils/care-mode')
const { beijingTime } = require('../../utils/study-links')

const status = {
  due: ['复测已到期', '去复测'],
  pending: ['待补学', '对照新旧条款'],
  waiting: ['等待复测', '查看初测结果'],
  completed: ['已完成', '查看记录']
}

function activeSession(card) {
  const session = card.retest || card.session
  return session && !session.completed ? session : null
}

function schedule(card) {
  if (card.status !== 'waiting') return ''
  return card.due_at ? '第 7 天复测将于 ' + beijingTime(card.due_at) + ' 开放（北京时间）' : '请在 7 天后回来复测'
}

function overview(cards) {
  const rows = cards.map(card => {
    const active = activeSession(card)
    const [label, action] = status[card.status]
    const progress = active && active.items.filter(q => q.answer != null).length
    return {
      id: card.id, title: [card.title, card.new_label || card.old_label].filter(Boolean).join(' · '),
      date: card.effective_date, schedule: schedule(card),
      label: active ? '已答 ' + progress + ' / ' + active.total + ' 题' : label,
      action: active ? '继续作答' : action,
      priority: active ? 0 : { due: 1, pending: 2, waiting: 3, completed: 4 }[card.status]
    }
  }).sort((a, b) => a.priority - b.priority)
  const count = key => cards.filter(c => c.status === key).length
  const summary = ['待补学 ' + count('pending') + ' 项', '可复测 ' + count('due') + ' 项',
    '等待复测 ' + count('waiting') + ' 项', '已完成 ' + count('completed') + ' 项']
  return {
    mode: 'list', rows, summary,
    speech: [rows.length ? '修订补学。' + summary.join('，') : '暂无需要补学的修订条款。',
      ...rows.map(r => [r.title, r.label, r.schedule, r.action].filter(Boolean).join('。'))]
  }
}

function feedback(session, label) {
  const result = session.result
  const findings = []
  if (result.paraphrase != null) findings.push('基题与改写题' + (result.paraphrase ? '均答对' : '未全部答对'))
  if (result.condition != null) findings.push('基题与条件变化题' + (result.condition ? '均答对' : '未全部答对'))
  const outcome = result.passed ? '通过' : '需巩固'
  const summary = label + ' · ' + outcome + '（答对 ' + session.items.filter(q => q.is_correct).length +
    ' / ' + session.total + ' 题）'
  const roles = { base: '基题', paraphrase: '改写题', condition: '条件变化题', retest: '复测题' }
  const items = session.items.map(q => ({ ...q, roleLabel: roles[q.role] || '' }))
  return { id: session.id, summary, findings, advice: result.advice, items }
}

// 只强调共同前缀与后缀之间的改动，不改写原文。整组数字一起标出，避免把 3 → 30 只标成 0。
function compareVersions(card) {
  const tokens = value => (value || '').match(/[0-9０-９一二三四五六七八九十百千万亿零〇]+|[\s\S]/gu) || []
  const before = tokens(card.old_text)
  const after = tokens(card.new_text)
  const min = Math.min(before.length, after.length)
  let start = 0, end = 0
  while (start < min && before[start] === after[start]) start++
  while (start + end < min && before[before.length - end - 1] === after[after.length - end - 1]) end++
  return [before, after].map((text, i) => ({
    label: [i ? '修订后' : '修订前', i ? card.new_label : card.old_label].filter(Boolean).join(' · '),
    prefix: text.slice(0, start).join(''),
    change: text.slice(start, text.length - end).join(''),
    suffix: text.slice(text.length - end).join(''),
    empty: text.length ? '' : i ? '新版无此条款' : '原文无此条款'
  }))
}

function detail(card) {
  const title = card.title
  const active = activeSession(card)
  if (active) {
    // 仅投影当前一题。即使接口返回额外字段，也不提前展示或播报反馈。
    const question = active.items.find(q => q.answer == null)
    const current = active.total - active.items.filter(q => q.answer == null).length + 1
    const heading = (card.retest ? '第 7 天复测' : '迁移诊断') + ' · 第 ' + current + ' / ' + active.total + ' 题'
    const action = current < active.total ? '确认并继续' : card.retest ? '提交复测' : '提交本组'
    return {
      mode: 'quiz', title, heading, action, stem: question.stem,
      sessionId: active.id, index: question.index, current, total: active.total,
      speech: [heading + '。' + question.stem, '请选择正确或错误，再点' + action + '。确认后不能修改。']
    }
  }
  // 复测前隐藏原题、旧反馈和条款，避免临场暗示。是否到期以服务端为准。
  if (card.status === 'due') {
    const text = '请根据记忆独立判断 1 道新题。提交后可以回看条款和两次作答。'
    return { mode: 'due', title, text, speech: [title + '。第 7 天复测。' + text + '点击开始复测。'] }
  }
  const results = []
  if (card.retest && card.retest.completed) results.push(feedback(card.retest, '第 7 天复测'))
  if (card.session && card.session.completed) results.push(feedback(card.session, '迁移诊断'))
  const versions = compareVersions(card)
  const when = schedule(card)
  const speech = [title + '。' + card.effective_date + ' 生效。' + when]
  for (const row of results) {
    speech.push([row.summary, ...row.findings, row.advice].filter(Boolean).join('。'))
    row.items.forEach(q => speech.push((q.roleLabel ? q.roleLabel + '。' : '') + q.stem + '。你的判断是' + q.answer +
      '，参考答案是' + q.correct_answer + '。' + (q.analysis || '')))
  }
  versions.forEach(v => speech.push(v.label + '。' + v.prefix + v.change + v.suffix + v.empty))
  if (!results.length) speech.push('阅读后点击开始迁移诊断。共三道判断题，答完再看解析。')
  if (results.length) speech.push('点击查看我的学习路径，了解本次补学后的知识点掌握情况。')
  return { mode: results.length ? 'result' : 'study', title, source: card.source, date: card.effective_date,
    schedule: when, versions, results, speech }
}

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    view: null, loading: true, saving: false, error: '', selected: '',
    choices: ['正确', '错误'], speakParts: [], speakIndex: -1
  },

  onLoad(options) {
    this._id = Number(options && options.id) || 0
  },

  onShow() {
    careMode.applyCare(this)
    if (!credentials.getAccess()) {
      this.setData({ view: null, speakParts: [], selected: '' })
      wx.redirectTo({ url: '/pages/login/index' })
      return
    }
    return this.load()
  },

  onPullDownRefresh() {
    return this.load().finally(() => wx.stopPullDownRefresh())
  },

  onUnload() { this._request = null },

  showView(view) {
    const { speech, ...visible } = view
    this.setData({
      view: visible, loading: false, saving: false, error: '', selected: '',
      speakParts: speech.map(text => ({ text })), speakIndex: -1
    })
  },

  async load() {
    if (this.data.saving && this._owner === store.generation) return
    const owner = this._owner = store.generation
    const request = this._request = {}
    const current = () => request === this._request && owner === store.generation
    this.setData({ view: null, loading: true, saving: false, error: '', selected: '', speakParts: [] })
    try {
      const cards = await api.getRevisionCards()
      if (!current()) return
      const card = cards.find(c => c.id === this._id)
      if (this._id && !card) throw new Error('该补学任务已更新，请返回列表查看。')
      this.showView(card ? detail(card) : overview(cards))
    } catch (err) {
      if (current()) this.setData({ loading: false, error: err.message || '暂时无法读取补学进度，请重新加载。' })
    }
  },

  onPath() {
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    if (previous && previous.route === 'subpkg-learning/adaptive/index') return wx.navigateBack()
    wx.redirectTo({ url: '/subpkg-learning/adaptive/index?assignment=' + this._id })
  },

  onBackToList() {
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    if (previous && previous.route === 'subpkg-learning/revisions/index') wx.navigateBack()
    else wx.redirectTo({ url: '/subpkg-learning/revisions/index' })
  },

  onPick(e) {
    if (this.data.saving) return
    const selected = e.currentTarget.dataset.answer
    if (this.data.choices.includes(selected)) this.setData({ selected })
  },

  async onConfirm() {
    const { view, selected, saving } = this.data
    if (saving || !view || this._owner !== store.generation) return
    if (view.mode === 'quiz' ? !selected : !['study', 'due'].includes(view.mode)) return
    const request = this._request = {}
    const current = () => request === this._request && this._owner === store.generation
    this.setData({ saving: true })
    try {
      const card = view.mode === 'quiz'
        ? await api.answerRevision(this._id, { session_id: view.sessionId, index: view.index, answer: selected })
        : await api.startRevision(this._id)
      if (!current()) return
      this.showView(detail(card))
      wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    } catch (err) {
      if (!current()) return
      // 网络中断时，服务器可能已经保存。先同步进度，不能把旧答案重放到下一题。
      this.setData({ view: null, selected: '', saving: false, speakParts: [],
        error: err.statusCode === 409 ? '作答进度已变化，请同步最新进度。' : '未能确认保存结果，请同步进度后继续。' })
    }
  }
})
