const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const storage = new Map()
let page, profilePage, target
global.Behavior = b => b
global.Page = p => { target = p }
global.wx = {
  getStorageSync: key => structuredClone(storage.get(key)),
  setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
  removeStorageSync: key => storage.delete(key),
  navigateTo: ({ url }) => { target = url },
  showToast() {}, pageScrollTo() {}, stopPullDownRefresh() {}
}
const store = require('../stores/userStore')
const credentials = require('../services/session-credentials')
const model = require('../subpkg-learning/branch/model')
require('../pages/profile/profile')
profilePage = target
require('../subpkg-learning/branch/index')
page = target

const tap = (index, extra) => ({ currentTarget: { dataset: { index, ...extra } } })
const secretary = { id: 4, role: 'branch_secretary', status: 'active', org_id: 8,
  real_name: '周书记', completed_tests: 2, total_learning_minutes: 11, avg_score: 77 }
const scope = { root_id: 8, orgs: [
  { id: 12, parent_id: 9, name: '学习组' }, { id: 8, parent_id: null, name: '党总支' },
  { id: 9, parent_id: 8, name: '第一支部' }, { id: 11, parent_id: 8, name: '学习组' }
] }
const summary = {
  total_users: 7, active_users: 3, completion_rate: 25, learning_record_count: 4, completed_record_count: 1,
  avg_study_seconds: 65, total_exams: 5, avg_score: 0, pass_rate: 0
}
const learning = {
  completion_by_org: [{ org_id: 12, org_name: '学习组', rate: 25, total: 4, completed: 1 }],
  duration_by_org: [{ org_id: 12, seconds: 3660 }], daily_active: [{ date: '2026-11-02', count: 3 }],
  top_contents: [{ title: '理论学习', learner_count: 3 }]
}
const student = {
  user_id: 5, real_name: '张学员', username: 'private_account', org_name: '学习组', duration_seconds: 512,
  learned_count: 2, completed_count: 0, required_count: 1, rate: 0, exam_count: 1, passed_count: 0,
  avg_score: 0, practice_count: 1
}
const detail = {
  student, learning: [{ content_title: '支部任务课', task_title: '学习周', required: true,
    status: 'not_started', duration_seconds: 0, progress_percent: 0 }],
  exams: [
    { test_type: 'formal_exam', title: '考核', is_passed: false, total_score: 0, max_score: 100, score_percent: 0,
      answer_counts: { total: 1, correct: 0, wrong: 1, unanswered: 0 }, answers: '禁止展示',
      submit_time: '2026-01-01T17:00:00Z' },
    { test_type: 'practice', title: '随堂练习', status: 'graded', is_passed: null }
  ]
}
const exams = {
  test_stats: [
    { title: '本月考试', test_type: 'formal_exam', participants: 1, expected: 2, pass_rate: 0,
      status: 'published', avg_score: 0, paper_title: '试卷一' },
    { title: '随堂练习', test_type: 'practice', participants: 1, expected: null, pass_rate: null,
      status: 'ended', avg_score: 55 }
  ],
  paper_stats: [{ name: '试卷一', participants: 1, pass_rate: null, avg_score: 0 }]
}
const knowledge = { learners: 7, observed: 2, due: 4,
  topics: [{ id: 'point:1', name: '请假范围', learners: 2, samples: 4, due: 2, mastery: 0.73, mean_recall: 0 },
    { id: 'point:2', name: '请假审批', learners: 2, samples: 2, due: 2, mastery: null, mean_recall: null }] }
