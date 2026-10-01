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
    const token = wx.getStorageSync('accessToken')
    if (token) {
      this.globalData.isLoggedIn = true
      userStore.data.isLoggedIn = true
      this.checkSession()
    }
  },

  checkSession() {
    wx.checkSession({
      fail: () => {
        // Session expired, try refresh
        this.refreshToken()
      }
    })
  },

  async refreshToken() {
    const refreshToken = wx.getStorageSync('refreshToken')
    if (!refreshToken) {
      this.globalData.isLoggedIn = false
      return
    }
    try {
      const res = await wx.request({
        url: `${this.globalData.apiBase}/auth/refresh`,
        method: 'POST',
        data: { refresh_token: refreshToken }
      })
      if (res.data.access_token) {
        wx.setStorageSync('accessToken', res.data.access_token)
        this.globalData.isLoggedIn = true
      }
    } catch (e) {
      this.globalData.isLoggedIn = false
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
