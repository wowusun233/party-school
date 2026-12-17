const credentials = require('../services/session-credentials')
const ai = require('../utils/ai-float')

const userStore = {
  generation: 0,
  data: {
    userInfo: null,
    isLoggedIn: false
  },

  setUser(userInfo) {
    this.data.userInfo = userInfo
    this.data.isLoggedIn = true
    if (this.onUpdate) this.onUpdate()
  },

  clearUser() {
    this.generation++
    this.data.userInfo = null
    this.data.isLoggedIn = false
    credentials.clear()
    // 退出时连内存里的用户数据一起清掉：这三项是练习结果、当前考试题目、AI 评估报告，
    // 只清 token 的话，同一台设备换账号登录（且小程序未被杀掉）时，
    // 新用户点开成绩页/考试页会看到上一位用户的数据。
    try {
      const app = getApp()
      if (app && app.globalData) {
        app.globalData.pendingQuestion = null
        app.globalData.userInfo = null
        app.globalData.activeAssistant = null
        app.globalData.aiFloat = ai.defaultState()
        app.globalData.sessionExpired = false
        ai.notify(app.globalData.aiFloat)
        app.globalData.practiceResult = null
        app.globalData.currentExam = null
        app.globalData.selectedEvaluation = null
        app.globalData.isLoggedIn = false
      }
    } catch (e) {
      // getApp() 在极少数时机可能取不到，忽略即可
    }
    if (this.onUpdate) this.onUpdate()
  },

  onUpdate: null // Set by pages that need to listen
}

module.exports = userStore
