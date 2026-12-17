const credentials = require('../../services/session-credentials')
const { taskView, durationText } = require('../../services/study')
const { authorized } = require('../../services/session')
const api = require('../../services/api')
const speak = require('../../utils/speak-text')
const careModeUtil = require('../../utils/care-mode')

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    taskId: '',
    task: null,
    contentItems: [],
    progressPercent: 0,
    completedCount: 0,
    // 头部进度是否来自后端权威值（/tasks/my/list 的 my_progress_percent / my_completed_count）
    progressFromServer: false,
    loading: true,
    speakParts: [],
    speakIndex: -1,
    speakText: ''
  },

  onLoad(options) {
    const taskId = options.task_id
    if (taskId) {
      this.setData({ taskId })
      this.loadTaskDetail(taskId)
    } else {
      this.setData({ loading: false })
    }
  },

  onShow() {
    careModeUtil.applyCare(this)
    // Reload progress when returning from content detail
    if (this.data.taskId && !this.data.loading) {
      this.refreshProgress()
    }
  },

  async loadTaskDetail(taskId) {
    this.setData({ loading: true })
    try {
      // Try user tasks API first (has progress data)
      const res = await api.getMyTasks({ page: 1, page_size: 50 })
      const items = res.items || res.data || []
      let task = items.find(t => t.id == taskId)

      if (task) {
        const contentItems = (task.content_items || []).map(item => ({
          ...item,
          progress: item.study && item.study.progress_percent,
          time: durationText(item.study || {}),
          completed: !!(item.study && item.study.is_completed),
          duration: 0,
        }))
        this.setData({
          task: taskView(task),
          contentItems,
          progressPercent: task.my_progress_percent || 0,
          completedCount: task.my_completed_count || 0,
          progressFromServer: true,
          loading: false
        })
        this.loadProgress(contentItems)
        this.refreshSpeakText()
      } else {
        // Fallback: direct task API
        await this.loadTaskDirect(taskId)
      }
    } catch (e) {
      // Try direct API on error
      try {
        await this.loadTaskDirect(taskId)
      } catch (e2) {
        wx.showToast({ title: '加载任务失败', icon: 'none' })
        this.setData({ loading: false })
      }
    }
  },

  /** 关怀模式:0 头卡 → 1..N 清单项(与页面的高亮下标一一对应) */
  refreshSpeakText() {
    const t = this.data.task
    if (!t) return
    const parts = [
      speak.taskDetailText({
        title: t.title,
        isMandatory: !!t.is_mandatory,
        orgName: t.org_name || '',
        endDate: t.end_date ? String(t.end_date).slice(0, 10) : '',
        percent: this.data.progressPercent || 0
      })
    ]
    ;(this.data.contentItems || []).forEach((it) => {
      const name = it.title || it.content_title || '未命名内容'
      parts.push(name + '，' + (it.completed ? '已完成' : it.time || '未完成') + '。')
    })
    this.setData({
      speakParts: parts.map((text) => ({ text })),
      speakText: parts[0]
    })
  },

  async loadTaskDirect(taskId) {
    return new Promise((resolve, reject) => {
      const app = getApp()
      const baseUrl = app.globalData.apiBase || 'http://localhost:8001/api/v1'
      authorized({
        url: `${baseUrl}/tasks/${taskId}`,
        header: { 'Authorization': `Bearer ${credentials.getAccess()}` },
        success: (resp) => {
          const t = resp.statusCode === 200 && resp.data
          if (t) {
            const items = (t.content_items || []).map(item => ({
              ...item,
              progress: item.study && item.study.progress_percent,
              time: durationText(item.study || {}),
              completed: !!(item.study && item.study.is_completed),
              duration: 0,
            }))
            this.setData({
              task: taskView(t),
              contentItems: items,
              progressPercent: t.my_progress_percent || 0,
              completedCount: t.my_completed_count || 0,
              progressFromServer: !!t.task_state,
              loading: false
            })
            this.loadProgress(items)
            this.refreshSpeakText()
            resolve()
          } else {
            this.setData({ loading: false })
            reject(new Error('Task not found'))
          }
        },
        fail: (err) => {
          this.setData({ loading: false })
          reject(err)
        }
      })
    })
  },

  // 返回详情页时刷新：先对齐后端头部进度，再刷新各条目进度
  async refreshProgress() {
    const { contentItems, taskId } = this.data
    if (!contentItems.length || !taskId) return
    if (this.data.progressFromServer) {
      await this.refreshServerProgress()
    }
    await this.loadProgress(contentItems)
  },

  // 只重取任务级进度，不整页 loading，避免返回详情页时闪一下加载态
  async refreshServerProgress() {
    try {
      const res = await api.getMyTasks({ page: 1, page_size: 50 })
      const items = res.items || res.data || []
      const task = items.find(t => t.id == this.data.taskId)
      if (task) {
        this.setData({
          task: taskView(task),
          progressPercent: task.my_progress_percent || 0,
          completedCount: task.my_completed_count || 0
        })
      }
    } catch (e) {
      // 静默失败：沿用上一次的进度，不要因为刷新失败把页面清空
    }
  },

  async loadProgress(items) {
    if (!items.length) return
    const { taskId, task, progressFromServer } = this.data
    try {
      // 只看本任务的记录：不再受「最近 200 条记录」这个窗口影响，
      // 否则历史记录一多，本任务已完成的条目会被误判成 0%
      const res = await api.getMyRecords({ task_id: taskId, page: 1, page_size: 200 })
      const records = res.items || res.data || []
      let completedCount = 0
      const updatedItems = items.map(item => {
        const record = records.find(r => r.content_id === item.content_id && r.task_id == taskId)
        const progress = record ? record.progress_percent : item.study && item.study.progress_percent
        const completed = record ? record.is_completed === true || record.status === 'completed' : !!(item.study && item.study.is_completed)
        if (completed) completedCount++
        return {
          ...item,
          progress,
          time: durationText(record || item.study || {}),
          completed,
          duration: record ? (record.duration_seconds || 0) : 0,
        }
      })
      const patch = { contentItems: updatedItems }
      // 头部进度与列表页同源（后端 my_progress_percent）；
      // 只有后端没给值（直连接口兜底路径）时才用本地重算兜底
      if (!progressFromServer) {
        const total = task ? (task.content_count || items.length) : items.length
        patch.progressPercent = total > 0 ? Math.round((completedCount / total) * 100) : 0
        patch.completedCount = completedCount
      }
      this.setData(patch, () => this.refreshSpeakText())
    } catch (e) {
      // Silent fail — items will show without per-item progress
      // Progress from task-level data (my_progress_percent) is still shown
    }
  },

  onContentItemTap(e) {
    if (!this.data.task.state.can_study && this.data.task.state.code !== 'completed') return wx.showToast({ title: this.data.task.state.label, icon: 'none' })
    const contentId = e.currentTarget.dataset.contentId
    if (contentId) {
      const taskId = this.data.taskId
      const url = taskId
        ? `/subpkg-learning/content-detail/index?content_id=${contentId}&task_id=${taskId}`
        : `/subpkg-learning/content-detail/index?content_id=${contentId}`
      wx.navigateTo({ url })
    }
  },

  onContinueLearning() {
    // Find the first uncompleted content item and navigate to it
    const nextItem = this.data.contentItems.find(item => !item.completed)
    if (nextItem) {
      wx.navigateTo({ url: `/subpkg-learning/content-detail/index?content_id=${nextItem.content_id}&task_id=${this.data.taskId}` })
    }
  },

  onRetry() {
    this.loadTaskDetail(this.data.taskId)
  }
})
