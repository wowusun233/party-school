const { request } = require('../../services/request')
const credentials = require('../../services/session-credentials')
const store = require('../../stores/userStore')
const care = require('../../utils/care-mode')
const model = require('./model')

const tabs = ['学习', '学员', '考试', '知识点']
const size = 10
const initial = {
  scope: null, choosing: false, tab: 0, section: 0, page: 1, pages: 1, rows: [], groups: [],
  search: '', keyword: '', person: false, summary: null, empty: '', loading: true, error: '',
  speakParts: [], speakIndex: -1
}
// 每次切换统计范围都重新取数。即使先后两次网址相同，也不复用上次未完成的请求。
let sequence = 0
function read(url, data, ticket) {
  return request({ method: 'GET', url, data, quiet: true, scope: 'branch:' + ticket })
}

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: { tabs, ...initial },

  onLoad() { this._owner = store.generation },
  onShow() {
    care.applyCare(this)
    return this.refresh()
  },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()) },
  onHide() { this.clear() },
  onUnload() { this.invalidate() },

  invalidate() {
    this._ticket = null
    this._scopes = this._sheet = this._profile = null
    this._studentPage = 1
  },
  clear(error = '') {
    this.invalidate()
    this.setData({ ...initial, error, loading: false })
  },
  current(ticket) {
    if (!ticket || ticket !== this._ticket) return false
    const u = store.data.userInfo, p = this._profile
    if (this._owner !== store.generation || !credentials.getAccess() ||
        (u && p && (u.id !== p.id || u.role !== p.role || u.org_id !== p.org_id || u.status !== p.status))) {
      this.clear('登录信息已变化，请返回“我的”重新进入。')
      return false
    }
    return true
  },
  async refresh() {
    this.invalidate()
    this.setData({ ...initial })
    const ticket = this._ticket = ++sequence
    if (!this.current(ticket)) return
    try {
      const user = await read('/auth/me', undefined, ticket)
      if (!this.current(ticket)) return
      if (!user || !model.validId(user.id) || user.role !== 'branch_secretary' || user.status !== 'active') {
        return this.clear('仅支部书记可查看。请返回“我的”核对登录账号。')
      }
      if (!model.validId(user.org_id)) return this.clear('账号尚未关联组织，请联系管理员。')
      this._profile = { id: user.id, role: user.role, org_id: user.org_id, status: user.status }
      if (!this.current(ticket)) return
      const scope = await read('/statistics/scope', undefined, ticket)
      if (!this.current(ticket)) return
      this._scopes = model.scopes(scope, user.org_id)
      if (!this._scopes.length) return this.clear('没有可查看的组织。请刷新或联系管理员。')
      this.setData({ scope: this._scopes[0] })
      return this.load()
    } catch (e) { this.failed(e, ticket) }
  },

  failed(error, ticket) {
    if (!this.current(ticket)) return
    if ([401, 403, 404].includes(error.statusCode)) {
      return this.clear('查看范围或学员信息已变化，请重新获取统计范围。')
    }
    this.setData({ loading: false, error: '未能获取统计数据，请检查网络后重试。' })
  },

  async load(studentId) {
    if (!this._scopes || !this.current(this._ticket)) return
    const { tab, scope, keyword } = this.data
    const selected = this._scopes.find(s => s.id === scope.id)
    if (!selected) return this.clear('请重新选择统计范围。')
    const ticket = this._ticket = ++sequence
    const params = selected.id == null ? {} : { org_id: selected.id }
    const get = (name, extra) => read('/statistics/' + name, { ...params, ...extra }, ticket)
    this._sheet = null
    this.setData({ loading: true, choosing: false, error: '', person: !!studentId, summary: null,
      rows: [], groups: [], section: 0, page: 1, pages: 1, speakParts: [], speakIndex: -1 })
    try {
      let sheet
      if (tab === 1) {
        if (studentId) {
          const result = await get('students/' + studentId)
          if (!this.current(ticket)) return
          if (!result.student || result.student.user_id !== studentId) return this.clear('请重新获取学员列表。')
          sheet = model.detail(result)
        } else {
          const data = await get('students', { page: this._studentPage, size, ...(keyword ? { keyword } : {}) })
          if (!this.current(ticket)) return
          const last = Math.max(1, Math.ceil(data.total / size))
          if (this._studentPage > last) {
            this._studentPage = last
            return this.load()
          }
          sheet = model.students(data)
        }
      } else if (tab === 3) {
        const data = await get('knowledge')
        if (!this.current(ticket)) return
        sheet = model.knowledge(data)
      } else {
        const [overview, stats] = await Promise.all([get('overview'), get(tab === 0 ? 'learning' : 'exams')])
        if (!this.current(ticket)) return
        const allowed = new Set(selected.id ? [selected.id] : this._scopes.slice(1).map(s => s.id))
        sheet = tab === 0 ? model.learning(overview, stats, allowed) : model.exams(overview, stats)
      }
      this._sheet = sheet
      this.showSection(0, tab === 1 && !studentId ? this._studentPage : 1)
    } catch (e) { this.failed(e, ticket) }
  },

  showSection(index, page) {
    if (!this._sheet || !this.current(this._ticket)) return
    const { sections, total, ...summary } = this._sheet
    const part = sections[index]
    if (!part) return
    const { scope, tab, person } = this.data
    const remote = tab === 1 && !person
    const count = remote ? total : part.rows.length
    const groups = sections.map(s => s.label)
    // 语音只播报统计摘要和导航，不把学员身份、成绩明细或搜索词传给语音服务。
    const info = person ? '学员详情。可查看学习记录、正式考试和练习。'
      : tabs[tab] + '统计。' + summary.metrics.map(m => m.label + m.value).join('。') + '。' + summary.note
    const rows = remote ? part.rows : part.rows.slice((page - 1) * size, page * size)
    this.setData({
      summary, groups, section: index, loading: false, empty: part.empty, error: '', page,
      pages: Math.max(1, Math.ceil(count / size)),
      rows: rows.map((row, key) => ({ ...row, key })),
      speakParts: [{ text: scope.label + '。' + info }, { text: part.label + '，共 ' + count + ' 条。' }],
      speakIndex: -1
    })
  },

  onTab(e) {
    const tab = Number(e.currentTarget.dataset.index)
    if (!tabs[tab] || !this._scopes || !this.current(this._ticket)) return
    this._studentPage = 1
    this.setData({ tab, search: '', keyword: '' })
    return this.load()
  },
  onChoose() {
    if (!this._scopes || !this.current(this._ticket)) return
    this._ticket = ++sequence
    this._sheet = null
    this.setData({ choosing: true, person: false, error: '', loading: false, summary: null,
      search: '', keyword: '', rows: [], groups: [], speakParts: [], speakIndex: -1 })
    this.showScopes(1)
  },
  showScopes(page) {
    const keyword = this.data.keyword
    const subset = this._scopes.filter(s => !keyword || s.name.includes(keyword) || String(s.id) === keyword)
    this.setData({ page, pages: Math.max(1, Math.ceil(subset.length / size)),
      rows: subset.slice((page - 1) * size, page * size).map(s => ({ ...s, key: s.id || 'all' })) })
  },
  onScope(e) {
    if (!this._scopes || !this.current(this._ticket)) return
    const index = Number(e.currentTarget.dataset.index)
    let scope = this.data.scope
    if (Number.isInteger(index)) {
      const row = this.data.rows[index]
      if (!row) return
      const id = this.data.choosing ? row.id : row.orgId
      if (id === undefined) return
      scope = this._scopes.find(s => s.id === id)
      if (!scope) return
    }
    this._studentPage = 1
    this.setData({ scope, search: '', keyword: '' })
    return this.load()
  },
  onInput(e) {
    if (this._scopes && this.current(this._ticket)) this.setData({ search: e.detail.value.slice(0, 50) })
  },
  onSearch(e) {
    if (!this._scopes || !this.current(this._ticket)) return
    const keyword = e.currentTarget.dataset.clear ? '' : this.data.search.trim()
    this.setData({ search: keyword, keyword })
    if (this.data.choosing) return this.showScopes(1)
    this._studentPage = 1
    return this.load()
  },
  onSection(e) { this.showSection(Number(e.currentTarget.dataset.index), 1) },
  onPage(e) {
    if (!this._scopes || !this.current(this._ticket)) return
    const page = this.data.page + Number(e.currentTarget.dataset.step)
    if (!Number.isInteger(page) || page < 1 || page > this.data.pages) return
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    if (this.data.choosing) return this.showScopes(page)
    if (this.data.tab === 1 && !this.data.person) {
      this._studentPage = page
      return this.load()
    }
    this.showSection(this.data.section, page)
  },
  onStudent(e) {
    if (this.data.tab !== 1 || this.data.choosing || this.data.person) return
    const row = this.data.rows[Number(e.currentTarget.dataset.index)]
    if (!row || !model.validId(row.studentId)) return
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    return this.load(row.studentId)
  },
  onBack() { return this.load() }
})
