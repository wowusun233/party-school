const credentials = require('../../services/session-credentials')
const api = require('../../services/api')
const userStore = require('../../stores/userStore')
const { ROLE_MAP } = require('../../utils/constants')
const careModeUtil = require('../../utils/care-mode')
const speak = require('../../utils/speak-text')
const config = require('../../config/index')

function resolveUrl(path) {
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) return path
  if (/^\/uploads\//i.test(path)) {
    return config.apiBase.replace(/\/api\/v1\/?$/, '') + path
  }
  return path
}

// 未设置头像时按性别给卡通默认头像
function defaultAvatar(gender) {
  return gender === 'female' ? '/images/avatars/girl.png' : '/images/avatars/boy.png'
}

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    avatarSrc: '/images/avatars/boy.png',
    userInfo: null, canViewBranch: false,
    roleName: '',
    careBtnTop: 26,     // 「关怀模式」按钮的纵向位置(px),按导航栏实际高度算
    // ── 关怀模式 ──
    careName: '',
    careOrg: '',
    careStats: { minutes: 0, tests: 0, avgScore: null },
    speakParts: [],
    speakIndex: -1,
    speakText: '',
    menuList: [
      {
        icon: '/images/icons/ic_learning.png',
        title: '学习记录',
        desc: '查看我的学习记录和进度',
        url: '/subpkg-learning/records/index'
      },
      {
        icon: '/images/icons/ic_exam.png',
        title: '考试记录',
        desc: '查看已参加的考试成绩',
        url: '/subpkg-exam/results/index'
      },
      {
        icon: '/images/icons/ai-tutor.png',
        colorIcon: true,
        title: 'AI评估报告',
        desc: '查看AI综合素质评估',
        url: '/subpkg-ai/evaluation/index'
      },
      {
        icon: '/images/icons/ic_history.png',
        title: '评估历史',
        desc: '查看历史评估记录',
        url: '/subpkg-ai/evaluation-history/index'
      },
      {
        icon: '/images/icons/ai-float.png',
        colorIcon: true,
        title: 'AI推荐',
        desc: '查看AI个性化推荐内容',
        url: '/subpkg-ai/recommendations/index'
      }
    ]
  },


  onShow() {
    this.setData({ canViewBranch: false })
    const owner = userStore.generation
    if (owner !== this._owner || !credentials.getAccess()) {
      this._owner = owner
      this.setData({ userInfo: null, avatarSrc: '', careName:'', careOrg:'', speakParts:[], speakText:'', careStats:{} })
    }
    careModeUtil.applyCare(this)
    // 自定义 tabBar 组件内取不到当前页,必须由页面显式告知自己是谁
    careModeUtil.syncTabBar(this, 'profile')
    this.layoutCareButton()
    // Always refresh profile stats when returning to this tab
    if (credentials.getAccess()) {
      return this.loadUserInfo()
    }
  },

  /**
   * 把"关怀模式"按钮对齐到导航栏左侧(导航栏本身没有左侧内容,这块位置是空的)。
   * 导航栏高度算法与 components/nav-bar 保持一致:胶囊按钮上下留白对称。
   */
  layoutCareButton() {
    const BTN_HEIGHT = 32   // px,与 wxss 中 .care-switch 高度一致
    let top = 26
    try {
      const win = wx.getWindowInfo()
      const menu = wx.getMenuButtonBoundingClientRect()
      const statusBar = win.statusBarHeight || 20
      if (menu && menu.height) {
        const navBarHeight = (menu.top - statusBar) * 2 + menu.height
        top = statusBar + (navBarHeight - BTN_HEIGHT) / 2
      } else {
        top = statusBar + 6
      }
    } catch (e) {
      // 取不到胶囊信息时用兜底值
    }
    this.setData({ careBtnTop: Math.round(top) })
  },

  /** 开启关怀模式并回到关怀版首页 */
  onOpenCareMode() {
    careModeUtil.setCareMode(true)
    careModeUtil.applyCare(this)
    wx.showToast({ title: '已开启关怀模式', icon: 'none' })
    setTimeout(() => {
      wx.switchTab({ url: '/pages/index/index' })
    }, 400)
  },

  // 自定义头像 404 时回退到性别默认头像
  onAvatarError() {
    const g = (this.data.userInfo && this.data.userInfo.gender) || ''
    if (this.data.avatarSrc === defaultAvatar(g)) return
    this.setData({ avatarSrc: defaultAvatar(g), 'userInfo.avatar_url': '' })
  },

  async loadUserInfo() {
    if (!credentials.getAccess()) return
    const owner = this._owner
    const request = this._request = {}

    try {
      const profile = { ...await api.getProfile() }
      if (owner !== userStore.generation || request !== this._request || !credentials.getAccess()) return
      const roleName = ROLE_MAP[profile.role] || profile.role || '党员'
      const realAvatar = profile.avatar_url
        ? resolveUrl(profile.avatar_url)
        : ''
      profile.avatar_url = realAvatar
      this.setData({
        userInfo: profile,
        canViewBranch: profile.role === 'branch_secretary' && profile.status === 'active',
        avatarSrc: realAvatar || defaultAvatar(profile.gender),
        roleName
      })
      userStore.setUser(profile)
      if (this.data.careMode) this.refreshCareView()
    } catch (e) {
      // Not logged in or error
    }
  },

  /** 关怀模式:身份信息 + 三项统计 + 播报文案 */
  refreshCareView() {
    const u = this.data.userInfo
    if (!u) return
    const name = u.real_name || u.username || ''
    const org = u.organization || u.org_name || this.data.roleName || ''
    const stats = {
      minutes: u.total_learning_minutes || 0,
      tests: u.completed_tests || 0,
      avgScore: u.completed_tests > 0 && u.avg_score != null ? u.avg_score : null
    }
    this.setData({
      careName: name,
      careOrg: org,
      careStats: stats,
      // 按模块朗读:0 身份卡 → 1 统计卡(与页面从上到下一致)
      speakParts: [
        { text: (name + (org ? '，' + org : '')) + '。' },
        {
          text: '累计学习' + stats.minutes + '分钟，完成考试' + stats.tests + '次。' + (stats.avgScore == null ? '暂无考试成绩。' : '平均分' + stats.avgScore + '分。')
        }
      ],
      speakText: speak.profileText({
        name,
        orgName: org,
        minutes: stats.minutes,
        tests: stats.tests,
        avgScore: stats.avgScore
      })
    })
  },

  onBranch() {
    const user = this.data.userInfo
    if (!this.data.canViewBranch || this._owner !== userStore.generation || !credentials.getAccess() || !user ||
        user.role !== 'branch_secretary' || user.status !== 'active') return
    wx.navigateTo({ url: '/subpkg-learning/branch/index' })
  },

  onMenuTap(e) {
    const item = e.currentTarget.dataset.item
    if (item.url.startsWith('/pages/')) {
      wx.switchTab({ url: item.url })
    } else {
      wx.navigateTo({ url: item.url })
    }
  },

  onLogout() {
    wx.showModal({
      title: '确认退出',
      content: '确定要退出登录吗？',
      success: (res) => {
        if (res.confirm) {
          userStore.clearUser()
          wx.reLaunch({ url: '/pages/index/index' })
          wx.showToast({ title: '已退出登录', icon: 'success' })
        }
      }
    })
  },

  onLogin() {
    wx.navigateTo({ url: '/pages/login/index' })
  },

  onSettings() {
    wx.navigateTo({ url: '/pages/settings/index' })
  }
})
