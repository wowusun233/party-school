const credentials = require('../../services/session-credentials')
const { taskView, durationText } = require('../../services/study')
const api = require('../../services/api')
const careModeUtil = require('../../utils/care-mode')
const speak = require('../../utils/speak-text')
const { debounce } = require('../../utils/util')
const config = require('../../config/index')

// Resolve relative upload path to full network URL
function resolveUrl(path) {
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) return path
  if (/^\/uploads\//i.test(path)) {
    const baseUrl = config.apiBase.replace(/\/api\/v1\/?$/, '')
    return baseUrl + path
  }
  return path
}

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    activeTab: 0, // 0 = 任务, 1 = 公开内容
    tabs: ['学习任务', '公开内容'],
    tasks: [],
    publicContents: [],
    loading: false,
    searchKeyword: '',
    taskPage: 1,
    contentPage: 1,
    hasMoreTasks: true,
    hasMoreContents: true,
    reviewCount: 0,
    // ── 关怀模式 ──
    careReviewDue: 0,
    careTask: null,
    speakParts: [],
    speakText: '',
    speakIndex: -1,
    reviewLoaded: false,
    tasksLoaded: false
  },


  onShow() {
    const owner = require('../../stores/userStore').generation
    if (owner !== this._owner) {
      this._owner = owner
      this.setData({ tasks: [], publicContents: [], careTask: null, reviewCount: 0, speakParts: [], speakText: '', tasksLoaded: false, reviewLoaded: false })
    }
    this.setData({ taskPage: 1, contentPage: 1 })
    careModeUtil.applyCare(this)
    // 自定义 tabBar 组件内取不到当前页,必须由页面显式告知自己是谁
    careModeUtil.syncTabBar(this, 'learning')
    this.loadCurrentTab()
    this.loadReviewCount()
  },

  // 今日复习角标（艾宾浩斯间隔复习）
  loadReviewCount() {
    if (!credentials.getAccess()) return
    api
      .getReviewSummary()
      .then((r) => {
        this.setData({ reviewCount: (r.overdue || 0) + (r.due_today || 0) })
        this.setData({ reviewLoaded: true })
        this.refreshCareView()
      })
      .catch(() => {})
  },

  /**
   * 关怀模式:待复习数 + 首张任务卡 + 播报文案。
   * 未加载成功的部分传 null,纯函数据此返回空串 —— 避免"接口挂了却念成 0 项"。
   */
  refreshCareView() {
    const tasks = this.data.tasks || []
    // 优先展示"还没做完的第一个任务",全做完就展示第一个
    const pending = tasks.filter(t => t.state && t.state.can_study)
    const careTask = pending.length ? pending[0] : (tasks.length ? tasks[0] : null)
    this.setData({
      careReviewDue: this.data.reviewCount || 0,
      careTask
    })
    if (!this.data.reviewLoaded && !this.data.tasksLoaded) return
    // 按模块朗读:0 复习卡 → 1 任务卡(与页面从上到下一致)
    const texts = []
    if (this.data.reviewLoaded) {
      texts.push(
        this.data.reviewCount > 0
          ? '今天有' + this.data.reviewCount + '项内容到了复习时间。点下面的去复习开始。'
          : '今天没有到期的复习。'
      )
    }
    if (this.data.tasksLoaded) {
      texts.push(
        careTask
          ? '学习任务' + careTask.title + '，' + careTask.state.label + '，已完成' + (careTask.my_progress_percent || 0) + '%。'
          : '当前没有学习任务。'
      )
    }
    if (credentials.getAccess()) texts.push('修订补学，查看新旧条款，参加诊断或复测。我的学习路径，可以按知识点练习和复习。')
    this.setData({ speakParts: texts.filter(Boolean).map((t) => ({ text: t })) })
  },

  onGoReview() {
    wx.navigateTo({ url: '/subpkg-learning/review/index' })
  },

  loadCurrentTab() {
    if (this.data.activeTab === 0) {
      const token = credentials.getAccess()
      if (token) this.loadTasks()
    } else {
      this.loadPublicContents()
    }
  },

  onSearchInput(e) {
    this.setData({ searchKeyword: e.detail.value })
  },

  onSearchConfirm(e) {
    const keyword = e.detail.value.trim()
    if (keyword) {
      wx.navigateTo({ url: `/subpkg-learning/search/index?keyword=${encodeURIComponent(keyword)}` })
    }
  },

  onTabTap(e) {
    const index = parseInt(e.currentTarget.dataset.index)
    this.setData({ activeTab: index })
    if (index === 0 && this.data.tasks.length === 0) {
      const token = credentials.getAccess()
      if (token) this.loadTasks()
    } else if (index === 1 && this.data.publicContents.length === 0) {
      this.loadPublicContents()
    }
  },

  async loadTasks() {
    this.setData({ loading: true })
    try {
      const res = await api.getMyTasks({ page: this.data.taskPage, page_size: 20 })
      let items = res.items || res.data || res || []
      // Resolve relative image URLs + pre-compute duration display (WXML can't call .toFixed)
      items = items.map(item => {
        return {
          ...taskView(item),
          cover_image_url: resolveUrl(item.cover_image_url || item.cover_url || item.thumbnail),
          cover_url: resolveUrl(item.cover_url || item.cover_image_url || item.thumbnail),
          thumbnail: resolveUrl(item.thumbnail || item.cover_image_url || item.cover_url),
        }
      })
      this.setData({
        tasks: this.data.taskPage === 1 ? items : [...this.data.tasks, ...items],
        hasMoreTasks: items.length >= 20,
        loading: false
      })
      this.setData({ tasksLoaded: true })
      this.refreshCareView()
    } catch (e) {
      this.setData({ loading: false })
    }
  },

  async loadPublicContents() {
    this.setData({ loading: true })
    try {
      const params = { page: this.data.contentPage, page_size: 20 }
      const res = credentials.getAccess() ? await api.getPublicStudy(params).catch(() => api.getPublicContents(params)) : await api.getPublicContents(params)
      let items = res.items || res.data || res || []
      // Resolve relative image URLs + pre-compute duration display (WXML can't call .toFixed)
      items = items.map(item => {
        return {
          ...item,
          _durationText: item.study ? durationText(item.study) : '暂无时长信息',
          cover_image_url: resolveUrl(item.cover_image_url || item.cover_url || item.thumbnail),
          cover_url: resolveUrl(item.cover_url || item.cover_image_url || item.thumbnail),
          thumbnail: resolveUrl(item.thumbnail || item.cover_image_url || item.cover_url),
        }
      })
      this.setData({
        publicContents: this.data.contentPage === 1 ? items : [...this.data.publicContents, ...items],
        hasMoreContents: items.length >= 20,
        loading: false
      })
    } catch (e) {
      this.setData({ loading: false })
    }
  },

  onReachBottom() {
    if (this.data.activeTab === 0 && this.data.hasMoreTasks) {
      const page = this.data.taskPage + 1
      this.setData({ taskPage: page })
      this.loadTasks()
    } else if (this.data.activeTab === 1 && this.data.hasMoreContents) {
      const page = this.data.contentPage + 1
      this.setData({ contentPage: page })
      this.loadPublicContents()
    }
  },

  // 封面图 404 时降级为占位块，避免出现空白方块
  onCoverError(e) {
    const id = e.currentTarget.dataset.id
    const list = this.data.publicContents.map((it) =>
      String(it.id) === String(id) ? { ...it, _coverError: true } : it
    )
    this.setData({ publicContents: list })
  },

  onContentTap(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: `/subpkg-learning/content-detail/index?content_id=${id}` })
  },

  onTaskTap(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: `/subpkg-learning/task-detail/index?task_id=${id}` })
  },

  onPullDownRefresh() {
    this.setData({ taskPage: 1, contentPage: 1 })
    if (this.data.activeTab === 0) {
      this.loadTasks().finally(() => wx.stopPullDownRefresh())
    } else {
      this.loadPublicContents().finally(() => wx.stopPullDownRefresh())
    }
  }
})
