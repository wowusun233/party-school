const { answerTable } = require('../../utils/answer-table')
const credentials = require('../../services/session-credentials')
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

const store = require('../../stores/userStore')
const { learningIntent, answerLearning, TASK_FOLLOWUPS } = require('../../services/personal-assistant')
function suggestionsFor(route) {
  if (/exam|test-|quiz/.test(route)) return ['如何安排考前复习？', '我的考试成绩怎么样？', '我的学习计划']
  if (/profile|evaluation/.test(route)) return ['帮我看看评估报告', '我还需要提升哪些方面？', '我的学习计划']
  if (/learning|content|review/.test(route)) return ['我的学习计划', '如何高效复习所学内容？', '帮我制定复习提纲']
  return ['我的学习计划', '我的考试成绩怎么样？', '帮我看看评估报告']
}

// 路径白名单抽到 utils/ai-pages.js —— 标准版和关怀版共用一份，
// definitions.test.js 的 D 段也从那里比对（不再从这个文件抠）。
const { isAllowed, goto } = require('../../utils/ai-pages')

Component({
  properties: {
    inlineEntry: { type: Boolean, value: false },
    startAtBottom: { type: Boolean, value: false }
  },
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
    suggestions: suggestionsFor(''),
    taskFollowups: TASK_FOLLOWUPS,
    taskContext: false,
    expanded: false, loggedIn: false, welcome: '',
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
      if (this._conn && this._conn.abort && !this.data.sending) {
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
      this.syncFromGlobal()
    },

    /** 把 globalData 的状态同步到界面 */
    syncFromGlobal() {
      const app = getApp()
      const st = app.globalData.aiFloat || ai.defaultState()
      if (st.open && !this.data.open) {
        const pages = getCurrentPages()
        const page = pages[pages.length - 1] || {}
        const user = store.data.userInfo || {}
        const name = user.real_name || user.username
        const hour = new Date().getHours()
        const greeting = hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好'
        this.setData({
          welcome: name ? greeting + '，' + name : greeting,
          suggestions: suggestionsFor(page.route || ''),
          loggedIn: !!credentials.getAccess(),
          topInset: (wx.getWindowInfo().statusBarHeight || 20) + 48
        })
      }
      if (st.restoredDraft) {
        this.setData({ draft: st.restoredDraft })
        delete st.restoredDraft
      }
      // 位置做边界夹紧:位置是持久的,换机型后旧坐标可能落到屏幕外
      const geo = this.geo()
      // 学习页让出顶部的复习入口。这里只调整初始显示，拖动后的落点仍由各页共享。
      const useBottom = this.data.startAtBottom && !st.ballMoved
      const pos = ai.clampPos(useBottom ? { x: geo.areaW, y: geo.areaH } : st.pos, geo)
      if (!useBottom && (!st.pos || st.pos.x !== pos.x || st.pos.y !== pos.y)) {
        app.globalData.aiFloat = Object.assign({}, st, { pos })
      }
      const last = (st.messages || []).slice(-1)[0]
      this.setData({
        taskContext: !!(last && last.answerKind === 'tasks'),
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
        areaH: Math.max(120, info.windowHeight - (this.hasTabBar() ? 90 : 112)),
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
      const { source, x, y } = e.detail
      if (source === 'touch' || source === 'touch-out-of-bounds') this._dragPos = { x, y }
    },

    /** 松手:吸附到最近的一侧(左/右),高度保留用户拖到的位置 */
    onBallEnd() {
      if (!this._dragPos) return
      const app = getApp()
      const st = app.globalData.aiFloat || ai.defaultState()
      const raw = this._dragPos
      this._dragPos = null
      const pos = ai.snapPos(raw, this.geo())
      app.globalData.aiFloat = Object.assign({}, st, { pos, ballMoved: true })
      this.setData({ ballX: pos.x, ballY: pos.y })
    },

    /** 写回 globalData(所有变更的唯一出口),并通知其他订阅者(同页只有一个实例,主要是保持一致) */
    commit(next) {
      getApp().globalData.aiFloat = next
      ai.notify(next)
    },

    onReadHistory() { this._readingHistory = true },
    onFollowLatest() { this._readingHistory = false },
    onCopyAnswer(e) {
      const msg = this.data.messages[Number(e.currentTarget.dataset.index)]
      if (msg && msg.content) wx.setClipboardData({ data: msg.content })
    },
    onStopAnswer() {
      if (!this.data.sending) return
      const active = getApp().globalData.activeAssistant
      if (active && active !== this && active._generation === store.generation) return active.onStopAnswer()
      this._turn = (this._turn || 0) + 1
      if (this._conn && this._conn.abort) this._conn.abort()
      clearInterval(this._revealTimer)
      this._revealTimer = null
      this._pending = ''
      const last = this.data.messages[this.data.messages.length - 1]
      this.finishAssistant(last && last.content ? '' : '已停止生成')
    },

    scrollToBottom() {
      if (this._readingHistory) return
      const n = (this.data.messages || []).length
      if (n) this.setData({ scrollTarget: 'af-msg-' + (n - 1) })
    },

    onResize() {
      this.setData({ expanded: !this.data.expanded })
    },

    onLogin() {
      this.onClose()
      wx.navigateTo({ url: '/pages/login/index' })
    },

    onAssignedTask(e) {
      const id = Number(e.currentTarget.dataset.id)
      if (!id) return
      this.onClose()
      wx.navigateTo({ url: '/subpkg-learning/task-detail/index?task_id=' + id })
    },

    onRetry(e) {
      const question = this.data.messages[Number(e.currentTarget.dataset.index) - 1]
      if (!question || this.data.sending || question.role !== 'user') return
      if (this.data.draft) return wx.showToast({ title: '请先处理输入框中的内容', icon: 'none' })
      this.setData({ draft: question.content, voiceMode: false })
      this.onSend({ recommendation: question.recommendation })
    },

    openForRecommendations(context) {
      this.onOpen()
      this.setData({ expanded: false,
        suggestions: ['我最近哪些知识掌握得不好？', '帮我安排今天的学习内容。', '根据我的评估报告推荐学习资料。'] })
      if (this.data.sending) return wx.showToast({ title: '请等当前回答完成', icon: 'none' })
      this.setData({ voiceMode: false })
      this.onSend({ recommendation: context })
    },

    onOpen() {
      this.commit(ai.reopen(getApp().globalData.aiFloat))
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
      if (this._generation !== store.generation) return
      this._pending = (this._pending || '') + piece
      if (this._revealTimer) return
      this._revealTimer = setInterval(() => {
        const buf = this._generation === store.generation ? this._pending || '' : ''
        if (!buf) {
          clearInterval(this._revealTimer)
          this._revealTimer = null
          if (this._streamDone) this.finishAssistant()
          return
        }
        // 结构化查询一次返回完整表格，避免逐字展示分隔符。
        if (this._streamDone && answerTable(buf)) {
          clearInterval(this._revealTimer)
          this._revealTimer = null
          this._pending = ''
          this.patchLastAssistant(cur => cur + buf)
          this.finishAssistant()
          return
        }
        const n = buf.length > 200 ? 8 : 2
        const take = buf.slice(0, n)
        this._pending = buf.slice(n)
        this.patchLastAssistant((cur) => cur + take)
      }, 50)
    },

    async sendLearningAnswer(text, kind, turn) {
      try {
        const result = await answerLearning(text, kind)
        if (turn !== this._turn || this._generation !== store.generation) return
        this.patchLastAssistant(() => result.reply)
        const actions = result.tasks && result.tasks.length ? result.actions.slice(-1) : result.actions
        actions.forEach(item => this.attachAction(item))
        this.finishAssistant('', result)
      } catch (_) {
        if (turn !== this._turn || this._generation !== store.generation) return
        this.finishAssistant(kind === 'tasks' ? '学习任务暂时无法读取，请稍后重试。' : '学习计划暂时无法整理，请稍后重试。')
      }
    },

    onSend(event = {}) {
      const rec = event.recommendation
      const text = String(rec ? rec.question : this.data.draft || '').trim()
      if (!text || this.data.sending) return
      this._readingHistory = false
      const turn = this._turn = (this._turn || 0) + 1
      if (!credentials.getAccess()) return this.onLogin()
      this._generation = store.generation
      getApp().globalData.activeAssistant = this
      this.setData({ draft: '' })
      this._pending = ''
      this._streamDone = false

      const kind = rec && rec.ids && rec.ids.length ? '' : learningIntent(text)
      const app = getApp()
      let st = ai.appendMessage(app.globalData.aiFloat, { role: 'user', content: text, recommendation: rec || null })
      st = ai.appendMessage(st, { role: 'assistant', content: '', streaming: true, sources: [], sourcesOpen: false, answerKind: kind })
      st.sending = true
      this.commit(st)

      if (kind) return this.sendLearningAnswer(text, kind, turn)

      // 与 agent 页一致:只发有内容的消息(空的那条助手占位不能发出去)
      const messages = (st.messages || [])
        .filter((m, i, list) => !m.error && !(list[i + 1] && list[i + 1].error) && m.content && String(m.content).trim())
        .map((m) => ({ role: m.role, content: m.content }))
      // source 告诉后端这条对话来自哪个入口 —— 统计页要分渠道看用量。
      //  不能靠后端猜：标准版/关怀版/助教是两套 UI、两拨用户。
      const payload = { messages, hidden_recommendations: require('../../services/recommendations').hiddenIds(), source: 'assistant' }

      if (rec) {
        payload.recommendation_ids = rec.ids
        // 旧服不识别推荐上下文，直接使用当前卡片的可验证记录，避免把编号解释成知识库片段。
        if (rec.legacy && rec.fallback) {
          require('../../services/recommendations').legacyAnswer(rec, 'assistant').then(answer => {
            if (!answer || turn !== this._turn) return
            this.patchLastAssistant(() => answer)
            this.finishAssistant()
          })
          return
        }
      }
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
      if (this._generation !== store.generation) return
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
      ai.notify(app.globalData.aiFloat)
    },

    /**
     * 收到参考资料（RAG 检索到的原文片段）→ 挂到最后一条助手消息上。
     *  与 attachAction 完全同构：先写 globalData，组件还活着才刷新界面。
     *  后端保证 sources 事件在 done 之前发出，所以此刻最后一条助手消息一定是本轮答案。
     */
    attachSources(items) {
      if (this._generation !== store.generation) return
      if (!Array.isArray(items) || !items.length) return
      const app = getApp()
      const st = app.globalData.aiFloat || ai.defaultState()
      const list = (st.messages || []).slice()
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].role === 'assistant') {
          // 正文已收完，但打字动画可能尚未显示末尾的引用编号。
          const answer = (list[i].content || '') + (this._pending || '')
          const refs = new Set()
          const groups = answer.match(/\[\s*\d+(?:\s*[,，、]\s*\d+)*\s*\]/g) || []
          groups.forEach(group => group.match(/\d+/g).forEach(n => refs.add(Number(n))))
          const numbered = items.map((src, index) => ({ ...src, number: src.number || index + 1 }))
          const cited = numbered.filter(src => refs.has(src.number))
          // 保留原编号，如 [1][3]。没有有效标注时不挂引用。
          list[i] = Object.assign({}, list[i], { sources: cited })
          break
        }
      }
      app.globalData.aiFloat = Object.assign({}, st, { messages: list })
      ai.notify(app.globalData.aiFloat)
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
      // 只刷新当前折叠状态，避免翻阅历史回答时触发自动滚到底部。
      this.setData({ messages: list })
    },

    /** 点参考资料条目：先收成小球再跳（与 onActionTap 同一行为：面板别挡着要看的页） */
    onSourceTap(e) {
      const contentId = Number(e.currentTarget.dataset.contentId)
      if (!contentId) return
      this.commit(ai.toggleOpen(getApp().globalData.aiFloat, false))
      // 走 utils/ai-pages 的 goto：content-detail 是子包页（navigateTo），
      // 且 content_id 的 query 拼装/过滤与动作按钮共用同一处（不自造 URL）。
      const quote = encodeURIComponent(String(e.currentTarget.dataset.quote || '').slice(0, 100))
      wx.navigateTo({ url: '/subpkg-learning/content-detail/index?content_id=' + contentId + '&quote=' + quote })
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
      if (this._generation !== store.generation) return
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
      ai.notify(app.globalData.aiFloat)
    },

    finishAssistant(errorText, localAnswer) {
      if (this._generation !== store.generation) return
      const app = getApp()
      const st = app.globalData.aiFloat || ai.defaultState()
      const list = (st.messages || []).slice()
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].role === 'assistant') {
          const patch = { streaming: false, table: answerTable(list[i].content) }
          if (errorText) patch.error = errorText
          if (localAnswer && localAnswer.tasks && localAnswer.tasks.length) {
            patch.tasks = localAnswer.tasks
            patch.taskSummary = localAnswer.summary
            patch.taskNote = localAnswer.note
          }
          list[i] = Object.assign({}, list[i], patch)
          break
        }
      }
      if (app.globalData.activeAssistant === this) app.globalData.activeAssistant = null
      const next = Object.assign({}, st, { messages: list, sending: false })
      next.lastAnswer = ai.lastAssistantText(next)
      app.globalData.aiFloat = next
      ai.notify(app.globalData.aiFloat)
    },

    /** 非流式兜底:基础库不支持分块、或流式失败时用(与 test-result 的处理一致) */
    fallbackChat(payload, streamErr) {
      const turn = this._turn
      if (this._fallbackTurn === turn && turn) return
      this._fallbackTurn = turn
      const last = this.data.messages[this.data.messages.length - 1]
      if (this._pending || last && last.content) {
        clearInterval(this._revealTimer)
        this._revealTimer = null
        this._pending = ''
        return this.finishAssistant(streamErr || '网络中断，回答未完成，请重试。')
      }
      if (this._generation !== store.generation) return
      api.chatWithAgent(payload)
        .then((res) => {
          if (turn !== this._turn) return
          const reply = (res && res.reply) || ''
          if (reply) {
            ;(res.actions || []).forEach(a => this.attachAction(a))
            this.patchLastAssistant(() => reply)
            this.attachSources(res.sources)
            this.finishAssistant()
          } else {
            this.finishAssistant((streamErr || '') + 'AI 这次没有返回内容，请再问一次。')
          }
        })
        .catch(() => {
          if (turn !== this._turn || this._generation !== store.generation) return
          this.finishAssistant(streamErr || 'AI 助手暂时不可用，请稍后再试。')
        })
    }
  }
})
