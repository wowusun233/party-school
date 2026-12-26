const credentials = require('../../services/session-credentials')
const feed = require('../../services/recommendation-view')
const { loadPlan } = require('../../services/plan')
const api = require('../../services/api')
const userStore = require('../../stores/userStore')
const { formatTime, formatDate } = require('../../utils/util')
const config = require('../../config/index')
const careModeUtil = require('../../utils/care-mode')
const speak = require('../../utils/speak-text')
const tts = require('../../utils/tts')

function resolveUrl(path) {
  if (!path || typeof path !== 'string') return ''
  if (/^https?:\/\//i.test(path)) return path
  if (/^\/uploads\//i.test(path)) {
    const baseUrl = config.apiBase.replace(/\/api\/v1\/?$/, '')
    return baseUrl + path
  }
  return ''
}

function cleanAvatarUrl(url) {
  if (!url || typeof url !== 'string') return ''
  if (url.startsWith('http') || url.startsWith('/uploads/')) return resolveUrl(url)
  return ''
}

function formatTaskDate(dateStr) {
  if (!dateStr) return ''
  // Handle ISO / YYYY-MM-DD / YYYY-MM-DDTHH:mm:ss
  const match = dateStr.match(/^(\d{4}-\d{2}-\d{2})/)
  return match ? match[1] : dateStr
}

// 未设置头像时按性别给卡通默认头像（男/女），避免灰底占位图
function defaultAvatar(gender) {
  return gender === 'female' ? '/images/avatars/girl.png' : '/images/avatars/boy.png'
}

// 把 /uploads/... 解析成完整网络地址
function resolveMedia(path) {
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) return path
  if (/^\/uploads\//i.test(path)) {
    const base = require('../../config/index').apiBase.replace(/\/api\/v1\/?$/, '')
    return base + path
  }
  return path
}

