const credentials = require('../../services/session-credentials')
const { taskView, durationText } = require('../../services/study')
const api = require('../../services/api')
const careModeUtil = require('../../utils/care-mode')
const userStore = require('../../stores/userStore')
const config = require('../../config/index')

// 关怀版只显示任务卡，标准版的标签选择留到切回时恢复。
function visibleTab(data) {
  return data.careMode ? 0 : data.activeTab
}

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
    taskPage: 0,
    contentPage: 0,
    hasMoreTasks: true,
    hasMoreContents: true,
    reviewCount: 0,
    // ── 关怀模式 ──
    careTask: null,
    speakParts: [],
    speakIndex: -1,
    reviewLoaded: false,
    tasksLoaded: false
  },


  onShow() {
    const owner = userStore.generation
    if (owner !== this._owner) {
      this._owner = owner
      this._pending = {}
      this.setData({
        tasks: [], publicContents: [], taskPage: 0, contentPage: 0,
        loading: false, hasMoreTasks: true, hasMoreContents: true,
        careTask: null, reviewCount: 0,
        speakParts: [], tasksLoaded: false, reviewLoaded: false
      })
    }
    careModeUtil.applyCare(this)
    // 自定义 tabBar 组件内取不到当前页,必须由页面显式告知自己是谁
    careModeUtil.syncTabBar(this, 'learning')
    if (this.data.careMode && this.data.reviewLoaded) this.setData({ reviewLoaded: false })
    this.loadCurrentTab({ refresh: true })
    this.loadReviewCount()
  },

  // 待复习数包含已过期和今天到期的内容。
  loadReviewCount() {
    if (!credentials.getAccess()) return
    const owner = userStore.generation
    const request = this._reviewRequest = {}
    api
      .getReviewSummary()
      .then((r) => {
        if (owner !== userStore.generation || this._reviewRequest !== request) return
        this.setData({ reviewCount: (r.overdue || 0) + (r.due_today || 0), reviewLoaded: true })
        this.refreshCareView()
      })
      .catch(() => {})
  },

  refreshCareView() {
    const { tasks, reviewCount, reviewLoaded, tasksLoaded } = this.data
    // 优先展示"还没做完的第一个任务",全做完就展示第一个
    const careTask = tasks.find(t => t.state && t.state.can_study) || tasks[0] || null
    // 朗读条会跳过空文本，保留占位可让先返回的模块始终高亮正确的位置。
    const review = reviewCount > 0
      ? '今天有' + reviewCount + '项内容到了复习时间。点去复习开始。'
      : '今天没有到期的复习。'
    const task = careTask
      ? '学习任务' + careTask.title + '，' + careTask.state.label + '，已完成' + (careTask.my_progress_percent || 0) + '%。'
      : '当前没有学习任务。'
    this.setData({
      careTask,
      speakParts: [
        { text: reviewLoaded ? review : '' },
        { text: credentials.getAccess() ? '我的学习路径，可以查看掌握情况，针对薄弱知识点练习。' : '' },
        { text: tasksLoaded ? task : '' }
      ]
    })
  },

  onGoReview() {
    wx.navigateTo({ url: '/subpkg-learning/review/index' })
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
    const index = Number(e.currentTarget.dataset.index)
    this.setData({ activeTab: index, loading: !!(this._pending && this._pending[index]) })
    const list = index === 0 ? this.data.tasks : this.data.publicContents
    if (!list.length) this.loadCurrentTab()
  },

  // 两个列表独立翻页。只在成功时推进页码，刷新或换账号后丢弃旧响应。
  async loadCurrentTab({ append = false, refresh = false } = {}) {
    const tab = visibleTab(this.data)
    const isTask = tab === 0
    const loggedIn = !!credentials.getAccess()
    if (isTask && !loggedIn) {
      if (this.data.loading) this.setData({ loading: false })
      return
    }
    if (!this._pending) this._pending = {}
    if (this._pending[tab] && !refresh) return
    const owner = userStore.generation
    const request = this._pending[tab] = {}
    const current = () => this._pending[tab] === request && owner === userStore.generation
    const previous = isTask ? this.data.taskPage : this.data.contentPage
    const page = append ? previous + 1 : 1
    const params = { page, page_size: 20 }
    // 刷新时保留任务卡，朗读只使用本次已经返回的数据。
    if (refresh && this.data.careMode) {
      this.setData({ loading: true, tasksLoaded: false })
      this.refreshCareView()
    } else {
      this.setData({ loading: true })
    }
    try {
      let res
      if (isTask) res = await api.getMyTasks(params)
      else if (loggedIn) res = await api.getPublicStudy(params).catch(() => current() && api.getPublicContents(params))
      else res = await api.getPublicContents(params)
      if (!current()) return
      // 翻页期间总页数可能减少，服务端会把越界的请求返回为已加载的末页。
      if (append && res.page <= previous) {
        this.setData(isTask ? { hasMoreTasks: false } : { hasMoreContents: false })
        return
      }
      const items = (res.items || res.data || res || []).map(item => ({
        ...(isTask ? taskView(item) : { ...item, _durationText: item.study ? durationText(item.study) : '暂无时长信息' }),
        cover_image_url: resolveUrl(item.cover_image_url || item.cover_url || item.thumbnail),
        cover_url: resolveUrl(item.cover_url || item.cover_image_url || item.thumbnail),
        thumbnail: resolveUrl(item.thumbnail || item.cover_image_url || item.cover_url)
      }))
      const hasMore = res.total_pages == null ? items.length >= params.page_size : page < res.total_pages
      if (isTask) {
        this.setData({
          tasks: page === 1 ? items : this.data.tasks.concat(items),
          taskPage: page, hasMoreTasks: hasMore, tasksLoaded: true
        })
        this.refreshCareView()
      } else {
        this.setData({
          publicContents: page === 1 ? items : this.data.publicContents.concat(items),
          contentPage: page, hasMoreContents: hasMore
        })
      }
    } catch (e) {
      // 保留已成功加载的列表和页码，下次触底重试。
    } finally {
      if (current()) {
        delete this._pending[tab]
        if (tab === visibleTab(this.data)) this.setData({ loading: false })
      }
    }
  },

  onReachBottom() {
    const hasMore = visibleTab(this.data) === 0 ? this.data.hasMoreTasks : this.data.hasMoreContents
    if (hasMore) this.loadCurrentTab({ append: true })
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
    this.loadCurrentTab({ refresh: true }).finally(() => wx.stopPullDownRefresh())
  }
})
