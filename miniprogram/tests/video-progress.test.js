const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
let definition
global.Behavior = b => b
global.Page = page => { definition = page }
global.wx = { getStorageSync: () => '', showToast() {} }
const pagePath = '../subpkg-learning/content-detail/index'
require(pagePath)
const api = require('../services/api')

function video(t) {
  let now = 1000000
  t.mock.method(Date, 'now', () => now)
  const sent = []
  t.mock.method(api, 'heartbeat', async payload => { sent.push(payload) })
  const page = {
    ...definition,
    data: { ...definition.data, contentType: 'video', contentId: '2', taskId: '5' },
    setData(patch) { Object.assign(this.data, patch) }
  }
  t.after(() => clearInterval(page.heartbeatTimer))
  function progress(ms, currentTime) {
    now += ms
    page.onVideoProgress({ detail: { currentTime } })
  }
  async function seconds() {
    await page._heartbeatQueue
    return sent.map(p => p.elapsed_seconds)
  }
  return { page, sent, progress, seconds, wait(ms) { now += ms } }
}

test('仅打开播放器或播放卡住时不计时，结束事件不重复上报', async t => {
  const { page, wait, seconds } = video(t)
  page.onVideoPlay()
  wait(15000)
  page.onVideoPause()
  wait(8000)
  page.onVideoEnded()
  assert.deepEqual(await seconds(), [])
})

test('正常播放十秒上报，重复播放事件不丢时间，暂停和结束只结算一次', async t => {
  const { page, progress, sent, seconds, wait } = video(t)
  page.onVideoPlay()
  for (let i = 1; i <= 12; i++) {
    progress(1000, i)
    if (i === 4) page.onVideoPlay()
  }
  assert.deepEqual(await seconds(), [10])
  page.onVideoPause()
  wait(10000)
  page.onVideoEnded()
  assert.deepEqual(await seconds(), [10, 2])
  assert.deepEqual(sent[0], { content_id: '2', task_id: 5, elapsed_seconds: 10, read_ratio: 0 })
})

test('缓冲和无回调的卡顿不补计，恢复后继续累计', async t => {
  const { page, progress, seconds } = video(t)
  assert.match(fs.readFileSync(require.resolve(pagePath + '.wxml'), 'utf8'), /bindwaiting="onVideoWaiting"/)
  page.onVideoPlay()
  progress(1000, 1)
  page.onVideoWaiting()
  progress(30000, 1)
  progress(1000, 2)
  progress(12000, 2.1)
  progress(1000, 3.1)
  page.onVideoPause()
  assert.deepEqual(await seconds(), [1, 2])
})

test('前后台切换和播放错误后不再按旧播放状态计时', async t => {
  const { page, progress, seconds, wait } = video(t)
  page.onVideoPlay()
  progress(1000, 1)
  page.onHide()
  progress(20000, 21)
  page.onShow()
  wait(12000)
  page.onVideoError()
  page.onHide()
  page.onShow()
  progress(1000, 22)
  progress(1000, 23)
  page.onVideoEnded()
  assert.deepEqual(await seconds(), [1])
})

test('跳转和静止画面不增加时长，倍速按实际观看时间算，保留不足一秒的余量', async t => {
  const { page, progress, seconds, wait } = video(t)
  page.onVideoPlay()
  progress(600, 1.2)
  page.onVideoPause()
  wait(5000)
  page.onVideoPlay()
  progress(600, 2.4)
  progress(1000, 120)
  progress(1000, 120)
  progress(1000, 10)
  progress(1000, 12)
  page.onVideoEnded()
  assert.deepEqual(await seconds(), [2])
})

test('切回前台按新采样计时，退出页面只结算一次', async t => {
  const { page, progress, seconds } = video(t)
  page.onVideoPlay()
  progress(1000, 1)
  page.onHide()
  progress(60000, 61)
  page.onShow()
  progress(250, 61.25)
  for (let i = 1; i <= 8; i++) progress(250, 61.25 + i / 4)
  page.onUnload()
  progress(1000, 64.25)
  page.onVideoPause()
  assert.deepEqual(await seconds(), [1, 2])
})

test('上一次请求未结束时，尾段时长按暂停时刻冻结并排队', async t => {
  const { page, progress, wait } = video(t)
  let release
  const sent = []
  api.heartbeat.mock.mockImplementation(payload => {
    sent.push(payload.elapsed_seconds)
    if (sent.length === 1) return new Promise(resolve => { release = resolve })
  })
  page.onVideoPlay()
  for (let i = 1; i <= 13; i++) progress(1000, i)
  page.onVideoPause()
  wait(30000)
  assert.deepEqual(sent, [10])
  release()
  await page._heartbeatQueue
  assert.deepEqual(sent, [10, 3])
})