Page({
  ...feed.methods,
  onHide() { this._recVisible = false; this.stopRecommendations() },
  onUnload() { this._recVisible = false; this.stopRecommendations() },

  onFeedTab(e) {
    this.setData({ feedTab: e.currentTarget.dataset.tab })
    if (this.data.feedTab === 'recs' && this.data.isLoggedIn) this.loadRecommendations()
  },

  onPublicTab(e) {
    this.setData({ publicTab: e.currentTarget.dataset.tab, pubCat: '', pubExpanded: false })
    this.applyPub()
  },

  onShowPlan() {
    this.setData({ planExpanded: !this.data.planExpanded })
  },

  // 公开内容：首屏加载
  async loadPublicContents() {
    if (this.data.pubLoading || this.data.pubMoreLoading) return
    this.setData({ pubLoading: true, pubError: false })
    try {
      const res = await api.getPublicContents({ page: 1, page_size: 20 })
      const { list, hasMore } = this.normalizePublic(res)
      this.setData({ pubCat: '', pubExpanded: false, pubAll: list, pubPage: 1, pubHasMore: hasMore, pubLoading: false, pubLoaded: true })
      this.applyPub()
    } catch (e) {
      this.setData({ pubLoading: false, pubError: true })
    }
  },

  // 点击「点击更多」：原地追加下一页，不跳页面
  async onLoadMore() {
    if (this.data.pubLoading || this.data.pubMoreLoading) return
    if (this.data.pubHidden) {
      this.setData({ pubExpanded: true })
      return this.applyPub()
    }
    if (!this.data.pubHasMore) return
    this.setData({ pubMoreLoading: true })
    try {
      const next = (this.data.pubPage || 1) + 1
      const res = await api.getPublicContents({ page: next, page_size: 20 })
      const { list, hasMore } = this.normalizePublic(res)
      const merged = (this.data.pubAll || []).concat(list)
      this.setData({ pubAll: merged, pubPage: next, pubHasMore: hasMore, pubMoreLoading: false })
      this.applyPub()
    } catch (e) {
      this.setData({ pubMoreLoading: false })
    }
  },

  // 统一整理接口返回：补全图片地址、时长文案，并判断是否还有下一页
  normalizePublic(res) {
    const raw = (res && (res.items || res.data || res)) || []
    const totalPages = (res && (res.total_pages || res.pages)) || 1
    const page = (res && res.page) || 1
    const list = raw.map((it) => ({
      ...it,
      coverUrl: resolveMedia(it.cover_image_url || it.cover_url || it.thumbnail || ''),
      _dur: it.video_duration > 0
        ? (it.video_duration >= 60
            ? Math.floor(it.video_duration / 60) + '分' + (it.video_duration % 60) + '秒'
            : it.video_duration + '秒')
        : ''
    }))
    return { list, hasMore: page < totalPages }
  },

  // 按「类型 + 二级分类」筛选并刷新列表
  applyPub() {
    const tab = this.data.publicTab
    const cat = this.data.pubCat
    let list = this.data.pubAll || []
    // 只展示当前类型（文章 / 视频）
    if (tab === 'article' || tab === 'video') {
      list = list.filter((x) => (x.content_type || 'article') === tab)
    }
    // 二级分类跟着当前类型走
    const cats = []
    list.forEach((x) => {
      const c = x.category_name
      if (c && cats.indexOf(c) < 0) cats.push(c)
    })
    if (cat) list = list.filter((x) => x.category_name === cat)
    // 首条大图：只在没有选二级分类时给第一条有封面的
    const view = list.map((x) => ({ ...x, _big: false }))
    if (!cat) {
      const idx = view.findIndex((x) => x.coverUrl)
      if (idx >= 0) view[idx]._big = true
    }
    this.setData({
      pubCats: cats, pubHidden: !this.data.pubExpanded && view.length > 3,
      pubList: this.data.pubExpanded ? view : view.slice(0, 3)
    })
  },

  onPubCat(e) {
    const c = e.currentTarget.dataset.c || ''
    if (c === this.data.pubCat) return
    this.setData({ pubCat: c, pubExpanded: false })
    this.applyPub()
  },

  onPubTap(e) {
    if (!credentials.getAccess()) {
      wx.showModal({
        title: '登录后查看详情', content: '登录后可阅读文章、观看视频并记录学习进度。',
        confirmText: '去登录', success: res => { if (res.confirm) this.onGoLogin() }
      })
      return
    }
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: '/subpkg-learning/content-detail/index?content_id=' + id })
  },

  onGoLearning() {
    wx.switchTab({ url: '/pages/learning/learning' })
  },

  // 首页排行榜卡：拉总榜前三 + 我的排名
  async loadRanking() {
    const generation = userStore.generation
    try {
      const [lbRes, stRes] = await Promise.allSettled([
        api.getLeaderboard({ period: 'all', scope: 'all', limit: 3 }),
        api.getMyStudyStats()
      ])
      if (generation !== userStore.generation) return
      const updates = {}
      if (lbRes.status === 'fulfilled') {
        const lb = (lbRes.value && (lbRes.value.data || lbRes.value)) || {}
        const rankers = (lb.entries || []).map((e) => ({
          ...e,
          avatarSrc: e.avatar_url || defaultAvatar(e.gender)
        }))
        updates.topRankers = rankers.slice(0, 3)
        updates.myRank = lb.my_rank || 0
        updates.myPoints = lb.my_points || (stRes.status === 'fulfilled' ? ((stRes.value && (stRes.value.data || stRes.value)) || {}).points : 0) || 0
      }
      this.setData(updates)
    } catch (e) {
      // 静默
    }
  },

  // 打开学习排行榜
  onOpenLeaderboard() {
    wx.navigateTo({ url: '/subpkg-learning/leaderboard/index' })
  },

  // 备案号：小程序无法直接外链，复制工信部网址供用户查询
  onCopyBeian() {
    wx.setClipboardData({
      data: 'https://beian.miit.gov.cn',
      success() {
        wx.showToast({ title: '备案查询网址已复制', icon: 'none' })
      }
    })
  },

  behaviors: [require('../../behaviors/care-mode')],
  data: {
    userInfo: null,
    avatarSrc: '/images/avatars/boy.png',
    feedTab: 'tasks', publicTab: 'article', planExpanded: false,
    pubCat: '',
    pubCats: [],
    pubAll: [],
    pubList: [],
    pubLoading: false,
    pubMoreLoading: false,
    pubPage: 1,
    pubHasMore: false,
    pubLoaded: false,
    topRankers: [],
    myRank: 0,
    myPoints: 0,
    tasks: [],
    ...feed.data(true),
    stats: {
      totalLearning: 0,
      completedTests: 0,
      avgScore: '—'
    },
    loading: true,
    greeting: '',
    isLoggedIn: false,  // track login state independently from userInfo
    // ── 关怀模式首页 ──
    statusBarHeight: 20,   // 关怀版首页不渲染 nav-bar,渐变区自己撑状态栏高度
    careUserName: '',
    careReviewDue: 0,
    careDateText: '',
    speakText: '',
    // ── 关怀设置弹窗 ──
    settingsOpen: false,
    settingSnapshot: null,          // 打开弹窗时的档位快照,「取消」时还原
    fontLabels: careModeUtil.FONT_LABELS,
    rateLabels: careModeUtil.RATE_LABELS,
    careGrid: [
      { key: 'score',    part: 4, icon: '/images/care/score.png',    text: '成绩' },
      { key: 'record',   part: 5, icon: '/images/care/record.png',   text: '记录' },
      { key: 'eval',     part: 6, icon: '/images/icons/ai-tutor.png', colorIcon: true,     text: '评估' },
      { key: 'me',       part: 7, icon: '/images/care/me.png',       text: '我的' },
      { key: 'settings', part: 8, icon: '/images/care/settings.png', text: '关怀设置' },
      { key: 'call',     part: 9, icon: '/images/care/call.png',     text: '呼叫', sos: true }
    ],
    // ── 按模块朗读(第三期) ──
    // 朗读顺序 0 问候 → 1 学习 → 2 考试 → 3 复习 → 4..9 宫格(与 careGrid 的 part 对应)
    speakParts: [],
    speakIndex: -1
  },

  onLoad() {
    const hour = new Date().getHours()
    let greeting = '早上好'
    if (hour >= 12 && hour < 18) greeting = '下午好'
    else if (hour >= 18) greeting = '晚上好'
    const token = credentials.getAccess()
    // 关怀版首页不渲染 nav-bar,红色渐变区自己撑状态栏高度
    let statusBarHeight = 20
    try {
      statusBarHeight = wx.getWindowInfo().statusBarHeight || 20
    } catch (e) {
      // 取不到就用兜底值
    }
    this.setData({ greeting, isLoggedIn: !!token, statusBarHeight })
  },

  /** 关怀版首页:问候信息 + 待复习数 + 播报文案 */
  loadCareHome(token) {
    const now = new Date()
    const patch = {
      careDateText: (now.getMonth() + 1) + '月' + now.getDate() + '日',
      careUserName: '',
      careReviewDue: 0,
      speakText: ''
    }
    // 注意:读 patch 而不是 this.data —— patch 还没 setData 回页面
    const generation = userStore.generation
    const finish = () => {
      if (generation !== userStore.generation) return
      // 按模块朗读:顺序与页面从上到下、从左到右一致
      const modules = {
        score: '成绩，查看历次考试成绩。',
        record: '记录，查看学习记录。',
        eval: '评估，查看综合评估报告。',
        me: '我的，查看个人信息。',
        settings: '关怀设置，调整字号和朗读语速。',
        call: '呼叫，一键拨打管理员电话。'
      }
      const texts = [
        speak.homeText({
          greeting: this.data.greeting,
          userName: patch.careUserName,
          reviewDue: patch.careReviewDue
        }),
        '学习，点这里进入学习中心。',
        '考试，点这里进入考试中心。',
        patch.careReviewDue > 0
          ? '复习，今天有' + patch.careReviewDue + '项内容要复习。'
          : '复习，今天没有到期的复习。'
      ]
      this.data.careGrid.forEach((g) => { if (modules[g.key]) texts.push(modules[g.key]) })
      if (token) texts.push('修订补学，查看新旧条款，参加诊断或复测。')
      patch.speakParts = texts.filter(Boolean).map((t) => ({ text: t }))
      this.setData(patch)
      if (token && this._recVisible) this.loadRecommendations()
    }
    if (!token) {
      finish()
      return
    }
    api.getProfile()
      .then((p) => {
        if (generation !== userStore.generation) return
        userStore.setUser(p)
        patch.careUserName = (p && (p.real_name || p.username)) || ''
        return api.getReviewSummary()
      })
      .then((r) => {
        patch.careReviewDue = ((r && r.due_today) || 0) + ((r && r.overdue) || 0)
      })
      .catch(() => {
        // 接口失败就按"没有待复习"渲染,播报文案由纯函数兜底,不会念出半句话
      })
      .then(finish)
  },

  /** 关怀版首页所有入口的统一分发 */
  onCareGridTap(e) {
    const key = e.currentTarget.dataset.key
    const TAB = {
      learning: '/pages/learning/learning',
      exams: '/pages/exams/exams',
      me: '/pages/profile/profile'
    }
    const PAGE = {
      review: '/subpkg-learning/review/index',
      score: '/subpkg-exam/results/index',
      record: '/subpkg-learning/records/index',
      eval: '/subpkg-ai/evaluation/index'
    }
    if (TAB[key]) { wx.switchTab({ url: TAB[key] }); return }
    if (PAGE[key]) { wx.navigateTo({ url: PAGE[key] }); return }
    if (key === 'settings') { this.openCareSettings(); return }
    if (key === 'call') this.onCallAdmin()
  },

  // ── 关怀设置弹窗(字号 / 语速) ────────────────────────────────
  // 原实现住在已删除的消息页里,这里按移动的「设置」对话框重建。

  /** 打开弹窗:先快照当前档位,「取消」时据此还原 */
  openCareSettings() {
    const s = careModeUtil.getCareState()
    this.setData({
      settingsOpen: true,
      settingSnapshot: { fontScale: s.fontScale, speechRate: s.speechRate }
    })
  },

  closeCareSettings() {
    this.setData({ settingsOpen: false, settingSnapshot: null })
  },

  /** 字号档位:实时生效(老人当场就能看到字变大) */
  onFontTap(e) {
    const level = Number(e.currentTarget.dataset.level)
    careModeUtil.setFontScale(level)
    careModeUtil.applyCare(this)
    tts.stopAll()
  },

  /** 语速档位:写入后下次朗读生效 */
  onRateTap(e) {
    const level = Number(e.currentTarget.dataset.level)
    careModeUtil.setSpeechRate(level)
    this.setData({ careSpeechRate: level })
    tts.stopAll()
  },

  /** 试听:用当前语速念一句示例 */
  onTryVoice() {
    tts.play('您好，这是关怀模式的语音示例。字号和语速都可以在上方调整。', {
      onError: (msg) => wx.showToast({ title: msg || '语音服务暂不可用', icon: 'none' })
    })
  },

  /** 取消:还原到打开弹窗时的档位 */
  onCancelSettings() {
    const snap = this.data.settingSnapshot
    tts.stopAll()
    if (snap) {
      careModeUtil.setFontScale(snap.fontScale)
      careModeUtil.setSpeechRate(snap.speechRate)
      careModeUtil.applyCare(this)
    }
    this.closeCareSettings()
  },

  /** 保存设置:档位在点击时已实时写入,这里只负责关闭 */
  onSaveSettings() {
    tts.stopAll()
    this.closeCareSettings()
  },

  /** 一键呼叫管理员(号码来自后端 CONTACT_PHONE,未配置时明确提示) */
  onCallAdmin() {
    api.getContact()
      .then((res) => {
        const phone = (res && res.phone) || ''
        if (!phone) {
          wx.showModal({
            title: '温馨提示',
            content: '暂未配置联系电话，请联系党组织工作人员。',
            showCancel: false,
            confirmText: '知道了'
          })
          return
        }
        wx.makePhoneCall({ phoneNumber: phone })
      })
      .catch(() => {
        wx.showModal({
          title: '温馨提示',
          content: '暂时无法获取联系电话，请稍后再试或联系党组织工作人员。',
          showCancel: false,
          confirmText: '知道了'
        })
      })
  },

  /** 关怀版:打开 AI 助手面板(打字版) */
  onOpenCareAi() {
    const sheet = this.selectComponent('#careAiSheet')
    if (sheet) sheet.open()
  },

  /**
   * 让页面上两个 AI 组件重新读 careMode。
   *  必须调：首页那个「标准版」按钮**不切页**（只 applyCare），
   *    所以组件的 pageLifetimes.show 不会触发，careMode 会停在旧值 ——
   *    表现为"退出关怀模式后标准版的悬浮球不出现"（反方向同样有问题）。
   */
  syncAiComponents() {
    const float = this.selectComponent('#aiFloat')
    if (float && float.refreshCare) float.refreshCare()
    const sheet = this.selectComponent('#careAiSheet')
    if (sheet && sheet.refreshCare) sheet.refreshCare()
  },

  /** 退出关怀模式:与入口对称,回到「我的」(入口就在那里) */
  onExitCare() {
    careModeUtil.setCareMode(false)
    careModeUtil.applyCare(this)
    this.syncAiComponents()
    wx.showToast({ title: '已切回标准模式', icon: 'none' })
    setTimeout(() => {
      wx.switchTab({ url: '/pages/profile/profile' })
    }, 300)
  },

  onShow() {
    const global = getApp().globalData
    if (global.sessionExpired) {
      global.sessionExpired = false
      wx.showToast({ title: '登录已过期，请重新登录', icon: 'none' })
    }
    careModeUtil.applyCare(this)
    const token = credentials.getAccess()
    this._recVisible = true
    this.watchRecommendations()
    this.setData({ isLoggedIn: !!token })
    if (this.data.careMode) {
      // 关怀模式:首页本身就是宫格,不再跳走
      this.loadCareHome(token)
      return
    }
    careModeUtil.syncTabBar(this, 'index')
    if (!this.data.pubLoaded) this.loadPublicContents()
    // Always refresh when tab becomes visible and logged in
    if (token) {
      this.loadData()
      this.loadRanking()
    }
  },

  // 头像文件在服务器上缺失时（接口返回 404）回退到默认头像，避免头像框空着
  onAvatarError() {
    const g = (this.data.userInfo && this.data.userInfo.gender) || ''
    this.setData({ avatarSrc: defaultAvatar(g), 'userInfo.avatar_url': '' })
  },

  async loadData() {
    const generation = userStore.generation
    const token = credentials.getAccess()
    if (!token) {
      this.setData({ loading: false, isLoggedIn: false })
      return
    }
    try {
      wx.showNavigationBarLoading()
      const [profileRes, tasksRes] = await Promise.allSettled([
        api.getProfile(),
        loadPlan()
      ])

      if (generation !== userStore.generation) return
      const updates = {}

      if (profileRes.status === 'fulfilled') {
        const p = { ...profileRes.value }
        const realAvatar = cleanAvatarUrl(p.avatar_url)
        p.avatar_url = realAvatar || defaultAvatar(p.gender)
        updates.avatarSrc = p.avatar_url
        updates.userInfo = p
        updates.isLoggedIn = true
        userStore.setUser(p)

        updates.stats = {
          totalLearning: p.total_learning_minutes || 0,
          completedTests: p.completed_tests || 0,
          avgScore: p.completed_tests > 0 && p.avg_score != null ? p.avg_score : '—'
        }
      }

      updates.planError = tasksRes.status === 'rejected'
      if (tasksRes.status === 'fulfilled') {
        const taskData = tasksRes.value
        const tasks = (taskData.items || taskData.data || taskData || []).map(t => ({
          ...t,
          start_date: formatTaskDate(t.start_date),
          end_date: formatTaskDate(t.end_date)
        }))
        updates.tasks = tasks
      }

      updates.loading = false
      this.setData(updates)
      if (this._recVisible && this.data.feedTab === 'recs') await this.loadRecommendations()
    } catch (e) {
      this.setData({ loading: false })
    } finally {
      wx.hideNavigationBarLoading()
    }
  },

  onTaskTap(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: `/subpkg-learning/task-detail/index?task_id=${id}` })
  },

  onMoreTasks() {
    wx.switchTab({ url: '/pages/learning/learning' })
  },

  onMoreRecs() {
    wx.navigateTo({ url: '/subpkg-ai/recommendations/index' })
  },

  onGoLogin() {
    wx.navigateTo({ url: '/pages/login/index' })
  },

  onPullDownRefresh() {
    const token = credentials.getAccess()
    if (this.data.careMode) {
      this.loadCareHome(token)
      return wx.stopPullDownRefresh()
    }
    Promise.all([this.loadPublicContents(), this.loadData(), token && this.loadRanking()]).finally(() => wx.stopPullDownRefresh())
  }
})
