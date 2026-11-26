/**
 * AI 助手悬浮窗。两个形态由 globalData.aiFloat 驱动:
 *   open=true  → 底部对话面板
 *   open=false → 收起(Task 3 做小球形态,本任务先是隐藏)
 *
 *  状态放 globalData,不放组件 data —— 每个页面的 <ai-float /> 是新实例,
 *    只有 globalData 能跨页保持会话。
 *  自定义方法一律写在 methods 里,写在定义顶层会被框架丢弃(本项目踩过)。
 */
const ai = require('../../utils/ai-float')
const careModeUtil = require('../../utils/care-mode')
const api = require('../../services/api')
const { streamNdjson } = require('../../utils/stream')

const SUGGESTIONS = ['我今天该干什么？', '我的考试成绩怎么样？', '帮我看看评估报告']

// 路径白名单抽到 utils/ai-pages.js —— 标准版和关怀版共用一份，
// definitions.test.js 的 D 段也从那里比对（不再从这个文件抠）。
const { isAllowed, goto } = require('../../utils/ai-pages')

Component({
  // 语音输入的编排(onMicTap / beginRecord / abortRecording / handleRecorded)来自
  // behaviors/voice-input.js;录音、授权、上传、按 maxLen 截断在 utils/asr.js(有护栏测试)。
  // 回填字段用默认的 draft —— 本组件的输入字段就叫 draft,无需覆写 applyVoiceText。
  behaviors: [require('../../behaviors/voice-input')],

  data: {
    careMode: false,
    open: false,
    dismissed: false,
    messages: [],
    draft: '',
    sending: false,
    suggestions: SUGGESTIONS,
    scrollTarget: '',
    ballX: 0,
    ballY: ai.DEFAULT_Y
  },

  lifetimes: {
    attached() {
      const app = getApp()
      if (!app.globalData.aiFloat) app.globalData.aiFloat = ai.defaultState()
      //  这里必须也读一次 careMode:只靠 pageLifetimes.show 的话,
      //    组件首次 attached 时 careMode 还是初始值 false,
      //    关怀模式下会先闪一下面板再被 show 隐藏。
      this.setData({ careMode: !!careModeUtil.getCareState().careMode })
      this.syncFromGlobal()
      // 订阅:底部 AI 按钮(tabBar 在 page 之外,拿不到页面实例)靠它唤醒当前页的面板
      this._unsub = ai.subscribe(() => this.syncFromGlobal())
      // 流式回调可能在切页之后才到,那时不能再 setData —— 用这个标记判断组件是否还活着
      this._alive = true
    },
    detached() {
      this._alive = false
      // 正在录音必须先停掉并丢弃:每个页面的 <ai-float /> 都是新实例,
      // 不处理的话旧实例的麦克风会一直开着,识别结果还会写进已经没了的组件
      this.abortRecording()
      if (this._conn && this._conn.abort) {
        try { this._conn.abort() } catch (e) {}
        this._conn = null
      }
      if (this._unsub) {
        this._unsub()
        this._unsub = null
      }
    }
  },

  pageLifetimes: {
    show() {
      this.setData({ careMode: !!careModeUtil.getCareState().careMode })
      this.syncFromGlobal()
    },
    // 切到别的 tab / 页面被盖住:正在录音必须先停掉并丢弃。
    // ⚠️ tab 页**不会**被销毁,所以只靠 detached 是不够的 —— 不写这条,
    //    用户在首页按住说话、切到"学习"页,麦克风会一直开着。
    hide() {
      this.abortRecording()
    }
  },

  methods: {
    /**
     * 重新读一次 careMode。
     *  为什么需要它：在**同一个页面**上切换关怀模式时，`pageLifetimes.show` 不会触发，
     *    组件的 careMode 就会停在旧值 —— 表现为"退出关怀模式后标准版的球不出现"，
     *    或者"进了关怀模式球还在"。首页那个「标准版」按钮正是这种场景（它不切页）。
     */
    refreshCare() {
      this.setData({ careMode: !!careModeUtil.getCareState().careMode })
      this.refreshVisible()
    },

    /** 把 globalData 的状态同步到界面 */
    syncFromGlobal() {
      const app = getApp()
      const st = app.globalData.aiFloat || ai.defaultState()
      // 位置做边界夹紧:位置是持久的,换机型后旧坐标可能落到屏幕外
      const pos = ai.clampPos(st.pos, this.geo())
      if (!st.pos || st.pos.x !== pos.x || st.pos.y !== pos.y) {
        app.globalData.aiFloat = Object.assign({}, st, { pos })
      }
      this.setData({
        open: !!st.open,
        dismissed: !!st.dismissed,
        messages: st.messages || [],
        sending: !!st.sending,
        ballX: pos.x,
        ballY: pos.y
      })
      this.scrollToBottom()
    },

    /** 可拖拽范围 = 窗口尺寸(小球可到任意位置,底部 tabBar 区域也允许,靠边距约束) */
    geo() {
      const info = wx.getWindowInfo()
      return {
        areaW: info.windowWidth,
        areaH: info.windowHeight,
        ballSize: ai.BALL_SIZE,
        margin: ai.MARGIN
      }
    },

    /**
     * 这一页有没有底部 tabBar —— 决定小球的可拖拽范围要不要让出那 50px。
     * 4 个 tab 页有，动作按钮跳过去的子包页没有。
     * 从路由判断，而不是查 tabBar 实例（子包页上 getTabBar 不存在）。
     */
    hasTabBar() {
      try {
        const pages = getCurrentPages()
        const cur = pages && pages[pages.length - 1]
        const route = '/' + ((cur && cur.route) || '')
        return [
          '/pages/index/index',
          '/pages/learning/learning',
          '/pages/exams/exams',
          '/pages/profile/profile'
        ].indexOf(route) >= 0
      } catch (e) {
        return false
      }
    },

    /**
     * 拖拽中。
     *  这里**绝对不要 setData** —— movable-view 的 x/y 绑在 ballX/ballY 上,
     *   拖拽时每帧 setData 会反过来重设 movable-view 的位置,和手指打架:
     *   表现为"球跟不上手指、总是慢一拍",而且 touchend 时拿到的坐标已被覆盖,
     *   吸附也就跟着失效(三个症状同一个根因,踩过)。
     *   这里只把坐标记在实例字段上,松手时一次性落位。
     */
    onBallMove(e) {
      this._dragPos = { x: e.detail.x, y: e.detail.y }
    },

    /** 松手:吸附到最近的一侧(左/右),高度保留用户拖到的位置 */
    onBallEnd() {
      const app = getApp()
      const st = app.globalData.aiFloat || ai.defaultState()
      const raw = this._dragPos || { x: this.data.ballX, y: this.data.ballY }
      this._dragPos = null
      const pos = ai.snapPos(raw, this.geo())
      app.globalData.aiFloat = Object.assign({}, st, { pos })
      this.setData({ ballX: pos.x, ballY: pos.y })
    },

    /** 写回 globalData(所有变更的唯一出口),并通知其他订阅者(同页只有一个实例,主要是保持一致) */
    commit(next) {
      getApp().globalData.aiFloat = next
      this.syncFromGlobal()
      ai.notify(next)
    },

    scrollToBottom() {
      const n = (this.data.messages || []).length
      if (n) this.setData({ scrollTarget: 'af-msg-' + (n - 1) })
    },

    onOpen() {
      this.commit(ai.toggleOpen(getApp().globalData.aiFloat, true))
    },

    /** 面板的 ✕ / 点遮罩:收起成球(球还在,随时能再点开)。收起前先停录音并丢弃。 */
    onClose() {
      this.abortRecording()
      this.commit(ai.toggleOpen(getApp().globalData.aiFloat, false))
    },

    /** 球右上角的小 ✕:完全关闭 —— 球和面板都不显示,但**对话保留** */
    onDismiss() {
      this.abortRecording()
      this.commit(ai.dismiss(getApp().globalData.aiFloat))
    },

    onInput(e) {
      this.setData({ draft: e.detail.value })
    },

    /**
     * 识别结果回填(覆写 behaviors/voice-input.js 的默认实现)。
     * `voiceMode: false` —— 语音态里输入框是隐藏的,不回切用户就看不到识别结果;
     * 回切后文本落在输入框里(可改可删),点 ↑ 才发出去 —— 与"先显示待确认再发"同一个意思。
     */
    applyVoiceText(text) {
      this.setData({ voiceMode: false, draft: text })
    },

    /**
     * 点建议问题:**只填进输入框,不直接发** ——
     * 用户可能想改一两个字再问,直接发出去就没法改了(用户明确要求)。
     */
    onPickSuggestion(e) {
      const q = e.currentTarget.dataset.q || ''
      this.setData({ draft: q })
    },

    /**
     * 打字机吐字。
     * 后端可能一次把整段推过来,直接贴到气泡上会"啪"地整段出现,没有"在回答"的感觉。
     * 这里先攒进 _pending,再按固定节奏吐字 —— 与 agent 页同一思路(50ms / 2 字,积压多了加速)。
     */
    pushDelta(piece) {
      this._pending = (this._pending || '') + piece
      if (this._revealTimer) return
      this._revealTimer = setInterval(() => {
        const buf = this._pending || ''
        if (!buf) {
          clearInterval(this._revealTimer)
          this._revealTimer = null
          if (this._streamDone) this.finishAssistant()
          return
        }
        const n = buf.length > 200 ? 8 : 2
        const take = buf.slice(0, n)
        this._pending = buf.slice(n)
        this.patchLastAssistant((cur) => cur + take)
      }, 50)
    },

    onSend() {
      const text = String(this.data.draft || '').trim()
      if (!text || this.data.sending) return
      this.setData({ draft: '' })
      this._pending = ''
      this._streamDone = false

      const app = getApp()
      let st = ai.appendMessage(app.globalData.aiFloat, { role: 'user', content: text })
      st = ai.appendMessage(st, { role: 'assistant', content: '', streaming: true, sources: [], sourcesOpen: false })
      st.sending = true
      this.commit(st)

      // 与 agent 页一致:只发有内容的消息(空的那条助手占位不能发出去)
      const messages = (st.messages || [])
        .filter((m) => m.content && String(m.content).trim())
        .map((m) => ({ role: m.role, content: m.content }))
      // source 告诉后端这条对话来自哪个入口 —— 统计页要分渠道看用量。
      //  不能靠后端猜：标准版/关怀版/助教是两套 UI、两拨用户。
      const payload = { messages, source: 'assistant' }

      const conn = streamNdjson({
        url: '/ai/chat/stream',
        data: payload,
        onDelta: (piece) => this.pushDelta(piece),
        onAction: (action) => this.attachAction(action),
        // 参考资料来源（RAG）。后端在正文发完之后、done 之前单独发一条，
        //  所以这里只管挂到本轮答案上，不必等 done。
        onSources: (items) => this.attachSources(items),
        onDone: () => { this._streamDone = true; if (!this._pending) this.finishAssistant() },
        onError: (err) => this.fallbackChat(payload, (err && err.message) || '')
      })
      this._conn = conn
      // 老基础库不支持分块:直接走非流式
      if (conn && conn.unsupported) this.fallbackChat(payload, '')
    },

    /**
     * 收到一个跳转按钮 → 挂到最后一条助手消息上。
     *  与 patchLastAssistant 同样的切页安全：先写 globalData，组件还活着才刷新界面。
     *  前端**再校验一次**白名单（走 utils/ai-pages 的 isAllowed）。
     */
    attachAction(action) {
      if (!action || !isAllowed(action.path)) return
      const app = getApp()
      const st = app.globalData.aiFloat || ai.defaultState()
      const list = (st.messages || []).slice()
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
      app.globalData.aiFloat = Object.assign({}, st, { messages: list })
      if (this._alive) this.syncFromGlobal()
    },

    /**
     * 收到参考资料（RAG 检索到的原文片段）→ 挂到最后一条助手消息上。
     *  与 attachAction 完全同构：先写 globalData，组件还活着才刷新界面。
     *  后端保证 sources 事件在 done 之前发出，所以此刻最后一条助手消息一定是本轮答案。
     */
    attachSources(items) {
      if (!Array.isArray(items) || !items.length) return
      const app = getApp()
      const st = app.globalData.aiFloat || ai.defaultState()
      const list = (st.messages || []).slice()
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].role === 'assistant') {
          list[i] = Object.assign({}, list[i], { sources: items })
          break
        }
      }
      app.globalData.aiFloat = Object.assign({}, st, { messages: list })
      if (this._alive) this.syncFromGlobal()
    },

    /** 展开/收起某条消息的「参考资料」。状态也写回 globalData，切页回来不会丢。 */
    onToggleSources(e) {
      const index = Number(e.currentTarget.dataset.index)
      const app = getApp()
      const st = app.globalData.aiFloat || ai.defaultState()
      const list = (st.messages || []).slice()
      if (!list[index]) return
      list[index] = Object.assign({}, list[index], { sourcesOpen: !list[index].sourcesOpen })
      app.globalData.aiFloat = Object.assign({}, st, { messages: list })
      if (this._alive) this.syncFromGlobal()
    },

    /** 点参考资料条目：先收成小球再跳（与 onActionTap 同一行为：面板别挡着要看的页） */
    onSourceTap(e) {
      const contentId = Number(e.currentTarget.dataset.contentId)
      if (!contentId) return
      this.commit(ai.toggleOpen(getApp().globalData.aiFloat, false))
      // 走 utils/ai-pages 的 goto：content-detail 是子包页（navigateTo），
      // 且 content_id 的 query 拼装/过滤与动作按钮共用同一处（不自造 URL）。
      goto('/subpkg-learning/content-detail/index', { content_id: contentId })
    },

    /** 点动作按钮：先把面板收成小球，再跳页。 */
    onActionTap(e) {
      const path = e.currentTarget.dataset.path
      const params = e.currentTarget.dataset.params
      // 二次校验 + 参数过滤 + 跳转都在 utils/ai-pages 里（goto 内部会先 isAllowed / cleanParams）
      if (!isAllowed(path)) return
      //  先收成小球再跳 —— 点按钮的意思是"我要去看那个页面",
      //    面板继续挡着就等于没带他过去(用户反馈)。
      this.commit(ai.toggleOpen(getApp().globalData.aiFloat, false))
      goto(path, params)
    },

    /**
     * 更新最后一条助手消息。
     *  切页安全:流式回调可能在页面切走、组件 detach 之后才到,
     *   那时不能再 setData —— **一律先写 globalData**,只有组件还活着才顺带刷新界面。
     */
    patchLastAssistant(fn) {
      const app = getApp()
      const st = app.globalData.aiFloat || ai.defaultState()
      const list = (st.messages || []).slice()
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].role === 'assistant') {
          list[i] = Object.assign({}, list[i], { content: fn(list[i].content || '') })
          break
        }
      }
      const next = Object.assign({}, st, { messages: list })
      next.lastAnswer = ai.lastAssistantText(next)
      app.globalData.aiFloat = next
      if (this._alive) this.syncFromGlobal()
    },

    /** 收尾:清 streaming / sending;传 errorText 则把提示拼进气泡,避免永远转圈 */
    finishAssistant(errorText) {
      const app = getApp()
      const st = app.globalData.aiFloat || ai.defaultState()
      const list = (st.messages || []).slice()
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].role === 'assistant') {
          const patch = { streaming: false }
          if (errorText) {
            patch.content = ((list[i].content || '') + (list[i].content ? '\n' : '')) + errorText
          }
          list[i] = Object.assign({}, list[i], patch)
          break
        }
      }
      const next = Object.assign({}, st, { messages: list, sending: false })
      next.lastAnswer = ai.lastAssistantText(next)
      app.globalData.aiFloat = next
      if (this._alive) this.syncFromGlobal()
    },

    /** 非流式兜底:基础库不支持分块、或流式失败时用(与 test-result 的处理一致) */
    fallbackChat(payload, streamErr) {
      api.chatWithAgent(payload)
        .then((res) => {
          const reply = (res && res.reply) || ''
          if (reply) {
            this.patchLastAssistant(() => reply)
            this.finishAssistant()
          } else {
            this.finishAssistant((streamErr || '') + 'AI 这次没有返回内容，请再问一次。')
          }
        })
        .catch(() => {
          this.finishAssistant(streamErr || 'AI 助手暂时不可用，请稍后再试。')
        })
    }
  }
})
