const { durationText } = require('../../services/study')
const api = require('../../services/api')
const store = require('../../stores/userStore')

// 与 record_service 中的文章完成规则一致，最终状态仍取自服务端。
const REQUIRED_READ = 0.9
// timeupdate 通常约 250ms 一次。长间隔内无法确认实际播放，重新采样。
const VIDEO_SAMPLE_GAP_MS = 2000
const VIDEO_REPORT_MS = 10000
const ARTICLE_IDLE_MS = 3 * 60 * 1000
const requiredSeconds = target => Math.ceil((target || 0) * 0.8)
const config = require('../../config/index')
const careModeUtil = require('../../utils/care-mode')
const tts = require('../../utils/tts')

// 秒 -> 「x 分 y 秒」
function fmtMinutes(sec) {
  const n = Math.max(0, Math.round(sec || 0))
  const m = Math.floor(n / 60)
  const r = n % 60
  if (m <= 0) return r + ' 秒'
  return r > 0 ? m + ' 分 ' + r + ' 秒' : m + ' 分'
}

// Resolve a relative upload path to a full network URL (required by mini-program)
// e.g. /uploads/images/abc.jpg → http://localhost:8001/uploads/images/abc.jpg
function resolveUrl(path) {
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) return path
  if (/^\/uploads\//i.test(path)) {
    // Strip /api/v1 from apiBase to get the base server URL
    const baseUrl = config.apiBase.replace(/\/api\/v1\/?$/, '')
    return baseUrl + path
  }
  return path
}

