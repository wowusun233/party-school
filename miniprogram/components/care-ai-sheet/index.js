const { answerTable } = require('../../utils/answer-table')
/**
 * 关怀版 AI 助手面板（打字版）。
 *
 *  为什么不复用标准版的 components/ai-float：
 *    ai-float 是"悬浮球 + 跨页常驻 + 拖拽吸附 + globalData 存会话"，
 *    关怀版是"一屏一件事、面板跟着页面走"，形态完全不同，硬套两边都别扭。
 *
 *  与标准版共用个人学习计划/任务和跳转白名单，其余问题仍走 /ai/chat/stream。
 *  关怀版只调整字号和输入方式，不更改数据口径。
 *
 *  自定义方法一律写在 methods 里 —— 写在定义顶层会被框架丢弃（本项目踩过）。
 */
const careModeUtil = require('../../utils/care-mode')
const userStore = require('../../stores/userStore')
const { streamNdjson } = require('../../utils/stream')
const { isAllowed, goto } = require('../../utils/ai-pages')
const tts = require('../../utils/tts')
const { learningIntent, answerLearning, TASK_FOLLOWUPS } = require('../../services/personal-assistant')
// 拖拽/吸附的几何计算直接复用标准版那份纯函数（已经过 42 项测试）—— 不重复实现。
const geoUtil = require('../../utils/ai-float')

// 关怀版的球比标准版大:老人手指粗,点得准更重要。
const CARE_BALL_SIZE = 64

// 打字机节奏：后端可能一次把整段推过来，直接贴上去会"啪"地整段出现。
// 先攒进 _pending，再按固定节奏吐字（与 agent 页 / ai-float 同一套）。
const REVEAL_INTERVAL = 50
const REVEAL_CHARS = 2
const REVEAL_CHARS_FAST = 8
const REVEAL_BACKLOG = 200

