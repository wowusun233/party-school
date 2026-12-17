const api = require('./api')
const prefs = require('./recommendations')
const { CONTENT_TYPE_MAP } = require('../utils/constants')
const config = require('../config/index')

const tabs = [
  { key: 'all', label: '为你精选' }, { key: 'weak', label: '查漏补缺' },
  { key: 'continue', label: '继续学习' }, { key: 'consolidate', label: '巩固提升' },
  { key: 'explore', label: '拓展学习' }
]

function card(r) {
  let cover = r.cover_image_url || r.cover_url || r.thumbnail || ''
  if (/^\/uploads\//i.test(cover)) cover = config.apiBase.replace(/\/api\/v1\/?$/, '') + cover
  const progress = r.progress_percent == null ? null : Math.floor(r.progress_percent)
  const started = r.kind === 'continue' || progress > 0 && progress < 100
  const review = progress === 100 || r.kind === 'consolidate'
  return { ...r, coverUrl: cover, category: r.category_name || '综合学习',
    typeName: CONTENT_TYPE_MAP[r.content_type] || '图文',
    label: (tabs.find(t => t.key === r.kind) || tabs[0]).label,
    progress, progressText: review ? '已完成' : progress > 0 ? progress + '%' : started ? '学习中' : progress === 0 ? '未开始' : '暂无进度',
    durationText: require('./study').durationText(r),
    action: review ? '回顾内容' : r.task_state && r.task_state.code === 'overdue' ? '去补学' : started ? '继续学习' : '开始学习' }
}

function data(home = false) {
  return { recHome: home, tabs, kind: 'all', topic: '', hiddenId: 0, recommendations: [],
    recLoading: false, recError: false, recOffset: home ? 11 : 1 }
}

function active(page) {
  return page._recOwner === prefs.session().id
}

const methods = {
  watchRecommendations() {
    this.stopRecommendations()
    const owner = prefs.session().id
    if (owner !== this._recOwner) {
      this.setData({ recommendations: [], hiddenId: 0, recError: false, speakParts: [] })
      if (this._recOwner) this.setData({ kind: 'all', topic: '' })
    }
    this._recOwner = owner
    this._recOff = prefs.subscribe(() => {
      if (active(this) && (!this.data.recHome || this.data.careMode || this.data.feedTab === 'recs')) {
        this.loadRecommendations()
      }
    })
  },

  stopRecommendations() {
    if (this._recOff) this._recOff()
    this._recSeq = (this._recSeq || 0) + 1
  },

  showItems(items) {
    const recommendations = items.slice(0, this.data.recHome ? 3 : 5).map(card)
    const parts = [{ text: '为您推荐' + recommendations.length + '项学习内容。' }]
    recommendations.forEach(r => parts.push({ text: [r.label, r.title, r.typeName,
      r.category, r.progressText, r.durationText, r.reason].join('，') }))
    const patch = { recommendations, hiddenId: prefs.session().hiddenId, recLoading: false, recError: false }
    if (!this.data.recHome) patch.speakParts = parts
    else if (this.data.careMode) patch.speakParts = this.data.speakParts.slice(0, 10).concat(parts)
    this.setData(patch)
  },

  async loadRecommendations({ refresh = false, next = false, replaceId = 0 } = {}) {
    const seq = this._recSeq = (this._recSeq || 0) + 1
    const { kind, topic, recommendations } = this.data
    const session = prefs.session()
    if (this._recOwner && this._recOwner !== session.id) {
      this.setData({ recommendations: [], speakParts: this.data.recHome && this.data.careMode ? this.data.speakParts.slice(0, 10) : [] })
    }
    this._recOwner = session.id
    this.setData({ recLoading: true, recError: false, hiddenId: session.hiddenId })
    try {
      const list = next || replaceId
        ? await prefs.rotate(kind, topic, recommendations, replaceId)
        : await api.getRecommendations({ kind, topic, refresh })
      if (seq !== this._recSeq || !active(this)) return
      if (!list || prefs.session().revision !== session.revision) return this.loadRecommendations()
      this.showItems(list)
    } catch (_) {
      if (seq !== this._recSeq || !active(this)) return
      if (session.revision !== prefs.session().revision) return this.loadRecommendations()
      this.setData({ recLoading: false, recError: true })
    }
  },

  onHideItem(e) {
    if (!active(this)) return
    const id = Number(e.currentTarget.dataset.id)
    prefs.hide(id)
    this.showItems(this.data.recommendations.filter(r => r.content_id !== id))
    return this.loadRecommendations()
  },

  onUndo() {
    if (!active(this)) return
    prefs.undo(this.data.hiddenId)
    return this.loadRecommendations()
  },

  onNext() { return this.loadRecommendations({ next: true }) },
  onReplace(e) { return this.loadRecommendations({ replaceId: Number(e.currentTarget.dataset.id) }) },
  onStudy() { wx.switchTab({ url: '/pages/learning/learning' }) },
  onCoverError(e) {
    const index = this.data.recommendations.findIndex(r => r.content_id === Number(e.currentTarget.dataset.id))
    if (index >= 0) this.setData({ ['recommendations[' + index + '].coverUrl']: '' })
  },
  onContentTap(e) {
    if (!active(this)) return
    const rec = this.data.recommendations.find(r => r.content_id === Number(e.currentTarget.dataset.id))
    if (!rec) return
    const task = rec.task_id ? '&task_id=' + rec.task_id : ''
    wx.navigateTo({ url: '/subpkg-learning/content-detail/index?content_id=' + rec.content_id + task })
  },
  onReason(e) {
    const r = this.data.recommendations.find(item => item.content_id === Number(e.currentTarget.dataset.id))
    if (!r || !active(this)) return
    this.openRecommendationAssistant('为什么推荐我学习《' + r.title + '》？', [r])
  },
  onAskRec() {
    const items = this.data.recError || this.data.recLoading ? [] : this.data.recommendations.slice(0, 3)
    this.openRecommendationAssistant(items.length
      ? '根据这组推荐，帮我安排今天的学习内容。' : '帮我安排今天的学习内容。', items)
  },
  openRecommendationAssistant(question, items) {
    if (!active(this)) return
    const sheet = this.selectComponent(this.data.careMode ? '#careAiSheet' : '#aiFloat')
    if (!sheet) return
    const ids = items.map(r => r.content_id)
    const fallback = items.map((r, i) => {
      const facts = (r.evidence || [r.reason]).join('')
      const title = facts.includes(r.title) ? '' : '《' + r.title + '》'
      const time = r.durationText === '暂无时长信息' || facts.includes('分钟') ? '' : '（' + r.durationText + '）'
      return (items.length > 1 ? (i + 1) + '. ' : '') + title + time + (title ? '。' : '') + facts
    }).join('\n')
    sheet.openForRecommendations({ question, ids, fallback,
      legacy: items.some(r => r.legacy) })
  }
}

module.exports = { data, methods }
