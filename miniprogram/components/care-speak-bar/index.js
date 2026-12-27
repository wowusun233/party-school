/**
 * 关怀模式底部语音胶囊。
 *
 * 两种用法:
 *
 * 1) 按模块朗读(推荐,和移动关怀版一致) —— 传 parts,念到哪一块哪一块高亮:
 *      <care-speak-bar parts="{{speakParts}}" />
 *    parts 是 [{ text }, ...],按页面从上到下、从左到右的顺序排。
 *    组件每开始念一块就:
 *      - triggerEvent('partchange', { index })   ← 页面可 bind:partchange 自行处理
 *      - 直接给宿主页面 setData({ speakIndex: index })  ← 免去每页写一遍 handler
 *    页面只需在 data 里放 speakIndex: -1,并在各模块上加
 *      class="{{speakIndex === n ? 'speaking' : ''}}"
 *
 * 2) 整段朗读(兜底) —— 只传 text 时行为与旧版一致,不做高亮。
 *
 * 三态:语音播报(待播) → 暂停播报(播放中,红底) → 继续播报(暂停后,从原处接着念)
 *
 *  控制流一律走**实例字段** `this._playing / this._paused / this._resumeIndex`,
 *    data 里的 playing/paused 只用于渲染。原因:踩过一次坑 ——
 *    原来 onToggle 里先 `setData({playing:true})` 再 `playFrom()`,而 playFrom 开头
 *    `if (!this.data.playing) return` 会在某些时序下(切页/数据刷新/连续点击)直接静默返回,
 *    表现就是"点了继续播报没声音、也不报错"。实例字段是同步的,不受 setData 时序影响。
 *
 *  自定义方法一律写在 methods 里 —— 定义顶层放自定义函数会被框架丢弃,
 *    本项目历史上因此出过 "this.refreshCare is not a function"。
 */

const careModeUtil = require('../../utils/care-mode')
const tts = require('../../utils/tts')