let calls
function respond(req, data, statusCode = 200) { req.success({ statusCode, data: structuredClone(data) }) }
function mock(overrides = {}) {
  const routes = {
    '/auth/me': secretary, '/statistics/scope': scope, '/statistics/overview': summary, '/statistics/learning': learning,
    '/statistics/students': { items: [student], total: 11 }, '/statistics/students/5': detail,
    '/statistics/exams': exams, '/statistics/knowledge': knowledge, ...overrides
  }
  wx.request = req => {
    assert.equal(req.method, 'GET')
    assert.equal(req.header.Authorization, 'Bearer secretary')
    const route = req.url.split('/api/v1')[1]
    assert.ok(route in routes, route)
    calls.push([route, req.data])
    if (typeof routes[route] === 'function') routes[route](req)
    else respond(req, routes[route])
  }
}
function instance(def = page) {
  const p = { ...def, data: structuredClone(def.data), setData(patch) { Object.assign(this.data, structuredClone(patch)) } }
  if (p.onLoad) p.onLoad({ org_id: 111, user_id: 123 })
  return p
}
beforeEach(() => {
  target = null
  calls = []
  storage.clear()
  store.generation++
  store.data.userInfo = structuredClone(secretary)
  credentials.save('secretary')
  wx.setStorageSync('careMode', true)
  wx.setStorageSync('careFontScale', 5)
  mock()
})

test('“我的”仅在书记登录后提供入口，个人学习及成绩不混入支部统计', async () => {
  const p = instance(profilePage)
  await p.onShow()
  assert.equal(p.data.canViewBranch, true)
  assert.deepEqual(p.data.careStats, { minutes: 11, tests: 2, avgScore: 77 })
  p.onBranch()
  assert.equal(target, '/subpkg-learning/branch/index')
  assert.deepEqual(calls.map(c => c[0]), ['/auth/me'])
  await instance().onShow()
  assert.deepEqual(store.data.userInfo, { ...secretary, avatar_url: '' })
  mock({ '/auth/me': { ...secretary, role: 'member' } })
  target = null
  await p.onShow()
  p.onBranch()
  assert.equal(target, null)
  assert.equal(p.data.canViewBranch, false)
})

test('默认汇总，有权组织树可深入多级，切换后只请求选定直属组织，忽略篡改页面参数', async () => {
  const p = instance()
  await p.onShow()
  assert.equal(p.data.careRootClass, 'care care-fs-5')
  assert.equal(p.data.scope.id, null)
  assert.equal(p.data.summary.metrics[0].value, '7 人')
  assert.deepEqual(calls.slice(-2), [['/statistics/overview', {}], ['/statistics/learning', {}]])
  assert.match(JSON.stringify(p.data.rows), /1 小时 1 分钟/)
  p.onSection(tap(1))
  assert.equal(p.data.rows[0].title, '理论学习')
  p.onSection(tap(2))
  assert.equal(p.data.rows[0].title, '2026-11-02')
  p.onChoose()
  assert.deepEqual(p.data.rows.map(r => r.id), [null, 8, 9, 12, 11])
  assert.equal(p.data.rows[3].trail, '党总支 / 第一支部')
  await p.onScope(tap(1))
  assert.deepEqual(calls.at(-1)[1], { org_id: 8 })
  assert.equal(p.data.rows.length, 0)
  p.onChoose()
  p.onInput({ detail: { value: '学习组' } })
  await p.onSearch(tap())
  await p.onScope(tap(0))
  assert.equal(p.data.scope.id, 12)
  assert.deepEqual(calls.at(-1)[1], { org_id: 12 })
  assert.equal(p.data.search, '')
  await p.onTab(tap(2))
  assert.equal(p.data.summary.metrics[1].value, '0 分')
  assert.match(JSON.stringify(p.data.rows), /通过率 0%/)
  p.onSection(tap(1))
  assert.equal(p.data.rows[0].title, '随堂练习')
  p.onSection(tap(2))
  assert.equal(p.data.rows[0].title, '试卷一')
  await p.onTab(tap(3))
  assert.deepEqual(calls.at(-1), ['/statistics/knowledge', { org_id: 12 }])
  assert.equal(p.data.summary.metrics[2].value, '4 人次')
  assert.match(p.data.rows[0].value, /73%/)
  assert.match(p.data.rows[0].lines.join(' '), /待复习 2 人.*概率 0%/)
  assert.match(p.data.rows[1].value, /—/)
  p.onChoose()
  await p.onScope(tap(0))
  assert.deepEqual(calls.at(-1), ['/statistics/knowledge', {}])
})

