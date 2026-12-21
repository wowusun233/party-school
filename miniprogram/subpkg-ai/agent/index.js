const { answerTable } = require('../../utils/answer-table')
const credentials = require('../../services/session-credentials')
const store = require('../../stores/userStore')
const { authorized } = require('../../services/session')
const api = require('../../services/api')
const config = require('../../config/index')
const careModeUtil = require('../../utils/care-mode')
const { learningIntent, answerLearning, TASK_FOLLOWUPS } = require('../../services/personal-assistant')

// 首屏引导问题：固定三条（便宜、快）
const QUICK_ASKS = [
  '用三句话总结这份材料',
  '这份材料有哪些关键提法',
  '帮我列一个学习要点清单',
]

// 打字机节奏：后端可能一瞬间把整段推过来，如果直接贴上去，用户连「停止生成」都来不及点。
// 这里把收到的内容先攒起来，按固定节奏逐字显示：
//   50ms 一帧 × 每帧 2 字 ≈ 40 字/秒 ≈ 一秒两行（气泡一行约 20 字）
const REVEAL_INTERVAL = 50
const REVEAL_CHARS = 2
const REVEAL_BACKLOG = 200        // 积压超过这个字数就加速，避免尾巴拖太久
const REVEAL_CHARS_FAST = 8

