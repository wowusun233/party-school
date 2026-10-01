/**
 * 语音输入 Behavior —— 三个 AI 入口共用:标准版 ai-float / 关怀版 care-ai-sheet / AI 助教 agent 页。
 *
 * 这里只放**事件编排与页面状态**(点一下开始、再点一下停、太短不上传、切后台丢弃、结果回填);
 * 录音、授权、上传、按 maxLen 截断都在 utils/asr.js(那边有 asr.test.js 盯着)。
 *
 * 为什么抽成 Behavior 而不是抄三份:这套编排一模一样,抄三份必然漂移 ——
 * AI 跳转白名单就吃过这个亏(硬编码在两个组件里,加第三个入口时会静默失效,见 definitions.test.js 的 D 段)。
 *
 * 使用方约定(都可选,不写就用默认):
 *   data.maxLen        输入框字数上限(默认 300)——识别结果回填前按它截断
 *   data.recording     本 Behavior 维护:页面用它切换话筒键样式与占位文案
 *   applyVoiceText()   覆写"回填到哪个字段":标准版/关怀版是 draft,AI 助教页是 input
 *   beforeVoiceStart() 钩子:开始录音前的互斥处理(关怀版用它先 tts.stopAll(),免得和语音播报抢麦克风)
 */
const asr = require('../utils/asr')

// 小于这个字节数就认为"没录到声音"(1 秒 48kbps 的 mp3 也有 6KB 左右)
const MIN_AUDIO_BYTES = 1000

module.exports = Behavior({
  data: {
    // 正在录音:话筒键/整条变红、输入框占位文案变成"正在听…"
    recording: false,
    // 底栏形态:false = 打字(输入框),true = 语音(整条「按住 说话」)。
    // 标准版 / AI 助教默认打字(点话筒才切);关怀版在自己的 data 里覆盖成 true。
    voiceMode: false,
  },

  methods: {
    /**
     * 语音 ⇄ 打字切换(底栏那个话筒键 / 键盘图标)。
     * ⚠️ 切换前必须先把正在录的丢掉:不然用户切走了、录音还在跑,松开后照样回填。
     * 两种形态**高度一致**,所以切换时底栏不会跳(见各页 wxss 的注释)。
     */
    onToggleVoiceMode() {
      this.abortRecording()
      this.setData({ voiceMode: !this.data.voiceMode })
    },

    /** 话筒键的唯一入口:未录音 → 要权限并开始;录音中 → 停止并识别(不是丢弃)。 */
    onMicTap() {
      if (this.data.sending) return          // 生成中:与输入框的 disabled 保持一致
      if (this.data.recording) {
        this.setData({ recording: false })
        asr.stopRecord(false)                // false = 不丢弃,走 handleRecorded 去识别
        return
      }
      asr.ensureRecordAuth({
        onGranted: () => this.beginRecord(),
        onDenied: () => wx.showToast({ title: '需要麦克风权限，先用打字吧', icon: 'none' }),
      })
    },

    beginRecord() {
      if (this.beforeVoiceStart) this.beforeVoiceStart()
      // ⚠️ Task 22(真机 2026-10-01 20:26:AI 助手也弹「录音失败,请重试」):录音器是
      //    `wx.getRecorderManager()` **单例** —— 语音答题那边一次失败/被系统打断留下的
      //    "仍在录"状态,会让这里(以及之后每一次)start() 直接 operateRecorder:fail。
      //    所以 AI 助手这条路开录前也要自愈(与 behaviors/voice-quiz.js 的 armRecord 同款)。
      //    守卫"方法存在"是因为旧替身(测试里的窄假实现)没有它 —— 自愈本身不能再成为崩溃点。
      if (asr.resetRecorder) asr.resetRecorder()
      asr.startRecord({
        onStart: () => this.setData({ recording: true }),
        onDone: (res) => this.handleRecorded(res),
        onError: (msg) => {
          this.setData({ recording: false })
          wx.showToast({ title: msg, icon: 'none' })
        },
      })
    },

    /** 丢弃当前录音(切后台、卸载页面、关面板):绝不能让它悄悄上传、悄悄回填。 */
    abortRecording() {
      if (!this.data.recording) return
      this.setData({ recording: false })
      asr.stopRecord(true)
    },

    /**
     * 「按住 说话」的三个触点(关怀版用:老人更容易理解"按住说、松开停")。
     * 与 onMicTap 共用 beginRecord / handleRecorded,只是触发方式不同。
     * ⚠️ 必须同时绑 bindtouchcancel:手指滑出按钮时**不会**触发 touchend,
     *    不处理就会"一直录着"(设计文档点名的坑)。所以取消走 discard。
     */
    onMicStart() {
      if (this.data.sending || this.data.recording) return   // 已在录音:不能重复 start(录音器会串台)
      asr.ensureRecordAuth({
        onGranted: () => this.beginRecord(),
        onDenied: () => wx.showToast({ title: '需要麦克风权限，先用打字吧', icon: 'none' }),
      })
    },

    onMicEnd() {
      if (!this.data.recording) return
      this.setData({ recording: false })
      asr.stopRecord(false)                                  // 松开 = 正常识别
    },

    onMicCancel() {
      this.abortRecording()                                   // 滑出/中断 = 丢弃
    },

    handleRecorded(res) {
      this.setData({ recording: false })
      const filePath = res && res.tempFilePath
      if (!filePath) {
        wx.showToast({ title: '录音失败，请重试', icon: 'none' })
        return
      }
      // 太短的录音腾讯云会直接报错(说话时间太短),先在本地挡掉,省一次请求、也少一条日志
      if (!res.duration || res.duration < 500) {
        asr.cleanupFile(filePath)
        wx.showToast({ title: '说话时间太短，请多说一会儿', icon: 'none' })
        return
      }
      // 空音频同样别传:开发者工具/没有麦克风时录音"成功"但文件是 0 字节,
      // 传上去腾讯云只会回 FailedOperation.ErrorRecognize: audio data empty,用户看不懂。
      // ⚠️ 只有平台真的给了 fileSize 才判断,拿不到就放行(不同平台字段可能缺失)。
      if (typeof res.fileSize === 'number' && res.fileSize < MIN_AUDIO_BYTES) {
        asr.cleanupFile(filePath)
        console.log('[ASR] 录音文件疑似空的,不上传:', res.fileSize, 'bytes')
        wx.showToast({ title: '没录到声音，请检查麦克风后再说一遍', icon: 'none' })
        return
      }
      wx.showLoading({ title: '正在识别…', mask: true })
      asr.transcribe(filePath, {
        maxLen: this.data.maxLen || 300,     // ⚠️ input 的 maxlength 管不住 setData,必须自己截
        onDone: (text) => {
          wx.hideLoading()
          asr.cleanupFile(filePath)          // 音频是个人信息,手机上也不留
          if (!text) {
            // 空结果不能回填空串:否则看起来"识别成功但什么都没发生"
            wx.showToast({ title: '没听清，请再说一遍', icon: 'none' })
            return
          }
          this.applyVoiceText(text)
        },
        onFail: (msg) => {
          wx.hideLoading()
          asr.cleanupFile(filePath)
          wx.showToast({ title: msg, icon: 'none' })
        },
      })
    },

    /** 识别结果先落进输入框(用户可改可删),再由用户点「发送」—— 三页都不新增第二个发送入口。 */
    applyVoiceText(text) {
      this.setData({ draft: text })
    },
  },
})
