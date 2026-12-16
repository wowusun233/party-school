const { get, post, put, del } = require('./request')

const api = {
  // Auth
  login: (data) => post('/auth/login', data),
  register: (data) => post('/auth/register', data),
  wechatLogin: (data) => post('/auth/wechat/login', data),
  // 首次微信登录（后端返回 need_bind）后认领已有账号：工号/用户名 + 密码
  bindWechat: (data) => post('/auth/wechat/bind', data),
  getProfile: () => get('/auth/me'),
  updateProfile: (data) => put('/auth/me', data),
  changePassword: (data) => put('/auth/me/password', data),
  joinOrg: (code) => post('/auth/join-org', { code }),
  uploadAvatar: (filePath) => {
    return new Promise((resolve, reject) => {
      wx.uploadFile({
        url: `${getApp().globalData.apiBase || 'http://localhost:8001/api/v1'}/upload/avatar`,
        filePath, name: 'file',
        header: { 'Authorization': `Bearer ${wx.getStorageSync('accessToken')}` },
        success: (res) => {
          // 上传接口的响应不一定是 JSON（网关错误页、空体等），解析失败要给出明确错误而不是抛异常
          try {
            resolve(JSON.parse(res.data))
          } catch (e) {
            reject(new Error('上传响应解析失败，请重试'))
          }
        },
        fail: reject,
      })
    })
  },

  // Organizations (public — no auth needed)
  getPublicOrgs: () => get('/orgs/public-list'),

  // Learning
  getPublicContents: (params) => get('/contents/public/list', params),
  getContentDetail: (id) => get(`/contents/${id}`),
  getMyTasks: (params) => get('/tasks/my/list', params),

  // Records (heartbeat)
  updateRecord: (data) => post('/records/', data),
  heartbeat: (data) => post('/records/heartbeat', data),
  getLeaderboard: (params) => get('/records/leaderboard', params),
  getOrgLeaderboard: (params) => get('/records/leaderboard/orgs', params),
  getMyStudyStats: () => get('/records/stats/my'),
  getMyRecords: (params) => get('/records/my', params),

  // 间隔复习（艾宾浩斯）
  getReviewToday: (horizonDays) => get(`/review/today?horizon_days=${horizonDays || 3}`),
  getReviewSummary: () => get('/review/summary'),

  // 微信登录可用性（后端配置检测，公开接口）
  getWechatStatus: () => get('/auth/wechat/status'),
  finishReviewCard: (id) => post(`/review/${id}/done`),
  submitReviewQuiz: (id, data) => post(`/review/${id}/quiz`, data),

  // Practice
  getRandomQuestions: (count) => get(`/questions/random/list?count=${count || 100}`),
  submitPractice: (data) => post('/questions/practice/submit', data),

  // Tests
  getMyTests: (params) => get('/tests/my/list', params),
  startTest: (testId) => post(`/tests/${testId}/start`),
  getAttempts: (testId) => get(`/tests/${testId}/attempts`),
  submitAnswer: (testId, attemptId, data) => post(`/tests/${testId}/attempts/${attemptId}/answers`, data),
  submitTest: (testId, attemptId) => post(`/tests/${testId}/attempts/${attemptId}/submit`),
  getTestResult: (testId, attemptId) => get(`/tests/${testId}/attempts/${attemptId}/result`),
  getMyResults: (params) => get('/tests/results/my', params),

  // AI
  getRecommendations: () => get('/ai/recommendations'),
  getMyEvaluation: () => get('/ai/evaluation/my-report'),
  getEvaluationHistory: () => get('/ai/evaluation/history'),
  deleteEvaluation: (id) => del(`/ai/evaluation/history/${id}`),
  generateEvaluation: () => post('/ai/evaluation/me'),
  // AI 题目解析：题库有解析则在其基础上深化；后端按题缓存，同一题第二次秒回
  getQuestionAnalysis: (questionId) => post('/ai/question-analysis', { question_id: questionId }),
  // AI 助教对话（带内容上下文，多轮；不缓存，每轮消耗 token）
  chatWithAgent: (data) => post('/ai/chat', data),
  // AI 助教：推荐追问（点开「更多问题」才请求）
  getFollowups: (data) => post('/ai/followups', data),

  // 关怀模式：语音合成（朗读全文 / 自动读题）
  synthesizeTts: (data) => post('/tts/synthesize', data),
  // 关怀模式：管理员联系电话（一键呼叫，公开接口）
  getContact: () => get('/system/contact'),
}

module.exports = api