Page({
  // care-mode:关怀模式主题;voice-input:话筒键的事件编排(录音/授权/上传在 utils/asr.js)
  behaviors: [
    require('../../behaviors/care-mode'),
    require('../../behaviors/voice-input'),
  ],
  onShow() {
    if (this._owner != null && this._owner !== store.generation) {
      this.stopNetwork()
      this.clearReveal()
      this.setData({messages: [], sending: false, input: ''})
      this._reportId = null
    }
    this._owner = store.generation
    careModeUtil.applyCare(this)
  },

  data: {
    contentId: '',
    scope: '',
    quickAsks: QUICK_ASKS,
    // [{ id, role, content, failed, stopped, streaming, followups, followupsOpen, followupsLoading }]
    messages: [],
    input: '',
    inputFocus: false,
    sending: false,
    scrollIntoView: '',
    maxLen: 300,
    recording: false,   // 正在录音:输入栏的话筒键变红、占位文案跟着变
  },

  requestTask: null,
  streamBuffer: '',   // 未处理的 NDJSON 残片
  byteBuffer: [],     // 未解码完的字节（一个汉字 3 字节，可能被拆到两个分片里）
  pendingText: '',    // 已收到但还没显示出来的文字
  revealTimer: null,  // 打字机计时器
  networkDone: false, // 网络流是否已经结束（结束后仍在放动画）
  streamIndex: -1,
  aborted: false,     // 用户点了「停止生成」：此时请求中断属于预期行为，不能触发兜底重发

  onLoad(options) {
    this._owner = store.generation
    const channel = this.getOpenerEventChannel && this.getOpenerEventChannel()
    if (channel && channel.on) channel.on('studyPrompt', (prompt) => {
      if (prompt && typeof prompt === "object" && prompt.text) { this._reportId = prompt.reportId; prompt = prompt.text }
      if (typeof prompt === 'string' && prompt.trim()) this.send(prompt)
    })
    this.setData({
      contentId: options.content_id || '',
      scope: decodeURIComponent(options.title || ''),
    })
  },

  onUnload() {
    this.stopNetwork()
    this.clearReveal()
    this.abortRecording()
  },

  // 切后台/被别的页面盖住:立刻停录音并**丢弃** —— 否则麦克风会一直开着,
  // 用户回来还会看到一条"凭空冒出来"的识别结果(设计文档里点名的必须处理项)
  onHide() {
    this.abortRecording()
  },

  // ── 语音输入 ─────────────────────────────────────────────────────────
  // onMicStart / onMicEnd / onMicCancel / onToggleVoiceMode / abortRecording / handleRecorded
  // 都来自 behaviors/voice-input.js(三页共用);录音、授权、上传、截断在 utils/asr.js。
  // 本页唯一的不同:识别结果回填到 input,并**切回打字态** ——
  //   语音态里输入框是隐藏的,不回切用户就看不到识别结果(关怀版用"待确认"卡片是另一条路)。
  //   顺带把焦点给输入框,刚说完就能改字(与 onPickSuggestion 同一套 focus 复位写法)。
  applyVoiceText(text) {
    this.setData({ voiceMode: false, input: text, inputFocus: true })
    setTimeout(() => this.setData({ inputFocus: false }), 300)
  },

  onInput(e) {
    this.setData({ input: e.detail.value })
  },

  onSend() {
    const text = (this.data.input || '').trim()
    if (!text) return
    this.send(text)
  },

  async send(text) {
    if (this.data.sending) return

    this._readingHistory = false
    const userMsg = { id: `u${Date.now()}`, role: 'user', content: text }
    const aiId = `a${Date.now()}`
    // sources/sourcesOpen: RAG 检索到的原文出处。默认收起 —— 折叠区只是「万一想核对」的入口，
    // 不该把答案挤下去；空数组时 wxml 整块不渲染。
    const aiMsg = {
      id: aiId,
      role: 'assistant',
      content: '',
      streaming: true,
      sources: [],
      sourcesOpen: false,
    }
    const messages = [...this.data.messages, userMsg, aiMsg]

    this.streamBuffer = ''
    this.byteBuffer = []
    this.pendingText = ''
    this.networkDone = false
    this.aborted = false
    this.streamIndex = messages.length - 1

    this.setData({ messages, input: '', sending: true })
    this.scrollToBottom()

    const generation = store.generation
    // Article/material Q&A retains its own assistant and references.
    const kind = this.data.contentId ? '' : learningIntent(text)
    if (kind) {
      const index = this.streamIndex
      const current = () => !this.aborted && generation === store.generation && this.data.messages[index]?.id === aiId
      try {
        const result = await answerLearning(text, kind)
        if (!current()) return
        this.patchMessage(index, { content: result.reply, actions: result.actions,
          followups: result.followups || [], answerKind: kind })
        this.finalizeStream()
      } catch (_) {
        if (!current()) return
        this.patchMessage(index, { content: kind === 'tasks' ? '学习任务暂时无法读取，请稍后重试。' : '学习计划暂时无法整理，请稍后重试。',
          failed: true, answerKind: kind, followups: kind === 'tasks' ? TASK_FOLLOWUPS : [] })
        this.finalizeStream()
      }
      return
    }
    try {
      await this.startStream()
    } catch (err) {
      // 用户点「停止生成」时 abort 也会让请求 fail —— 这种情况绝不能走兜底，
      // 否则刚停掉的答案会被非流式接口重新拉一遍、整段糊上来
      if (this.aborted || generation !== store.generation) return
      // 基础库不支持分块、或流式请求失败：回退非流式接口
      await this.fallbackNonStream()
    }
  },

  // ── 流式请求：POST /ai/chat/stream（NDJSON 分块） ──────────────────────
  startStream() {
    return new Promise((resolve, reject) => {
      const token = credentials.getAccess()
      const task = authorized({
        url: `${config.apiBase}/ai/chat/stream`,
        method: 'POST',
        data: {
          content_id: this.data.contentId ? Number(this.data.contentId) : undefined,
          messages: this.historyForRequest(), hidden_recommendations: require('../../services/recommendations').hiddenIds(), report_id: this._reportId,
          // source 让统计页能分开看"助教页"和"底部助手"的用量
          source: 'tutor',
        },
        header: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        enableChunked: true,
        success: (res) => {
          // 分块模式下 success 在流结束后触发；HTTP 错误要单独标出来
          if (res && res.statusCode >= 400) {
            this.networkDone = true
            this.patchMessage(this.streamIndex, {
              content: res.statusCode === 401 ? '登录已过期，请重新进入' : 'AI 助教暂时不可用，请稍后再试。',
              failed: true,
            })
            this.finalizeStream()
            resolve()
            return
          }
          this.onNetworkDone()
          resolve()
        },
        fail: (err) => reject(err || new Error('stream-failed')),
      })

      if (typeof task.onChunkReceived !== 'function') {
        task.abort()
        reject(new Error('chunked-unsupported'))
        return
      }

      this.requestTask = task
      task.onChunkReceived((res) => this.onChunk(res.data))
    })
  },

  onChunk(arrayBuffer) {
    if (this.aborted) return // 已停止：迟到的分片一律丢弃
    this.streamBuffer += this.decodeChunk(arrayBuffer)
    const lines = this.streamBuffer.split('\n')
    this.streamBuffer = lines.pop() || '' // 最后一段可能是半行，留到下次

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      let payload
      try {
        payload = JSON.parse(trimmed)
      } catch (err) {
        continue // 半个 JSON 或脏分片直接跳过，不影响整体
      }
      if (payload.type === 'delta' && payload.text) {
        this.pendingText += payload.text
        this.scheduleReveal()
      } else if (payload.type === 'action' && require('../../utils/ai-pages').isAllowed(payload.path)) {
        const item = this.data.messages[this.streamIndex]
        this.patchMessage(this.streamIndex, { actions: (item.actions || []).concat(payload) })
      } else if (payload.type === 'sources' && Array.isArray(payload.items)) {
        // 参考资料来源：[{content_id, title, heading, text, score}]，后端在 done 之前发。
        // 它不参与打字机（不是正文），直接挂到消息上；items 非数组就是脏数据，忽略即可，
        // 不能让一个坏事件打断整轮对话。
        this.patchMessage(this.streamIndex, { sources: payload.items })
      } else if (payload.type === 'error') {
        this.pendingText = ''
        this.networkDone = true
        this.patchMessage(this.streamIndex, { failed: true, content: payload.message || 'AI 生成中断' })
        this.finalizeStream()
      }
    }
  },

  // 网络结束：不立刻把剩下的全贴出来，交给打字机继续放完
  onNetworkDone() {
    this.networkDone = true
    if (this.pendingText) {
      // 内容都已收到，加速收尾；此时停止按钮仍然可用
      this.scheduleReveal()
    } else if (!this.revealTimer) {
      this.finalizeStream()
    }
  },

  // ── 打字机 ───────────────────────────────────────────────────────────
  scheduleReveal() {
    if (this.revealTimer) return
    this.revealTimer = setInterval(() => this.tickReveal(), REVEAL_INTERVAL)
  },

  tickReveal() {
    const idx = this.streamIndex
    const msg = this.data.messages[idx]
    if (!msg) {
      this.clearReveal()
      return
    }
    if (!this.pendingText) {
      if (this.networkDone) this.finalizeStream()
      return
    }
    if (this.networkDone && answerTable(this.pendingText)) {
      this.patchMessage(idx, { content: (msg.content || '') + this.pendingText })
      this.finalizeStream()
      this.scrollToBottom()
      return
    }
    // 网络已经结束时加速播完（内容都已收到，没必要再慢悠悠地放）
    const step = (this.networkDone || this.pendingText.length > REVEAL_BACKLOG)
      ? REVEAL_CHARS_FAST
      : REVEAL_CHARS
    const take = this.pendingText.slice(0, step)
    this.pendingText = this.pendingText.slice(step)
    this.patchMessage(idx, { content: (msg.content || '') + take })
    this.scrollToBottom()
  },

  clearReveal() {
    if (this.revealTimer) {
      clearInterval(this.revealTimer)
      this.revealTimer = null
    }
  },

  finalizeStream() {
    this.clearReveal()
    const idx = this.streamIndex
    const msg = this.data.messages[idx]
    if (msg && !msg.content) {
      this.patchMessage(idx, { content: 'AI 这次没有返回内容，请再问一次。', failed: true })
    }
    if (msg) this.patchMessage(idx, { streaming: false, table: answerTable(msg.content) })
    this.networkDone = false
    this.pendingText = ''
    this.setData({ sending: false })
  },

  // 停止生成：已经显示出来的文字原样保留，还没显示的内容一律不再显示
  // （两个阶段都成立：网络还在推、或网络已结束但动画还在放）
  onStopStream() {
    if (!this.data.sending) return

    this.stopNetwork()   // 中断请求（已经结束的话是空操作）
    this.clearReveal()   // 停掉打字机
    this.pendingText = '' // 丢弃尚未显示的内容
    this.networkDone = false

    const idx = this.streamIndex
    const msg = this.data.messages[idx]
    if (msg) {
      this.patchMessage(idx, { streaming: false, stopped: true })
      if (!msg.content) this.patchMessage(idx, { content: '（已停止，未生成内容）', failed: true })
    }
    this.setData({ sending: false })
    wx.showToast({ title: '已停止生成', icon: 'none' })
  },

  stopNetwork() {
    this.aborted = true
    if (this.requestTask) {
      try {
        this.requestTask.abort()
      } catch (err) {
        // 忽略：请求可能已经结束
      }
      this.requestTask = null
    }
  },

  // 兜底：非流式接口（基础库不支持分块时）
  async fallbackNonStream() {
    const idx = this.streamIndex
    this.networkDone = true
    try {
      const res = await api.chatWithAgent({
        content_id: this.data.contentId ? Number(this.data.contentId) : undefined,
        messages: this.historyForRequest(), hidden_recommendations: require('../../services/recommendations').hiddenIds(), report_id: this._reportId,
        // source 让统计页能分开看"助教页"和"底部助手"的用量
        source: 'tutor',
      })
      const reply = (res && res.reply) || ''
      if (this.aborted || this._owner !== store.generation) return
      if (res) this.patchMessage(idx, { sources: res.sources || [], actions: res.actions || [] })
      this.pendingText = reply
      if (reply) {
        this.scheduleReveal() // 兜底路径同样走打字机，手感一致
      } else {
        this.patchMessage(idx, { content: 'AI 这次没有返回内容，请再问一次。', failed: true })
        this.finalizeStream()
      }
    } catch (err) {
      this.patchMessage(idx, { content: 'AI 助教暂时不可用，请稍后再试。', failed: true, streaming: false })
      this.finalizeStream()
    }
  },

  // ── 推荐追问：点开才请求（省 token） ─────────────────────────────────
  async onToggleFollowups(e) {
    const index = Number(e.currentTarget.dataset.index)
    const msg = this.data.messages[index]
    if (!msg) return

    if (msg.followups && msg.followups.length) {
      this.patchMessage(index, { followupsOpen: !msg.followupsOpen })
      return
    }
    if (msg.followupsLoading) return

    this.patchMessage(index, { followupsLoading: true, followupsOpen: true })
    try {
      const res = await api.getFollowups({
        content_id: this.data.contentId ? Number(this.data.contentId) : undefined,
        question: this.lastQuestionBefore(index),
        answer: msg.content,
      })
      const items = (res && res.items) || []
      this.patchMessage(index, { followups: items, followupsLoading: false })
    } catch (err) {
      this.patchMessage(index, { followups: [], followupsLoading: false })
    }
  },

  // 点建议问题（空态三条 / 「更多问题」三条）：只填进输入框（可以改完再发），不直接发起提问
  onPickSuggestion(e) {
    const text = e.currentTarget.dataset.text
    if (!text) return
    this.setData({ input: text, inputFocus: true })
    // 聚焦标记要复位，否则连续点第二条不会再触发聚焦
    setTimeout(() => this.setData({ inputFocus: false }), 300)
  },

  // ── 工具方法 ─────────────────────────────────────────────────────────
  historyForRequest() {
    return this.data.messages
      .filter(m => m.content && m.content.trim())
      .map(m => ({ role: m.role, content: m.content }))
  },

  lastQuestionBefore(index) {
    for (let i = index - 1; i >= 0; i--) {
      const m = this.data.messages[i]
      if (m.role === 'user' && m.content) return m.content
    }
    return ''
  },

  // 分块是 ArrayBuffer，且一个汉字（3 字节）可能被拆到两个分片里，
  // 所以按字节缓冲 + 手动 UTF-8 解码，遇到不完整的多字节序列就留到下一片再解。
  decodeChunk(data) {
    let incoming
    if (typeof data === 'string') {
      incoming = []
      for (let i = 0; i < data.length; i++) incoming.push(data.charCodeAt(i) & 0xFF)
    } else {
      incoming = Array.prototype.slice.call(new Uint8Array(data))
    }

    const bytes = this.byteBuffer.concat(incoming)
    let cut = bytes.length
    let i = bytes.length - 1
    let back = 0
    while (i >= 0 && back < 4 && (bytes[i] & 0xC0) === 0x80) {
      i -= 1
      back += 1
    }
    if (i >= 0 && (bytes[i] & 0x80) !== 0) {
      const lead = bytes[i]
      let need = 2
      if ((lead & 0xF0) === 0xF0) need = 4
      else if ((lead & 0xE0) === 0xE0) need = 3
      const available = bytes.length - i
      cut = available >= need ? bytes.length : i
    }
    this.byteBuffer = bytes.slice(cut)
    return this.utf8Decode(bytes.slice(0, cut))
  },

  utf8Decode(byteArray) {
    let out = ''
    let i = 0
    while (i < byteArray.length) {
      const b = byteArray[i]
      if (b < 0x80) {
        out += String.fromCharCode(b)
        i += 1
      } else if ((b & 0xE0) === 0xC0) {
        out += String.fromCharCode(((b & 0x1F) << 6) | (byteArray[i + 1] & 0x3F))
        i += 2
      } else if ((b & 0xF0) === 0xE0) {
        out += String.fromCharCode(
          ((b & 0x0F) << 12) | ((byteArray[i + 1] & 0x3F) << 6) | (byteArray[i + 2] & 0x3F)
        )
        i += 3
      } else {
        const cp =
          ((b & 0x07) << 18) |
          ((byteArray[i + 1] & 0x3F) << 12) |
          ((byteArray[i + 2] & 0x3F) << 6) |
          (byteArray[i + 3] & 0x3F)
        const u = cp - 0x10000
        out += String.fromCharCode(0xD800 + (u >> 10), 0xDC00 + (u & 0x3FF))
        i += 4
      }
    }
    return out
  },

  patchMessage(index, patch) {
    const data = {}
    Object.keys(patch).forEach((key) => {
      data[`messages[${index}].${key}`] = patch[key]
    })
    this.setData(data)
  },

  onRegenerate(e) {
    const text = this.lastQuestionBefore(Number(e.currentTarget.dataset.index))
    if (text && !this.data.sending) this.send(text)
  },

  onActionTap(e) {
    const {path, params} = e.currentTarget.dataset
    require('../../utils/ai-pages').goto(path, params)
  },
  onReadHistory() { this._readingHistory = true },
  onFollowLatest() { this._readingHistory = false },
  scrollToBottom() {
    if (this._readingHistory) return
    const list = this.data.messages
    const last = list[list.length - 1]
    if (last) this.setData({ scrollIntoView: `msg-${last.id}` })
  },

  onCopy(e) {
    const content = e.currentTarget.dataset.content
    if (content) {
      wx.setClipboardData({
        data: content,
        success: () => wx.showToast({ title: '已复制', icon: 'none' }),
      })
    }
  },

  // ── 参考资料（RAG 引用）────────────────────────────────────────────────
  // 折叠状态存在消息上（每条答案各自记），不用单独的 expandedId ——
  // 这样「开启新话题」清空 messages 时它自然一起没了，没有第二份状态要同步。
  onToggleSources(e) {
    const index = Number(e.currentTarget.dataset.index)
    const msg = this.data.messages[index]
    if (!msg) return
    this.patchMessage(index, { sourcesOpen: !msg.sourcesOpen })
  },

  // 点条目跳原文：与「参考资料」一起构成闭环（答案 → 出处 → 正文）
  onSourceTap(e) {
    const contentId = Number(e.currentTarget.dataset.contentId)
    if (!contentId) return
    wx.navigateTo({ url: `/subpkg-learning/content-detail/index?content_id=${contentId}&quote=` + encodeURIComponent(String(e.currentTarget.dataset.quote || '').slice(0,100)) })
  },

  onNewTopic() {
    if (!this.data.messages.length) return
    wx.showModal({
      title: '开启新话题',
      content: '清空当前对话，重新开始？',
      success: (res) => {
        if (res.confirm) this.setData({ messages: [] })
      },
    })
  },
})