// Check if a URL is a valid network URL (for poster/src attrs that require https)
function isNetworkUrl(path) {
  if (!path) return false
  return /^https?:\/\//i.test(path)
}

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    content: null,
    contentId: '',
    taskId: '',           // optional task context for heartbeat
    contentType: '', // article or video
    isDirectVideo: false, // whether video_url is a direct video file (mp4/m3u8/etc.)
    videoError: false,    // set to true if <video> fails to load
    videoUrl: '',         // resolved full video URL for <video> src
    posterUrl: '',        // resolved poster URL (network URL or empty)
    coverImageUrl: '',    // resolved cover image for display
    loading: true,
    htmlNodes: [],
    progressPercent: 0,
    completed: false,
    readRatio: 0,        // 已读比例 0~1(只增不减)
    studiedSeconds: 0,   // 服务端累计的有效学习秒数
    targetSeconds: 0,    // 服务端要求的目标时长
    studiedText: '',
    targetText: '',
    videoNeedText: '',
    pausedTip: false,    // 长时间未翻页 -> 计时暂停提示
    readPercent: 0,
    articleNeedText: '',
    submitting: false,
    reading: false,       // 关怀模式:是否正在朗读全文
    readingText: '',      // 待朗读纯文本(渲染后缓存,避免重复解析)
    speakParts: [],       // 按模块朗读:0 标题 → 1 正文
    speakIndex: -1,
    speakText: ''         // 兜底整段文案
  },

  heartbeatTimer: null,
  lastHeartbeatTime: 0,   // track actual elapsed time for accurate duration
  lastScrollAt: 0,
  videoPlaying: false,
  videoPendingMs: 0,
  videoPosition: 0,
  videoSampleAt: null,

  onLoad(options) {
    this._owner = store.generation
    try { this._quote = decodeURIComponent(options.quote || '') } catch (_) { this._quote = '' }
    const contentId = options.content_id
    const taskId = options.task_id || ''
    if (contentId) {
      this.setData({ contentId, taskId })
      this.loadContent(contentId)
    }
  },

  onUnload() {
    this._unloaded = true
    clearTimeout(this._measureTimer)
    this.stopHeartbeat()
    tts.stopAll()   // 离开页面必须停止朗读
  },

  onHide() {
    this._hidden = true
    clearTimeout(this._measureTimer)
    this._measureTimer = null
    this.stopHeartbeat()
  },

  onShow() {
    if (this._owner != null && this._owner !== store.generation) return wx.switchTab({ url: '/pages/learning/learning' })
    this._hidden = false
    careModeUtil.applyCare(this)
    // 回到前台恢复文章计时（离开时暂停，避免后台挂机刷时长）
    if (this.data.contentType === 'article' && this.data.content && !this.heartbeatTimer) {
      this.lastScrollAt = Date.now()
      this.lastHeartbeatTime = Date.now()
      this.startArticleHeartbeat()
      this.scheduleMeasurement()
    }
  },

  onRetry() { this.loadContent(this.data.contentId) },

  async loadContent(id) {
    this.setData({ loading: true })
    try {
      const res = await api.getContentDetail(id, this.data.taskId)
      if (this._unloaded) return
      const content = res.data || res
      const contentType = content.content_type || 'article'

      let htmlNodes = []
      const articleBody = content.body_text || content.body || content.content || ''
      if (contentType === 'article' && articleBody) {
        // 关怀模式:正文按当前字号档放大,并把关键结论标红加粗
        const care = careModeUtil.getCareState()
        const scale = care.careMode ? careModeUtil.scaleOf(care.fontScale) : 1
        const body = care.careMode ? careModeUtil.highlightKeySentences(articleBody) : articleBody
        htmlNodes = this.parseContent(body, Math.round(32 * scale))
      }

      // Resolve cover image to full network URL
      const rawCover = content.cover_image_url || content.cover_url || ''
      const resolvedCover = resolveUrl(rawCover)
      // Only pass poster to <video> if it's a real network URL
      const posterUrl = isNetworkUrl(resolvedCover) ? resolvedCover : ''

      // Check if video_url is a direct video file
      let isDirectVideo = false
      let resolvedVideoUrl = ''
      if (contentType === 'video') {
        const rawVideoUrl = content.video_url || content.url || ''
        resolvedVideoUrl = resolveUrl(rawVideoUrl)
        const videoUrlLower = resolvedVideoUrl.toLowerCase()
        // Match common video formats + CDN patterns (e.g. .mp4, .m3u8, /video/, /stream/ etc.)
        isDirectVideo = /\.(mp4|mov|avi|mkv|webm|flv|m3u8|ts|mpg|mpeg|ogv|wmv)(\?.*)?$/i.test(videoUrlLower)
                     || /\/video\/|\/stream\/|\/vod\/|\/hls\//i.test(videoUrlLower)
      }

      // Pre-compute duration display text
      const dur = content.video_duration || 0
      content._durationText = dur >= 60
        ? Math.floor(dur / 60) + '分' + (dur % 60) + '秒'
        : (dur > 0 ? dur + '秒' : '')

      const title = content.title || ''
      const body = tts.stripHtml(articleBody)
      const phrase = (this._quote || '').split(/[。\n…]/).map(t => t.trim()).find(t => t.length >= 6 && body.includes(t))
      const offset = phrase ? body.indexOf(phrase) : -1
      const excerpt = offset < 0 ? '' : body.slice(Math.max(0, offset - 35), offset + phrase.length + 50)
      this._coverPending = contentType === 'article' && !!resolvedCover
      this.setData({
        content,
        contentType,
        htmlNodes,
        isDirectVideo,
        videoError: false,  // reset error state for new video
        posterUrl,
        coverImageUrl: resolvedCover,
        videoUrl: resolvedVideoUrl,  // resolved full URL for <video> src
        loading: false,
        readRatio: 0, readPercent: 0, studiedSeconds: 0, pausedTip: false,
        readingText: body, excerpt,
        speakParts: [
          { text: title + (content.summary ? '。' + content.summary : '') + (title || content.summary ? '。' : '') },
          { text: body }
        ],
        speakText: (title ? title + '。' : '') + body
      }, () => this.scheduleMeasurement())

      if (content.study) this.applyStudy(content.study)
      if (contentType === 'video') {
        // 视频计时只在真正播放时开始（onVideoPlay），避免打开页面就挂机刷时长
        this.videoPlaying = false
      } else if (contentType === 'article') {
        // 重置本次阅读状态，测量高度后开始计时
        this.lastScrollAt = Date.now()
        if (!this._hidden) this.startArticleHeartbeat()
      }
    } catch (e) {
      wx.showToast({ title: '加载内容失败', icon: 'none' })
      this.setData({ loading: false })
    }
  },

  // Article heartbeat — 每 15 秒上报一次真实阅读情况
  startArticleHeartbeat() {
    this.stopHeartbeat()
    this.lastHeartbeatTime = Date.now()
    if (!this.lastScrollAt) this.lastScrollAt = Date.now()
    this.heartbeatTimer = setInterval(() => {
      this.sendHeartbeat()
    }, 15000)
  },

  // 页面是唯一滚动容器。正文矩形的 top 已随页面滚动变化，无需累加滚动距离。
  // 标题、封面、页尾按钮都不属于正文，关怀版另扣除底部朗读栏。
  measureArticle() {
    if (this.data.contentType !== 'article' || this._unloaded || this._hidden) return Promise.resolve(false)
    return new Promise(resolve => {
      wx.createSelectorQuery().in(this).select('.article-body').boundingClientRect().exec(res => {
        const rect = res && res[0]
        if (!rect || !(rect.height > 0) || !Number.isFinite(rect.top) || this._hidden || this._unloaded) {
          resolve(false)
          return
        }
        const info = wx.getWindowInfo()
        const inset = info.safeArea ? Math.max(0, (info.screenHeight || 0) - info.safeArea.bottom) : 0
        const bottom = info.windowHeight - inset - (this.data.careMode ? 60 : 0)
        const visibleEnd = Math.min(rect.height, Math.max(0, bottom - rect.top))
        const ratio = Math.floor(visibleEnd / rect.height * 10000 + 1e-8) / 10000
        this.updateReadRatio(ratio)
        resolve(true)
      })
    })
  },

  // 中途停留三分钟才暂停，已达阅读比例或正在朗读时继续计时。
  isArticleIdle(now) {
    return (this.data.readRatio || 0) < REQUIRED_READ && !this.data.reading
      && now - (this.lastScrollAt || now) >= ARTICLE_IDLE_MS
  },

  // 在翻页、读满或开始朗读改变空闲判定前，丢弃上一段暂停时间。
  resumeArticleClock(now) {
    if (this.isArticleIdle(now)) this.lastHeartbeatTime = now
    if (this.data.pausedTip) this.setData({ pausedTip: false })
  },

  updateReadRatio(ratio) {
    if (ratio > this.data.readRatio) {
      if (ratio >= REQUIRED_READ) this.resumeArticleClock(Date.now())
      this.setData({ readRatio: ratio, readPercent: Math.floor(ratio * 100 + 1e-8) })
    }
  },

  scheduleMeasurement() {
    if (this.data.contentType !== 'article' || this._measureTimer || this._hidden || this._unloaded) return
    this._measureTimer = setTimeout(() => {
      this._measureTimer = null
      if (!this._coverPending) this.measureArticle()
    }, 100)
  },

  onCoverReady() {
    this._coverPending = false
    this.scheduleMeasurement()
  },

  onResize() { this.scheduleMeasurement() },

  onPageScroll() {
    if (this.data.contentType !== 'article') return
    const now = Date.now()
    this.resumeArticleClock(now)
    this.lastScrollAt = now
    this.scheduleMeasurement()
  },

  onReachBottom() {
    if (this.data.contentType === 'article') this.measureArticle()
  },

  parseContent(html, fontSizeRpx) {
    // 关怀模式下由调用方传入放大后的字号(rich-text 不继承页面 wxss,只能在行内样式里给)
    const size = fontSizeRpx || 32
    const style = `font-size:${size}rpx;line-height:2.1;color:#24211C;`
    // If already HTML, return as-is
    if (/<[a-z][\s\S]*>/i.test(html)) {
      // 外包一层容器让未写死字号的节点继承放大后的字号
      return `<div style="${style}">${html}</div>`
    }
    // Plain text → wrap in styled div so rich-text renders spaces & line breaks correctly
    const escaped = html
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>')
    return `<div style="white-space:pre-wrap;word-break:break-word;font-family:'Songti SC',STSong,SimSun,'宋体',serif;${style}">${escaped}</div>`
  },

  // ── 关怀模式:朗读全文 ──────────────────────────────────────────────

  onToggleReading() {
    if (this.data.reading) {
      tts.stopAll()
      this.setData({ reading: false })
      return
    }
    const text = this.data.readingText || tts.stripHtml((this.data.content && (this.data.content.body_text || this.data.content.body)) || '')
    if (!text) {
      wx.showToast({ title: '本文暂无正文可朗读', icon: 'none' })
      return
    }
    this.resumeArticleClock(Date.now())
    this.setData({ reading: true })
    // 长文按 500 字分块,播完一块自动取下一块
    tts.playChunks(tts.splitForTTS(text, 500), {
      onEnd: () => this.setData({ reading: false }),
      onError: (msg) => {
        this.setData({ reading: false })
        wx.showToast({ title: msg || '语音服务暂不可用', icon: 'none' })
      },
    })
  },

  stopHeartbeat() {
    if (this.data.contentType === 'video') {
      this.videoSampleAt = null
      this.flushVideoTime()
      return
    }
    if (this.heartbeatTimer) {
      // Send final heartbeat with actual elapsed time before stopping
      this.sendHeartbeat()
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  },

  sendHeartbeat(manual = false) {
    if (this.data.contentType === 'video') return this.flushVideoTime()
    if (this._owner != null && this._owner !== store.generation) return Promise.resolve(false)
    // 入队时就冻结本段时长，网络排队或切后台的时间不应计入。
    const now = Date.now()
    let elapsed = this.lastHeartbeatTime ? Math.max(0, Math.floor((now - this.lastHeartbeatTime) / 1000)) : 0
    this.lastHeartbeatTime = this.lastHeartbeatTime ? this.lastHeartbeatTime + elapsed * 1000 : now
    if (this.data.contentType === 'article') {
      const idle = this.isArticleIdle(now)
      if (!this._unloaded && idle !== this.data.pausedTip) this.setData({ pausedTip: idle })
      if (idle && !manual) return Promise.resolve(false)
      if (idle) elapsed = 0
    }
    return this.queueHeartbeat(elapsed)
  },

  // 文章、视频共用串行队列，避免旧响应覆盖新进度。
  queueHeartbeat(elapsed) {
    if (this._owner != null && this._owner !== store.generation) return Promise.resolve(false)
    const payload = {
      content_id: this.data.contentId,
      elapsed_seconds: Math.min(elapsed, 60),
      read_ratio: this.data.contentType === 'video' ? 0 : this.data.readRatio
    }
    if (this.data.taskId) payload.task_id = Number(this.data.taskId)
    const generation = store.generation
    const send = () => generation === store.generation && this.reportProgress(payload)
    this._heartbeatQueue = this._heartbeatQueue ? this._heartbeatQueue.then(send, send) : send()
    return this._heartbeatQueue
  },

  applyStudy(rec) {
    if (this.data.contentType === 'article') this.updateReadRatio(Number(rec.read_ratio) || 0)
    const studied = rec.studied_seconds == null ? rec.duration_seconds : rec.studied_seconds
    const required = rec.required_seconds || requiredSeconds(rec.target_seconds)
    this.setData({
      articleNeedText: fmtMinutes(required), videoNeedText: fmtMinutes(required),
      progressPercent: Math.round(rec.progress_percent), studiedSeconds: studied || 0,
      targetSeconds: rec.target_seconds || 0, studiedText: fmtMinutes(studied || 0),
      targetText: rec.target_seconds ? fmtMinutes(rec.target_seconds) : '',
      remainingText: durationText(rec), completed: rec.is_completed === true || rec.status === 'completed'
    })
  },

  async reportProgress(payload) {
    try {
      const res = await api.heartbeat(payload)
      const rec = res && (res.data || res)
      if (this._unloaded) return false
      if (rec && typeof rec.progress_percent !== 'undefined') {
        this.applyStudy(rec)
        return true
      }
    } catch (e) {
      // 定时心跳失败不打断阅读，手动提交时由调用方提示。
    }
    return false
  },

  // 播放事件只建立采样起点，不用定时器推断播放器仍在播放。
  onVideoPlay() {
    if (this.videoPlaying || this._hidden || this._unloaded || this.data.videoError) return
    this.videoPlaying = true
    this.videoSampleAt = Date.now()
  },

  onVideoProgress(e) {
    if (!this.videoPlaying || this._hidden || this._unloaded) return
    const position = e.detail.currentTime
    if (!Number.isFinite(position) || position < 0) return
    const now = Date.now()
    const gap = this.videoSampleAt == null ? 0 : now - this.videoSampleAt
    const advanced = position - this.videoPosition
    this.videoPosition = position
    this.videoSampleAt = now
    // 倍速只计真实经过的时间。允许两倍速和少量回调抖动，跳转只更新起点。
    if (gap <= 0 || gap > VIDEO_SAMPLE_GAP_MS || advanced <= 0 || advanced > 2 * gap / 1000 + 0.5) return
    this.videoPendingMs += gap
    if (this.videoPendingMs >= VIDEO_REPORT_MS) this.flushVideoTime()
  },

  flushVideoTime() {
    const seconds = Math.floor(this.videoPendingMs / 1000)
    if (!seconds) return Promise.resolve(false)
    this.videoPendingMs -= seconds * 1000
    return this.queueHeartbeat(seconds)
  },

  onVideoWaiting() {
    this.stopHeartbeat()
  },

  onVideoPause() {
    this.videoPlaying = false
    this.stopHeartbeat()
  },

  onVideoEnded() {
    this.onVideoPause()
    this.videoPosition = 0
    if (!this._hidden && !this._unloaded) wx.showToast({ title: '视频播放结束', icon: 'success' })
  },

  onVideoError() {
    this.onVideoPause()
    if (!this._unloaded) this.setData({ videoError: true })
  },

  // Handle external video URL
  onCopyVideoUrl() {
    const url = this.data.content?.video_url || ''
    if (url) {
      wx.setClipboardData({
        data: url,
        success() {
          wx.showToast({ title: '链接已复制，请在浏览器中打开', icon: 'none' })
        }
      })
    }
  },

  onOpenInBrowser() {
    const url = this.data.content?.video_url || ''
    if (url) {
      // Try to copy URL and prompt user to paste in browser
      wx.setClipboardData({
        data: url,
        success() {
          wx.showModal({
            title: '提示',
            content: '链接已复制到剪贴板，请打开手机浏览器粘贴访问',
            showCancel: false,
            confirmText: '我知道了'
          })
        }
      })
    }
  },

  // Mark article as complete manually
  async onMarkComplete() {
    if (this.data.submitting || this.data.completed || this.data.contentType !== 'article') return
    this.setData({ submitting: true })
    try {
      // 即使没有发生滚动（短文），也以点击当下的正文位置为准。
      const measured = await this.measureArticle()
      if (this._unloaded || this._hidden) return
      if (!measured && this.data.readRatio < REQUIRED_READ) {
        wx.showToast({ title: '正文还在加载，请稍后重试', icon: 'none' })
        return
      }
      const synced = await this.sendHeartbeat(true)
      if (this._unloaded || this._hidden) return
      if (!synced) {
        wx.showToast({ title: '进度同步失败，请重试', icon: 'none' })
        return
      }
    } finally {
      if (!this._unloaded) this.setData({ submitting: false })
    }
    if (this.data.completed) {
      wx.showToast({ title: '已完成学习', icon: 'success' })
      return
    }
    const need = Math.max(0, requiredSeconds(this.data.targetSeconds) - (this.data.studiedSeconds || 0))
    let tip = '请稍后再试'
    if (this.data.readRatio < REQUIRED_READ) {
      tip = '正文还没读完，继续往下看'
    } else if (need > 0) {
      tip = '还需学习约 ' + fmtMinutes(need)
    }
    wx.showToast({ title: tip, icon: 'none' })
  },

  // AI 助教：带着当前内容打开对话页（正文由后端按 content_id 自己取）
  onOpenAgent() {
    const { contentId, content } = this.data
    if (!contentId) return
    const title = (content && content.title) || ''
    wx.navigateTo({
      url: `/subpkg-ai/agent/index?content_id=${contentId}&title=${encodeURIComponent(title)}`
    })
  },

  onShareAppMessage() {
    return {
      title: this.data.content ? this.data.content.title : '学习内容',
      path: `/subpkg-learning/content-detail/index?content_id=${this.data.contentId}`
    }
  }
})