Component({
  properties: { inlineEntry: { type: Boolean, value: false } },
  // 语音输入的编排(按住/松开/滑出丢弃、上传、回填)来自 behaviors/voice-input.js;
  // 本组件只需要覆写 beforeVoiceStart(录音前先停掉语音播报,免得抢麦克风)。
  behaviors: [require('../../behaviors/voice-input')],

  data: {
    careMode: false,
    open: false,
    dismissed: false,   // 球被 ✕ 关掉（离开这一页再回来会恢复）
    messages: [],
    draft: '',
    sending: false,
    scrollTarget: '',
    ballX: 0,
    ballY: 180,
    voiceMode: true,    // 关怀版默认语音优先(老人打字慢);右上角可切回打字
    // 依据：RAG 检索到的出处，平铺一行（关怀模式**不做折叠**，老人不会去点）。
    //  单个字段而不是挂在消息上：关怀版只保留"这一条答案的依据"，不留历史。
    basisLine: '',
    // 快捷问句手动展开开关:没有对话时它们本来就展开;一旦有了对话就收起,
    // 点「常用问题」这颗小胶囊才再展开(见 wxml 的显示条件)
    quickOpen: false,
    taskContext: false,
    taskFollowups: TASK_FOLLOWUPS,
  },

  lifetimes: {
    attached() {
      this.setData({ careMode: !!careModeUtil.getCareState().careMode })
      this.placeBall()
      this._accountGeneration = userStore.generation
      this._alive = true
    },
    detached() {
      // 流式回调可能在页面切走之后才到 —— 用 _alive 守卫 setData
      this._alive = false
      this.abortRecording()   // 组件销毁:正在录音必须停掉并丢弃,否则麦克风一直开着
      if (this._conn && this._conn.abort) {
        try { this._conn.abort() } catch (e) {}
        this._conn = null
      }
      this.clearReveal()
    }
  },

  /**
   *  这个必须有 —— 漏了它会出现"点了「AI助手」面板不弹"：
   *   进入关怀模式的路径是「我的」→ 点「关怀版」→ switchTab 到首页。
   *   首页是已加载的页面，组件不会重新 attached，只走 pageLifetimes.show。
   *   没有这个钩子，careMode 就停在标准模式时读到的 false，
   *   面板的 wx:if="{{careMode}}" 永远不成立 —— 点了完全没反应。
   *   （ai-float 一开始就有这个钩子，本组件第一版漏了。）
   */
  pageLifetimes: {
    show() {
      this.refreshCare()
    },
    // 切到别的 tab / 页面被盖住:正在录音必须先停掉并丢弃。
    // ⚠️ tab 页不会被销毁,只靠 detached 不够 —— 否则麦克风会一直开着。
    hide() {
      this.abortRecording()
    }
  },

  methods: {
    /**
     * 重新读一次 careMode。
     *  在**同一个页面**上切换关怀模式时 `pageLifetimes.show` 不触发，
     *    组件的 careMode 会停在旧值。首页那个「标准版」按钮正是这种场景（它不切页）。
     */
    refreshCare() {
      if (this._accountGeneration !== userStore.generation) {
        this._accountGeneration = userStore.generation
        if (this._conn && this._conn.abort) this._conn.abort()
        this.clearReveal()
        this._pending = ''
        this.setData({ open: false, messages: [], draft: '', sending: false, basisLine: '', taskContext: false })
      }
      const care = !!careModeUtil.getCareState().careMode
      // 切回标准模式时顺手把面板关掉，免得它悬在那儿
      //  dismissed 也复位：球被 ✕ 关掉后，离开这页再回来应该重新出现 ——
      //    否则在子包页上（那页没有底部 AI 按钮）就再也找不到 AI 入口了。
      this.setData({
        careMode: care,
        open: care ? this.data.open : false,
        dismissed: false
      })
    },

    /** 球的可拖拽范围 */
    geo() {
      const info = wx.getWindowInfo()
      return {
        areaW: info.windowWidth,
        areaH: info.windowHeight,
        ballSize: CARE_BALL_SIZE,
        margin: geoUtil.MARGIN
      }
    },

    /**
     * 球的初始位置：**吸右边、纵向落在屏幕中下部**。
     *  原来给的是固定 y=180 —— 在关怀版首页正好压在红色渐变区的「复习」图标上（用户截图反馈）。
     *    改成按实际屏高算：0.55 处已经在渐变区（约 300pt）之下了，不会盖住那三个主功能。
     */
    placeBall() {
      const g = this.geo()
      const y = Math.round(g.areaH * 0.55)
      const pos = geoUtil.clampPos({ x: g.areaW, y }, g)
      this.setData({ ballX: pos.x, ballY: pos.y })
    },

    /** 球右上角的小 ✕：把球收起来（离开这一页再回来会恢复，不会永久消失） */
    onDismissBall() {
      this.setData({ dismissed: true })
    },

    /**
     * 拖拽中。
     *  这里**绝对不要 setData** —— movable-view 的 x/y 绑在 ballX/ballY 上,
     *   拖拽时每帧 setData 会反过来重设它的位置,和手指打架(球跟不上手指、松手吸附失效)。
     *   只把坐标记在实例字段,松手时一次性落位。标准版踩过这个坑,这里直接照正确写法来。
     */
    onBallMove(e) {
      this._dragPos = { x: e.detail.x, y: e.detail.y }
    },

    /** 松手:吸附到最近一侧(左/右),高度保留 */
    onBallEnd() {
      const raw = this._dragPos || { x: this.data.ballX, y: this.data.ballY }
      this._dragPos = null
      const pos = geoUtil.snapPos(raw, this.geo())
      this.setData({ ballX: pos.x, ballY: pos.y })
    },

    openForRecommendations(context) {
      this.open()
      if (this.data.sending) return wx.showToast({ title: '请等当前回答完成', icon: 'none' })
      this.setData({ voiceMode: false })
      this.onSend({ recommendation: context })
    },

    open() {
      this.setData({ open: true })
    },

    onClose() {
      this.abortRecording()   // 收起面板时正在录音 → 停掉并丢弃(否则"关了还在录")
      this.setData({ open: false })
    },

    /** 「重说」:丢掉这次识别结果,回到「按住 说话」待机态。 */
    onDiscardDraft() {
      this.setData({ draft: '' })
    },

    /**
     * 「常用问题」:有对话后快捷问句默认收起(把 414px 让给回答),点它再展开,再点收起。
     * ⚠️ 显示条件只在 wxml 里写了一份(`quickOpen || (messages.length === 0 && !draft)`),
     *    这里只翻转开关 —— 别在 js 里再维护一个 showQuick,两份条件迟早漂移。
     */
    onToggleQuick() {
      this.setData({ quickOpen: !this.data.quickOpen })
    },

    /**
     * 录音前的互斥:语音播报和录音会抢麦克风/扬声器。
     * 这是 behaviors/voice-input.js 留的可选钩子(标准版/AI 助教页没有播报,不需要)。
     */
    beforeVoiceStart() {
      tts.stopAll()
    },

    onInput(e) {
      this.setData({ draft: e.detail.value })
    },

    /** 常用问句：填进输入框并直接发（关怀版就是要点一下就问） */
    onQuick(e) {
      const q = e.currentTarget.dataset.q || ''
      if (!q) return
      this.setData({ draft: q })
      this.onSend()
    },

    onRetry(e) {
      const q = this.data.messages[Number(e.currentTarget.dataset.index) - 1]
      if (!q || q.role !== 'user' || this.data.sending) return
      if (this.data.draft) return wx.showToast({ title: '请先处理输入框中的内容', icon: 'none' })
      this.setData({ draft: q.content })
      this.onSend({ recommendation: q.recommendation })
    },

    onSend(event = {}) {
      const rec = event.recommendation
      const text = String(rec ? rec.question : this.data.draft || '').trim()
      if (!text || this.data.sending) return
      this._readingHistory = false
      const turn = this._turn = (this._turn || 0) + 1
      const generation = userStore.generation
      const kind = rec && rec.ids && rec.ids.length ? '' : learningIntent(text)
      // basisLine 必须在**发问前**清空，不能放在 finish() 里：
      //   sources 事件先于 done 到达，而 finish() 是在 done 之后（打字机放完）才执行，
      //   在 finish() 里清会把刚拿到的依据立刻擦掉。
      //   发问前清空同时还保证旧答案的依据不会挂到新答案下面。
      this.setData({ draft: '', basisLine: '' })
      this._pending = ''
      this._streamDone = false

      const messages = this.data.messages.concat([
        { role: 'user', content: text, recommendation: rec || null },
        { role: 'assistant', content: '' }
      ])
      this.setData({ messages, sending: true, taskContext: kind === 'tasks' })
      this.scrollToBottom()

      if (kind) {
        const current = () => this._alive && turn === this._turn && generation === userStore.generation
        return answerLearning(text, kind).then(result => {
          if (!current()) return
          this.appendToLast(result.reply)
          result.actions.forEach(item => this.attachAction(item))
          this.finish()
        }).catch(() => {
          if (current()) this.finish(kind === 'tasks' ? '学习任务暂时无法读取，请稍后重试。' : '学习计划暂时无法整理，请稍后重试。')
        })
      }

      // 只发有内容的消息（空的那条助手占位不能发出去）
      // source 告诉后端这条对话来自哪个入口 —— 统计页要分渠道看用量（关怀版单独一档）。
      const payload = { hidden_recommendations: require('../../services/recommendations').hiddenIds(),
        messages: messages
          .filter((m) => m.content && String(m.content).trim())
          .map((m) => ({ role: m.role, content: m.content })),
        source: 'care'
      }

      if (rec) {
        payload.recommendation_ids = rec.ids
        // 旧服不识别推荐上下文，直接使用当前卡片的可验证记录，避免把编号解释成知识库片段。
        if (rec.legacy && rec.fallback) {
          require('../../services/recommendations').legacyAnswer(rec, 'care').then(answer => {
            if (!answer || !this._alive || turn !== this._turn) return
            this.appendToLast(answer)
            this.finish()
          })
          return
        }
      }
      const conn = streamNdjson({
        url: '/ai/chat/stream',
        data: payload,
        onDelta: (piece) => this.pushDelta(piece),
        onAction: (action) => this.attachAction(action),
        onSources: (items) => {
          // 关怀模式不展示片段、也不做折叠 —— 老人不会去点开，只留「依据：…」一行。
          // 取第一条（后端已按相关度排序）。
          if (!this._alive) return
          const first = (items && items[0]) || null
          if (first) this.setData({ basisLine: `依据：${first.heading || first.title}` })
        },
        onDone: () => { this._streamDone = true; if (!this._pending) this.finish() },
        onError: (err) => this.fallbackChat(payload, (err && err.message) || '')
      })
      this._conn = conn
      if (conn && conn.unsupported) this.fallbackChat(payload, '')
    },

    /**
     * 打字机吐字。
     * 后端可能一次推一大段，直接贴会整段蹦出来，没有"在回答"的感觉。
     */
    pushDelta(piece) {
      this._pending = (this._pending || '') + piece
      if (this._revealTimer) return
      this._revealTimer = setInterval(() => {
        const buf = this._pending || ''
        if (!buf) {
          this.clearReveal()
          if (this._streamDone) this.finish()
          return
        }
        // 结构化查询一次返回完整表格，避免逐字展示分隔符。
        if (this._streamDone && answerTable(buf)) {
          clearInterval(this._revealTimer)
          this._revealTimer = null
          this._pending = ''
          this.appendToLast(buf)
          this.finish()
          return
        }
        const n = buf.length > REVEAL_BACKLOG ? REVEAL_CHARS_FAST : REVEAL_CHARS
        const take = buf.slice(0, n)
        this._pending = buf.slice(n)
        this.appendToLast(take)
      }, REVEAL_INTERVAL)
    },

    clearReveal() {
      if (this._revealTimer) {
        clearInterval(this._revealTimer)
        this._revealTimer = null
      }
    },

    /** 往最后一条助手消息追加文字。 组件已 detach 就不再 setData */
    appendToLast(text) {
      if (!this._alive) return
      const list = this.data.messages.slice()
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].role === 'assistant') {
          list[i] = Object.assign({}, list[i], { content: (list[i].content || '') + text })
          break
        }
      }
      this.setData({ messages: list })
      this.scrollToBottom()
    },

    /** 收尾：清 sending；传 errorText 则把提示拼进气泡，避免永远转圈 */
    finish(errorText) {
      this.clearReveal()
      if (!this._alive) return
      const list = this.data.messages.slice()
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].role === 'assistant') {
          const content = errorText
            ? ((list[i].content || '') + (list[i].content ? '\n' : '') + errorText)
            : list[i].content
          list[i] = Object.assign({}, list[i], { content, table: answerTable(content) })
          break
        }
      }
      this.setData({ messages: list, sending: false })
      this.scrollToBottom()
    },

    /** 非流式兜底（老基础库不支持分块 / 流式失败） */
    fallbackChat(payload, streamErr) {
      const turn = this._turn
      if (this._fallbackTurn === turn && turn) return
      this._fallbackTurn = turn
      const last = this.data.messages[this.data.messages.length - 1]
      if (this._pending || last && last.content) {
        clearInterval(this._revealTimer)
        this._revealTimer = null
        this._pending = ''
        return this.finish(streamErr || '网络中断，回答未完成，请重试。')
      }
      const api = require('../../services/api')
      const generation = userStore.generation
      api.chatWithAgent(payload)
        .then((res) => {
          if (turn !== this._turn) return
          if (generation !== userStore.generation) return
          const reply = (res && res.reply) || ''
          if (reply) {
            ;(res.actions || []).forEach(a => this.attachAction(a))
            this.appendToLast(reply)
            this.finish()
          } else {
            this.finish((streamErr ? streamErr + ' ' : '') + 'AI 这次没有返回内容，请再问一次。')
          }
        })
        .catch(() => { if (turn === this._turn && generation === userStore.generation) this.finish(streamErr || 'AI 助手暂时不可用，请稍后再试。') })
    },

    /**
     * 收到跳转按钮 → 挂到最后一条助手消息上。
     *  前端**再校验一次**白名单 —— 后端漏了、或响应被缓存，非法路径都可能到这里。
     */
    attachAction(action) {
      if (!this._alive) return
      if (!action || !isAllowed(action.path)) return
      const list = this.data.messages.slice()
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].role === 'assistant') {
          // params 一起带上（后端已按页面声明过滤过，goto 里还会再过滤一次）
          const item = { label: action.label, path: action.path }
          if (action.params) item.params = action.params
          const actions = (list[i].actions || []).concat([item])
          list[i] = Object.assign({}, list[i], { actions })
          break
        }
      }
      this.setData({ messages: list })
    },

    /** 点跳转按钮：先关面板，再跳页（校验 + 参数过滤 + 跳转都在 utils/ai-pages） */
    onActionTap(e) {
      const path = e.currentTarget.dataset.path
      const params = e.currentTarget.dataset.params
      if (!isAllowed(path)) return
      this.setData({ open: false })
      goto(path, params)
    },

    onReadHistory() { this._readingHistory = true },
    onFollowLatest() { this._readingHistory = false },
    onCopyAnswer(e) {
      const msg = this.data.messages[Number(e.currentTarget.dataset.index)]
      if (msg && msg.content) wx.setClipboardData({ data: msg.content })
    },
    onStopAnswer() {
      if (!this.data.sending) return
      this._turn = (this._turn || 0) + 1
      if (this._conn && this._conn.abort) this._conn.abort()
      clearInterval(this._revealTimer)
      this._revealTimer = null
      this._pending = ''
      const last = this.data.messages[this.data.messages.length - 1]
      this.finish(last && last.content ? '' : '已停止生成')
    },

    scrollToBottom() {
      if (this._readingHistory) return
      const n = this.data.messages.length
      if (n) this.setData({ scrollTarget: 'cs-msg-' + (n - 1) })
    }
  }
})