Component({
  properties: {
    // 模块列表 [{ text }],按朗读顺序
    parts: { type: Array, value: [] },
    // 学习页的多个请求独立返回，空模块补齐后可以接着读。
    fillPendingParts: { type: Boolean, value: false },
    // 兜底:不传 parts 时整段朗读
    text: { type: String, value: '' },
    // 只占右半边(关怀版首页底部要和「AI助手」并排)。
    //  默认 false —— 所以其余 15 个关怀页仍然是满宽,那些页面一个字都不用改。
    compact: { type: Boolean, value: false }
  },

  data: {
    visible: false,
    playing: false,
    paused: false,
    index: -1
  },

  observers: {
    // 内容变了(换页 / 数据刷新) → 停掉正在念的旧内容
    'parts, text'() {
      // 宿主 setData 正在下发属性，此时不能同步回写页面的 speakIndex。
      if (this._refreshPending) return
      this._refreshPending = true
      wx.nextTick(() => {
        this._refreshPending = false
        if (this._detached) return
        if (this.data.fillPendingParts && (this._playing || this._paused)) {
          const next = this.texts()
          if (this._list.length === next.length && this._list.every((text, i) => !text || text === next[i])) {
            this._list = next
            return
          }
        }
        if (this._playing || this._paused) this.resetPlayback()
        if (this.data.index !== -1) this.setActive(-1)
        this.refreshVisible()
      })
    }
  },

  lifetimes: {
    attached() {
      this._detached = false
      this._playing = false
      this._paused = false
      this._resumeIndex = 0
      this.refreshVisible()
    },
    detached() {
      this._detached = true
      tts.stopAll()
    }
  },

  pageLifetimes: {
    show() {
      this.refreshVisible()
    },
    hide() {
      // tab 页切走时组件不会 detached,必须在这里停
      this.resetPlayback()
      this.setActive(-1)
    }
  },

  methods: {
    /** 停掉声音并把三态复位(不改高亮,调用方决定) */
    resetPlayback() {
      tts.stopAll()
      this._playing = false
      this._paused = false
      this.setData({ playing: false, paused: false })
    },

    /**
     * 取出要朗读的文本数组:优先 parts,否则退化成单段 text。
     *  **不过滤空串** —— 页面的模块是固定下标的(缺数据时下标不能移位),
     * 空块由 playFrom 跳过,这样 speakIndex 始终与页面上的模块编号对齐。
     */
    texts() {
      const parts = this.data.parts || []
      if (parts.length) {
        return parts.map((p) => (p && typeof p === 'object' ? p.text : p) || '')
      }
      return this.data.text ? [this.data.text] : []
    },

    /** 有没有任何一块是有内容的(决定胶囊是否显示) */
    hasContent() {
      return this.texts().some((t) => t && String(t).trim())
    },

    /**
     * 当前朗读下标:既要让页面能高亮,又要兼容两种接法。
     * - triggerEvent:标准做法,页面 bind:partchange 自行处理
     * - getCurrentPages().setData:组件在页面树内,可以直接写宿主页面的 data,
     *   这样页面只声明 speakIndex + wxml 加个类就行,不必每页写一遍 handler
     */
    setActive(i) {
      if (this.data.index !== i) this.setData({ index: i })
      this.triggerEvent('partchange', { index: i })
      try {
        const pages = getCurrentPages()
        const page = pages && pages[pages.length - 1]
        if (page && page.data && page.data.speakIndex !== i && typeof page.setData === 'function') {
          page.setData({ speakIndex: i })
        }
      } catch (e) {
        // 拿不到宿主页面就只靠 triggerEvent
      }
    },

    refreshVisible() {
      const care = careModeUtil.getCareState().careMode
      const visible = !!(care && this.hasContent())
      if (visible !== this.data.visible) this.setData({ visible })
    },

    onToggle() {
      if (this._playing) {
        this.pause()
        return
      }
      if (this._paused) {
        this.resume()
        return
      }
      this.start()
    },

    /** 从第 0 块开始 */
    start() {
      this._list = this.texts()
      if (!this.hasContent()) {
        wx.showToast({ title: '没有可朗读的内容', icon: 'none' })
        return
      }
      this._playing = true
      this._paused = false
      this.setData({ playing: true, paused: false })
      this.playFrom(0)
    },

    /** 暂停:停声、记住念到第几块,高亮保留 */
    pause() {
      tts.stopAll()
      this._resumeIndex = this.data.index >= 0 ? this.data.index : 0
      this._playing = false
      this._paused = true
      this.setData({ playing: false, paused: true })
    },

    /** 继续:从记住的那一块接着念 */
    resume() {
      this._list = this.texts()
      if (!this.hasContent()) {
        this.resetPlayback()
        wx.showToast({ title: '没有可朗读的内容', icon: 'none' })
        return
      }
      // 夹紧下标:页面数据刷新可能让 parts 变短,越界会静默结束
      let from = this._resumeIndex
      if (!(from >= 0 && from < this._list.length)) from = 0
      this._playing = true
      this._paused = false
      this.setData({ playing: true, paused: false })
      this.playFrom(from)
    },

    /** 顺序念第 i 块 */
    playFrom(i) {
      if (!this._playing) return
      const list = this._list || []
      if (i >= list.length) {
        this.resetPlayback()
        this.setActive(-1)
        return
      }

      // 空模块(该数据没加载出来):跳过,但**不改下标**,保证后续模块编号不移位
      const raw = list[i]
      if (!raw || !String(raw).trim()) {
        this.playFrom(i + 1)
        return
      }

      this.setActive(i)

      const chunks = tts.splitForTTS(raw)
      if (!chunks.length) {
        this.playFrom(i + 1)
        return
      }

      // 提前把下一块合成好(后端按 md5 缓存),这样块与块之间没有等待空档。
      // 必须 catch:不接的话合成失败会变成 unhandled rejection。
      const next = list[i + 1]
      if (next) {
        Promise.resolve()
          .then(() => tts.synthesize(next))
          .catch(() => {})
      }

      tts.playChunks(chunks, {
        onEnd: () => {
          this.playFrom(i + 1)
        },
        onError: (msg) => {
          this.resetPlayback()
          this.setActive(-1)
          wx.showToast({ title: msg || '语音服务暂不可用', icon: 'none' })
        }
      })
    }
  }
})