test('学员搜索、分页、学习和答题详情保留组织边界，切换范围清空学员信息', async () => {
  const before = structuredClone(storage)
  const p = instance()
  await p.onShow()
  await p.onScope(tap(0))
  await p.onTab(tap(1))
  p.onInput({ detail: { value: '张'.repeat(55) } })
  await p.onSearch(tap())
  assert.equal(calls.at(-1)[1].keyword.length, 50)
  p.onInput({ detail: { value: ' 张 ' } })
  await p.onSearch(tap())
  await p.onPage(tap(null, { step: 1 }))
  assert.deepEqual(calls.at(-1), ['/statistics/students', { org_id: 12, page: 2, size: 10, keyword: '张' }])
  await p.onStudent(tap(0, { id: 999 }))
  assert.deepEqual(calls.at(-1), ['/statistics/students/5', { org_id: 12 }])
  assert.equal(p.data.summary.title, '张学员 · 编号 5')
  assert.equal(p.data.rows[0].value, '未开始')
  p.onSection(tap(1))
  assert.equal(p.data.rows[0].value, '未通过')
  assert.match(JSON.stringify(p.data.rows), /2026-01-02 01:00/)
  assert.doesNotMatch(JSON.stringify(p.data), /private_account|禁止展示/)
  assert.doesNotMatch(JSON.stringify(p.data.speakParts), /张学员|未通过/)
  p.onSection(tap(2))
  assert.equal(p.data.rows[0].title, '随堂练习')
  await p.onBack()
  assert.equal(p.data.page, 2)
  await p.onStudent(tap(0))
  p.onChoose()
  assert.doesNotMatch(JSON.stringify(p.data), /张学员|支部任务课/)
  await p.onScope(tap(1))
  assert.deepEqual(calls.at(-1), ['/statistics/students', { org_id: 8, page: 1, size: 10 }])
  assert.deepEqual(storage, before)
  p.onHide()
  assert.equal(p.data.scope, null)
  assert.equal(p._sheet, null)
  assert.doesNotMatch(JSON.stringify(p.data), /张学员|学习组/)
})

test('非书记、停用账号、无组织和异常范围均不请求统计，权限失效清空当前内容', async () => {
  for (const override of [{ role: 'member' }, { role: 'admin' }, { org_id: null }, { status: 'inactive' }]) {
    calls = []
    mock({ '/auth/me': { ...secretary, ...override } })
    const p = instance()
    await p.onShow()
    assert.equal(calls.length, 1)
    assert.ok(p.data.error)
  }
  mock({ '/statistics/scope': { ...scope, root_id: null } })
  const p = instance()
  await p.onShow()
  assert.equal(calls.at(-1)[0], '/statistics/scope')
  assert.equal(p.data.scope, null)
  mock({ '/statistics/students/5': req => respond(req, {}, 403) })
  await p.onPullDownRefresh()
  await p.onTab(tap(1))
  await p.onStudent(tap(0))
  assert.ok(p.data.error)
  assert.equal(p.data.scope, null)
  assert.doesNotMatch(JSON.stringify(p.data), /张学员|学习组/)
})

test('忽略旧范围的迟到响应，切账号后请求无法覆盖新数据', async () => {
  let waiting
  mock({ '/statistics/students': req => { waiting = req } })
  const p = instance()
  await p.onShow()
  const first = p.onTab(tap(1))
  p.onChoose()
  mock({ '/statistics/students': { total: 0, items: [] } })
  await p.onScope(tap(1))
  respond(waiting, { total: 1, items: [student] })
  await first
  assert.equal(p.data.scope.id, 8)
  assert.equal(p.data.rows.length, 0)
  mock({ '/statistics/knowledge': req => { waiting = req } })
  const old = p.onTab(tap(3))
  store.generation++
  respond(waiting, knowledge)
  await old
  assert.doesNotMatch(JSON.stringify(p.data), /学习组|请假审批/)
  assert.equal(p.data.scope, null)
})

