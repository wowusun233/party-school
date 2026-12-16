const api = require('../../services/api')
const { formatDuration } = require('../../utils/util')
const { CONTENT_TYPE_MAP } = require('../../utils/constants')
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
    scrollTop: 0,
    reading: false,       // 关怀模式:是否正在朗读全文
    readingText: '',      // 待朗读纯文本(渲染后缓存,避免重复解析)
    speakParts: [],       // 按模块朗读:0 标题 → 1 正文
    speakIndex: -1,
    speakText: ''         // 兜底整段文案
  },

  heartbeatTimer: null,
  lastHeartbeatTime: 0,   // track actual elapsed time for accurate duration
  scrollProgress: 0,
  contentHeight: 0,
  viewportHeight: 0,
  lastScrollAt: 0,
  videoPlaying: false,     // 最近一次滚动时间(空闲判定)
  scrollHeightMeasured: 0,

  onLoad(options) {
    const contentId = options.content_id
    const taskId = options.task_id || ''
    if (contentId) {
      this.setData({ contentId, taskId })
      this.loadContent(contentId)
    }
  },

  onUnload() {
    this.stopHeartbeat()
    tts.stopAll()   // 离开页面必须停止朗读
  },

  onHide() {
    // Pause heartbeat when hidden but don't stop scrolling tracking
    this.stopHeartbeat()
  },

  onShow() {
    careModeUtil.applyCare(this)
    if (this.data.contentType === 'video' && this.videoPlaying && !this.heartbeatTimer) {
      this.lastHeartbeatTime = Date.now()
      this.startHeartbeat()
    }
    // 回到前台恢复文章计时（离开时暂停，避免后台挂机刷时长）
    if (this.data.contentType === 'article' && this.data.content && !this.heartbeatTimer) {
      this.lastScrollAt = Date.now()
      this.lastHeartbeatTime = Date.now()
      this.startArticleHeartbeat()
    }
  },

  async loadContent(id) {
    this.setData({ loading: true })
    try {
      const res = await api.getContentDetail(id)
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
        // 缓存可朗读的纯文本
        this.setData({ readingText: tts.stripHtml(articleBody) })
      }

      // Get viewport height (use new API)
      const windowInfo = wx.getWindowInfo()
      this.viewportHeight = windowInfo.windowHeight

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
        contentHeight: contentType === 'article' ? htmlNodes.length * 40 : 0
      })

      // 按模块朗读:0 标题+摘要 → 1 正文(与页面从上到下一致)
      const title = content.title || ''
      const body = tts.stripHtml(articleBody)
      this.setData({
        speakParts: [
          { text: title + (content.summary ? '。' + content.summary : '') + (title || content.summary ? '。' : '') },
          { text: body }
        ],
        speakText: (title ? title + '。' : '') + body
      })

      if (contentType === 'video') {
        // 视频计时只在真正播放时开始（onVideoPlay），避免打开页面就挂机刷时长
        this.videoPlaying = false
      } else if (contentType === 'article') {
        // 重置本次阅读状态，测量高度后开始计时
        this.lastScrollAt = Date.now()
        this.setData({ readRatio: 0, studiedSeconds: 0, pausedTip: false })
        setTimeout(() => this.measureArticleHeight(), 300)
        this.startArticleHeartbeat()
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

  // 首次渲染后测量正文总高度（scrollHeight 的兜底）
  measureArticleHeight() {
    wx.createSelectorQuery().in(this)
      .select('.article-scroll')
      .boundingClientRect()
      .selectAll('.article-scroll > view, .article-scroll > image')
      .boundingClientRect()
      .exec((res) => {
        const box = res && res[0]
        const children = (res && res[1]) || []
        if (box) this.viewportHeight = box.height
        const sum = children.reduce((acc, it) => acc + (it.height || 0), 0)
        if (sum > 0) this.scrollHeightMeasured = sum + 40 // 40rpx 内边距近似
      })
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

  // Video heartbeat - send every 10 seconds with actual elapsed time
  startHeartbeat() {
    this.stopHeartbeat()
    this.lastHeartbeatTime = Date.now()
    // Don't send immediately — wait for the first interval
    this.heartbeatTimer = setInterval(() => {
      this.sendHeartbeat()
    }, 10000)
  },

  stopHeartbeat() {
    if (this.heartbeatTimer) {
      // Send final heartbeat with actual elapsed time before stopping
      this.sendHeartbeat()
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  },

  async sendHeartbeat() {
    try {
      const now = Date.now()
      const actualElapsed = this.lastHeartbeatTime > 0
        ? Math.round((now - this.lastHeartbeatTime) / 1000)
        : 15
      this.lastHeartbeatTime = now

      // 空闲暂停：文章页 90 秒没滚动、也没在朗读 → 这一轮不计时
      if (this.data.contentType === 'article') {
        const idleMs = now - (this.lastScrollAt || now)
        const active = idleMs < 90000 || this.data.reading
        if (!active) {
          this.setData({ pausedTip: true })
          return
        }
        if (this.data.pausedTip) this.setData({ pausedTip: false })
      }

      const payload = {
        content_id: this.data.contentId,
        elapsed_seconds: Math.min(actualElapsed, 60),
        read_ratio: this.data.contentType === 'video' ? 0 : (this.data.readRatio || 0)
      }
      if (this.data.taskId) payload.task_id = parseInt(this.data.taskId)

      const res = await api.heartbeat(payload)
      const rec = res && (res.data || res)
      if (rec && typeof rec.progress_percent !== 'undefined') {
        this.setData({
          progressPercent: Math.round(rec.progress_percent),
          studiedSeconds: rec.duration_seconds || 0,
          targetSeconds: rec.target_seconds || 0,
          studiedText: fmtMinutes(rec.duration_seconds || 0),
          targetText: fmtMinutes(rec.target_seconds || 0),
          videoNeedText: fmtMinutes(Math.round((rec.target_seconds || 0) * 0.8)),
          completed: rec.status === 'completed'
        })
      }
    } catch (e) {
      // 静默失败：心跳失败不影响阅读
    }
  },

  // Article scroll tracking — 只上报"滚到哪儿"，进度由服务端算
  onArticleScroll(e) {
    const d = (e && e.detail) || {}
    const scrollTop = d.scrollTop || 0
    this.lastScrollAt = Date.now()
    if (this.data.pausedTip) this.setData({ pausedTip: false })

    const viewport = this.viewportHeight || 0
    const total = d.scrollHeight || this.scrollHeightMeasured || this.contentHeight
    if (!total || !viewport) return

    const ratio = Math.min(1, Math.max(0, (scrollTop + viewport) / total))
    // 只增不减：回滚不应该把进度减掉
    if (ratio > (this.data.readRatio || 0) + 0.003) {
      this.setData({ readRatio: Math.round(ratio * 1000) / 1000 })
    }
  },

  // Video playback events
  onVideoPlay() {
    this.videoPlaying = true
    this.lastHeartbeatTime = Date.now()
    this.startHeartbeat()
  },

  onVideoPause() {
    this.videoPlaying = false
    this.stopHeartbeat()
  },

  onVideoEnded() {
    this.videoPlaying = false
    this.stopHeartbeat()      // 停止计时并补发最后一次心跳
    this.sendHeartbeat()      // 再补一次，确保播放时长入账
    wx.showToast({ title: '视频播放结束', icon: 'success' })
  },

  onVideoError() {
    // Video failed to load — switch to external link fallback
    this.stopHeartbeat()
    this.setData({ videoError: true })
  },

  onVideoProgress(e) {
    // 拖动进度条不再改变"完成进度"：进度只由真实观看时长决定（服务端心跳计算）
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
    // 完成与否由服务端判定：这里只触发一次心跳并取回真实进度
    await this.sendHeartbeat()
    if (this.data.completed) {
      wx.showToast({ title: '已完成学习', icon: 'success' })
      return
    }
    const need = Math.max(0, (this.data.targetSeconds || 0) - (this.data.studiedSeconds || 0))
    let tip = '请稍后再试'
    if ((this.data.readRatio || 0) < 0.9) {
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
