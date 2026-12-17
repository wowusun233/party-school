const credentials = require('./services/session-credentials')
const userStore = require('./stores/userStore')
const config = require('./config/index')

/**
 * 字体：全站使用系统自带的宋体（Windows / 多数安卓 SimSun，iOS Songti SC），不加载网络字体。
 * 曾经用 wx.loadFontFace 加载思源宋体（Noto Serif SC）来统一各机型，但思源宋体的笔画本身
 * 就比 SimSun 粗一档，界面小字号下观感偏重发黑，且字体文件约 8MB、大陆访问 CDN 不稳定，故移除。
 * 字体栈见 app.wxss，组件内另有各自的声明。
 */

App({
  onLaunch() {
    // Check login status
    const token = credentials.getAccess()
    if (token) {
      this.globalData.isLoggedIn = true
      userStore.data.isLoggedIn = true
      // 业务凭证在受保护请求收到 401 时由 services/session 统一续期。
    }
  },

  globalData: {
    // 单一来源:后端地址只在 config/index.js 里配一次。
    // ⚠️ 这里原先硬编码 localhost —— 真机调试时它会**盖住** config 的值,
    //    表现就是"config 改了还是网络错误"(头像上传、任务详情、语音识别都读这个)。
    apiBase: config.apiBase,
    isLoggedIn: false,
    userInfo: null
  }
})