test('组织搜索按页展示，异常孤立节点、重复节点或授权树之外的组织不出现', async () => {
  const options = model.scopes({ root_id: 8, orgs: [
    ...scope.orgs, { id: 9, parent_id: 12, name: '环路' }, { id: 15, parent_id: 88, name: '范围外' }
  ] }, 8)
  assert.deepEqual(options.map(o => o.id), [null, 8, 9, 12, 11])
  const extra = Array.from({ length: 50 }, (_, i) => ({ name: '支部' + i, id: 100 + i, parent_id: 8 }))
  mock({ '/statistics/scope': { ...scope, orgs: scope.orgs.concat(extra) } })
  wx.setStorageSync('careMode', false)
  const p = instance()
  await p.onShow()
  assert.equal(p.data.careRootClass, '')
  p.onChoose()
  assert.equal(p.data.pages, 6)
  assert.equal(p.data.rows.length, 10)
  await p.onPage(tap(null, { step: 1 }))
  assert.equal(p.data.page, 2)
})

test('支部页面仅从“我的”进入，已注册分包，常规和关怀界面事件均可用', () => {
  const app = require('../app.json')
  assert.ok(app.subPackages.find(p => p.root === 'subpkg-learning').pages.includes('branch/index'))
  const read = file => fs.readFileSync(require.resolve('../' + file + '.wxml'), 'utf8')
  const xml = read('subpkg-learning/branch/index')
  for (const [, handler] of xml.matchAll(/bind(?:tap|input|confirm)="(\w+)"/g)) assert.equal(typeof page[handler], 'function')
  assert.equal(read('pages/profile/profile').match(/bindtap="onBranch"/g).length, 2)
  assert.match(xml, /care-speak-bar/)
  assert.doesNotMatch(xml, /\{\{[^}]*\w+\(/)
})

test('学员名单缩减时换到最后一页，详情身份不一致或后台返回后需重新核验', async () => {
  const p = instance()
  await p.onShow()
  await p.onTab(tap(1))
  mock({ '/statistics/students': req => respond(req, { total: 1, items: req.data.page === 2 ? [] : [student] }),
    '/statistics/students/5': { ...detail, student: { ...student, user_id: 999 } } })
  await p.onPage(tap(null, { step: 1 }))
  assert.equal(p.data.page, 1)
  assert.equal(p.data.pages, 1)
  await p.onStudent(tap(0))
  assert.ok(p.data.error)
  assert.equal(p.data.scope, null)
  assert.doesNotMatch(JSON.stringify(p.data), /张学员|支部任务课/)
  await p.onShow()
  assert.equal(p.data.scope.id, null)
  let waiting
  mock({ '/statistics/students': req => { waiting = req } })
  const loading = p.onTab(tap(1))
  p.onHide()
  respond(waiting, { total: 1, items: [student] })
  await loading
  assert.equal(p._sheet, null)
  assert.doesNotMatch(JSON.stringify(p.data), /张学员|学习组/)
  mock({ '/auth/me': { ...secretary, role: 'member' } })
  await p.onShow()
  assert.equal(calls.at(-1)[0], '/auth/me')
  assert.ok(p.data.error)
})

test('退出后旧身份响应不会恢复书记入口', async () => {
  let waiting
  mock({ '/auth/me': req => { waiting = req } })
  const p = instance(profilePage)
  const request = p.onShow()
  store.generation++
  store.data.userInfo = null
  respond(waiting, secretary)
  await request
  assert.equal(p.data.canViewBranch, false)
  assert.equal(p.data.userInfo, null)
  assert.equal(store.data.userInfo, null)
})

require('../pages/settings/index')
const settings = target
test('书记在两种界面的设置里只读所属组织，朗读提示联系管理员，直接触发加入也无请求', async () => {
  mock({ '/auth/me': { ...secretary, org_name: '模拟支部' } })
  const p = instance(settings)
  for (const care of [false, true]) {
    wx.setStorageSync('careMode', care)
    await p.onShow()
    assert.equal(p.data.careMode, care)
    assert.equal(p.data.currentOrg, '模拟支部')
    assert.equal(p.data.orgMode, 'readonly')
    assert.match(p.data.speakParts[0].text, /模拟支部.*联系管理员/)
    p.onOrgCodeInput({ detail: { value: 'BR001' } })
    assert.equal(p.data.orgCode, '')
    p.setData({ orgCode: 'BR001' })
    await p.onJoinOrg()
  }
  assert.deepEqual(calls.map(c => c[0]), ['/auth/me', '/auth/me'])
  const xml = fs.readFileSync(require.resolve('../pages/settings/index.wxml'), 'utf8')
  assert.match(xml, /wx:if="{{orgMode === 'join'}}">\s*<text[^>]*>组织编码/)
  assert.match(xml, /wx:elif="{{orgMode === 'readonly'}}">如需变更所属组织，请联系管理员。/)
})

test('普通学员仍可通过组织编码加入，成功后刷新所属组织，切换账号后不能沿用加入权限', async () => {
  const user = { ...secretary, role: 'member', org_name: '原组织' }
  let posted = 0
  wx.request = req => {
    if (req.url.endsWith('/auth/me')) return respond(req, user)
    assert.equal(req.method, 'POST')
    assert.ok(req.url.endsWith('/auth/join-org'))
    assert.deepEqual(req.data, { code: 'BR001' })
    posted++
    user.org_name = '新组织'
    respond(req, { message: '加入成功' })
  }
  const p = instance(settings)
  await p.onShow()
  assert.equal(p.data.orgMode, 'join')
  p.onOrgCodeInput({ detail: { value: ' BR001 ' } })
  await Promise.all([p.onJoinOrg(), p.onJoinOrg()])
  assert.equal(posted, 1)
  assert.equal(p.data.currentOrg, '新组织')
  assert.equal(p.data.orgCode, '')
  p.onOrgCodeInput({ detail: { value: 'BR001' } })
  store.generation++
  await p.onJoinOrg()
  assert.equal(posted, 1)
  user.role = 'branch_secretary'
  await p.onShow()
  assert.equal(p.data.orgMode, 'readonly')
  assert.equal(p.data.orgCode, '')
})

test('设置页核对身份期间及网络失败时不显示加入表单，重试后恢复正确权限', async () => {
  let pending
  const p = instance(settings)
  mock({ '/auth/me': req => { pending = req } })
  const loading = p.onShow()
  assert.equal(p.data.orgMode, 'loading')
  respond(pending, {}, 500)
  await loading
  assert.equal(p.data.orgMode, 'error')
  p.setData({ orgCode: 'BR001' })
  await p.onJoinOrg()
  assert.equal(calls.length, 1)
  mock()
  await p.loadProfile()
  assert.equal(p.data.orgMode, 'readonly')
  assert.equal(p.data.orgCode, '')
})

require('../pages/index/index')
const home = target

test('关怀首页点“我的”切换到个人页，书记可打开“支部学习情况”', async () => {
  const me = home.data.careGrid.find(item => item.text === '我的')
  wx.switchTab = ({ url }) => { target = url }
  home.onCareGridTap(tap(0, { key: me.key }))
  assert.equal(target, '/pages/profile/profile')
  assert.ok(require('../app.json').tabBar.list.some(item => '/' + item.pagePath === target))
  const p = instance(profilePage)
  await p.onShow()
  assert.equal(p.data.careMode, true)
  assert.equal(p.data.canViewBranch, true)
  const wxml = fs.readFileSync(require.resolve('../pages/profile/profile.wxml'), 'utf8')
  assert.match(wxml, /<block wx:if="{{careMode}}">[\s\S]*?wx:if="{{canViewBranch}}"[^>]*bindtap="onBranch">支部学习情况/)
  p.onBranch()
  assert.equal(target, '/subpkg-learning/branch/index')
})
