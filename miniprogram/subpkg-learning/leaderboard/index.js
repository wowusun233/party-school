const api = require('../../services/api')
const { avatarOf } = require('../../utils/demo-rank')

// 未设置头像时按性别给卡通默认头像（统一走 utils/demo-rank）
function avatarOfUser(e) {
  if (e && e.avatar_url) return e.avatar_url
  return avatarOf(e && e.gender)
}

Page({
  data: {
    loading: true,
    errMsg: '',
    board: 'user',        // user 个人榜 / org 支部榜
    orgEntries: [],
    myOrgRank: 0,
    myOrgName: '',
    myOrgPoints: 0,
    orgLoading: false,
    period: 'week',
    scope: 'all',
    entries: [],
    myRank: 0,
    myPoints: 0,
    myCompleted: 0,
    totalUsers: 0,
    stats: { today_minutes: 0, week_minutes: 0, total_minutes: 0, completed_count: 0, points: 0 },
    periods: [
      { k: 'week', n: '本周' },
      { k: 'month', n: '本月' },
      { k: 'all', n: '总榜' }
    ],
    scopes: [
      { k: 'all', n: '全部' },
      { k: 'org', n: '本组织' }
    ],
    showRules: false
  },

  onLoad() {
    this.loadAll()
  },

  onPullDownRefresh() {
    (this.data.board === 'org' ? this.loadOrgs() : this.loadAll()).then(() => wx.stopPullDownRefresh())
  },

  async loadAll() {
    const seq = this._seq = (this._seq || 0) + 1
    this.setData({ loading: true, errMsg: '' })
    try {
      const [lbRes, statsRes] = await Promise.all([
        api.getLeaderboard({ period: this.data.period, scope: this.data.scope, limit: 50 }),
        api.getMyStudyStats()
      ])
      if (seq !== this._seq) return
      const lb = (lbRes && (lbRes.data || lbRes)) || {}
      const st = (statsRes && (statsRes.data || statsRes)) || {}
      let entries = (lb.entries || []).map((e) => ({
        ...e,
        initial: (e.real_name || '学').slice(0, 1),
        avatarSrc: avatarOfUser(e)
      }))
      this.setData({
        entries,
        myRank: lb.my_rank || 0,
        myPoints: lb.my_points || 0,
        myCompleted: lb.my_completed || 0,
        totalUsers: lb.total_users || 0,
        stats: {
          today_minutes: st.today_minutes || 0,
          week_minutes: st.week_minutes || 0,
          total_minutes: st.total_minutes || 0,
          completed_count: st.completed_count || 0,
          points: st.points || 0
        },
        loading: false
      })
    } catch (e) {
      if (seq !== this._seq) return
      const msg = (e && (e.message || e.errMsg || e.msg)) || JSON.stringify(e)
      console.error('[排行榜] 加载失败', e)
      this.setData({ loading: false, entries: [], errMsg: String(msg).slice(0, 120) })
    }
  },

  onSwitchPeriod(e) {
    const p = e.currentTarget.dataset.period
    if (!p || p === this.data.period) return
    this.setData({ period: p })
    if (this.data.board === 'org') this.loadOrgs()
    else this.loadAll()
  },

  // 个人榜 / 支部榜 切换
  onSwitchBoard(e) {
    const b = e.currentTarget.dataset.board
    if (!b || b === this.data.board) return
    this.setData({ board: b })
    if (b === 'org') this.loadOrgs()
    else this.loadAll()
  },

  // 支部榜
  async loadOrgs() {
    const seq = this._seq = (this._seq || 0) + 1
    this.setData({ orgLoading: true, errMsg: '' })
    try {
      const res = await api.getOrgLeaderboard({ period: this.data.period, limit: 50 })
      if (seq !== this._seq) return
      const d = (res && (res.data || res)) || {}
      const entries = d.entries || []
      this.setData({
        orgEntries: entries,
        myOrgRank: d.my_org_rank || 0,
        myOrgName: d.my_org_name || '',
        myOrgPoints: d.my_org_points || 0,
        orgLoading: false
      })
    } catch (e) {
      if (seq !== this._seq) return
      const msg = (e && (e.message || e.errMsg || e.msg)) || JSON.stringify(e)
      console.error('[支部榜] 加载失败', e)
      this.setData({ orgLoading: false, errMsg: String(msg).slice(0, 120) })
    }
  },

  onSwitchScope(e) {
    const s = e.currentTarget.dataset.scope
    if (!s || s === this.data.scope) return
    this.setData({ scope: s })
    this.loadAll()
  },

  onToggleRules() {
    this.setData({ showRules: !this.data.showRules })
  }
})
