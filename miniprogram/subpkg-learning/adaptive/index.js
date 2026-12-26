const api = require('../../services/api')
const { invalidateReview } = require('../../services/review-signal')
const credentials = require('../../services/session-credentials')
const store = require('../../stores/userStore')
const care = require('../../utils/care-mode')
const { pathView, validDraft, quizView, resultView, ratings } = require('./model')

// 同一设备在不同账号或测试环境中切换时，草稿不可互相读取。只保存选项键和感受。
function draftKey(session) {
  if (!session || !Number.isSafeInteger(session.user_id) || !Number.isSafeInteger(session.id)) return ''
  return credentials.storageKey('adaptive:' + session.user_id + ':' + session.id)
}

function clearDraft(session) {
  const key = draftKey(session)
  if (key) {
    try { wx.removeStorageSync(key) } catch (_) {}
  }
}

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    view: null, loading: true, busy: false, error: '', counts: [1, 3, 5, 10, 20], count: 5, countIndex: 2,
    draftWarning: false, detailsOpen: false, ratings, speakParts: [], speakIndex: -1
  },

  onLoad() {
    this._owner = store.generation
  },

  onShow() {
    care.applyCare(this)
    if (this._owner !== store.generation || !credentials.getAccess()) {
      this._request = this._session = this._path = this._draft = null
      this.setData({ view: null, speakParts: [], busy: false })
      if (!credentials.getAccess()) wx.redirectTo({ url: '/pages/login/index' })
      else wx.switchTab({ url: '/pages/learning/learning' })
      return
    }
    return this.load()
  },

  onPullDownRefresh() {
    return this.load().finally(() => wx.stopPullDownRefresh())
  },

  onUnload() { this._request = null },

  ready(mode) {
    return this._owner === store.generation && !this.data.busy && !this.data.loading &&
      this.data.view && this.data.view.mode === mode
  },

  render({ speech, ...view }, top = false) {
    this.setData({ view, busy: false, loading: false, detailsOpen: false, error: '',
      speakParts: speech.map(text => ({ text })), speakIndex: -1 })
    if (top) wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },

  onToggleDetails() {
    if (this.data.view && this.ready(this.data.view.mode)) {
      this.setData({ detailsOpen: !this.data.detailsOpen })
    }
  },

  async load() {
    if (this.data.busy || this._owner !== store.generation) return
    if (this._session) return this.openSession(this._session.id)
    const request = this._request = {}
    this.setData({ view: null, loading: true, error: '', speakParts: [] })
    try {
      const path = await api.getAdaptivePath()
      if (this._request !== request || this._owner !== store.generation) return
      this._path = path
      this.showTopic(this._focus)
    } catch (e) {
      if (this._request === request && this._owner === store.generation) {
        if (e.statusCode === 403) return this.unavailable()
        this.setData({ loading: false, error: e.message || '暂时无法获取学习路径，请重试。' })
      }
    }
  },

  unavailable() {
    this._session = this._draft = this._path = null
    const message = '学员和支部书记可在这里查看个人学习路径。管理员请到管理后台查看知识点关联和学习情况。'
    this.render({ mode: 'blocked', message, speech: [message] })
  },

  showTopic(id) {
    const view = pathView(this._path, id)
    this._focus = view.topic && view.topic.id
    this.render(view)
  },

  onTopic(e) {
    if (!this.ready('path')) return
    const id = e.currentTarget.dataset.id
    const topic = id ? this._path.topics.find(t => t.id === id) : this._path.topics[Number(e.detail.value)]
    if (!topic) return
    this.showTopic(topic.id)
    wx.pageScrollTo({ selector: '#topic-detail', duration: 0 })
  },

  onCount(e) {
    const countIndex = Number(e.detail.value)
    const count = this.data.counts[countIndex]
    if (count && this.ready('path')) this.setData({ count, countIndex })
  },

  onPractice(e) {
    if (!this.ready('path')) return
    const { view, count } = this.data
    if (view.active) return this.openSession(view.active)
    const mode = e.currentTarget.dataset.mode
    if (!view.available || (mode === 'due' && !view.dueReady)) return
    const body = { mode, count }
    if (mode === 'topic') body.topic_id = this._focus
    return this.openSession(null, body)
  },

  async openSession(id, params) {
    const request = this._request = {}
    this.setData({ busy: true, starting: params ? params.mode : 'resume', error: '' })
    try {
      const session = id ? await api.getAdaptivePractice(id) : await api.startAdaptivePractice(params)
      if (this._request !== request || this._owner !== store.generation) return
      // 交卷超时后，可能直到重读才知道服务端已完成结算。
      if (session.completed && !(this._session && this._session.completed)) invalidateReview()
      this.showSession(session)
    } catch (e) {
      if (this._request !== request || this._owner !== store.generation) return
      this.problem(e)
    }
  },

  problem(e) {
    if (e.statusCode === 403) return this.unavailable()
    const stale = [404, 409].includes(e.statusCode)
    if (stale) {
      clearDraft(this._session)
      this._session = this._draft = null
    }
    this.setData({ busy: false, loading: false, view: null, speakParts: [],
      error: stale ? '练习内容或访问范围已变化，请刷新学习路径。'
        : e.message || '尚未确认练习进度，请重新同步。' })
  },

  showSession(session) {
    const same = this._session && this._session.id === session.id
    this._session = session
    if (session.completed) {
      clearDraft(session)
      this._draft = null
      this.render(resultView(session, this._path), true)
      return
    }
    let cached = same ? this._draft : null
    const key = draftKey(session)
    if (!cached && key) {
      try { cached = wx.getStorageSync(key) } catch (_) {}
    }
    this._draft = validDraft(session, cached || {})
    const next = session.items.findIndex(q => !this._draft.answers[q.id])
    this._index = next < 0 ? session.items.length - 1 : next
    this.setData({ draftWarning: !key })
    this.render(quizView(session, this._draft, this._index), true)
  },

  saveDraft() {
    const key = draftKey(this._session)
    if (key) {
      try { wx.setStorageSync(key, this._draft) } catch (_) { this.setData({ draftWarning: true }) }
    }
    const { choices, steps, remaining, rating, answered } = quizView(this._session, this._draft, this._index)
    this.setData({ 'view.choices': choices, 'view.steps': steps, 'view.remaining': remaining,
      'view.rating': rating, 'view.answered': answered })
  },

  onPick(e) {
    if (!this.ready('quiz')) return
    const { choices, multi } = this.data.view
    const index = Number(e.currentTarget.dataset.index)
    if (!choices[index]) return
    const id = this._session.items[this._index].id
    const answer = multi ? choices.filter((o, i) => i === index ? !o.selected : o.selected)
      .map(o => o.key).join(',') : choices[index].key
    if (answer === this._draft.answers[id]) return
    if (answer) this._draft.answers[id] = answer
    else delete this._draft.answers[id]
    delete this._draft.ratings[id]
    this.saveDraft()
  },

  onRate(e) {
    if (!this.ready('quiz') || !this.data.view.answered) return
    const id = this._session.items[this._index].id
    const rating = Number(e.currentTarget.dataset.rating)
    if (!ratings[rating - 1]) return
    if (this._draft.ratings[id] === rating) delete this._draft.ratings[id]
    else this._draft.ratings[id] = rating
    this.saveDraft()
  },

  onStep(e) {
    if (!this.ready('quiz')) return
    const index = Number(e.currentTarget.dataset.index)
    if (this._session.items[index]) {
      this._index = index
      this.render(quizView(this._session, this._draft, index), true)
    }
  },

  async onSubmit() {
    if (!this.ready('quiz')) return
    const body = validDraft(this._session, this._draft)
    if (Object.keys(body.answers).length !== this._session.items.length) return
    const request = this._request = {}
    const current = () => this._owner === store.generation && this._request === request
    this.setData({ busy: true })
    try {
      const confirm = await new Promise(resolve => wx.showModal({
        title: '交卷并查看练习结果？', content: '交卷后不能再改答案。系统会更新掌握情况和下次复习时间。',
        confirmText: '确认交卷', cancelText: '再检查', success: r => resolve(r.confirm), fail: () => resolve(false)
      }))
      if (!current()) return
      if (!confirm) { this.setData({ busy: false }); return }
      const session = await api.submitAdaptivePractice(this._session.id, body)
      if (current()) this.showSession(session)
    } catch (e) {
      // 网络中断时服务端可能已经结算。下次只读取同一份练习，避免重复提交。
      if (current()) this.problem(e)
    }
  },

  onReturn(e) {
    if (!this.ready('result')) return
    this._focus = e.currentTarget.dataset.id || this._focus
    this._session = null
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    return this.load()
  }
})
