import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

// Render the installed Ant components without starting Vite or a network connection.
const load = createRequire(import.meta.url)
function readComponent(path) {
  const saved = { ...load.extensions }
  try {
    load.extensions['.css'] = () => {}
    load.extensions['.tsx'] = load.extensions['.ts'] = (mod, fileName) => {
      const code = readFileSync(fileName, 'utf8').replaceAll('import.meta.env', '({})')
      mod._compile(ts.transpileModule(code, { fileName, compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true
      } }).outputText, fileName)
    }
    return load('../src/components/' + path)
  } finally {
    for (const key of ['.tsx', '.ts', '.css']) {
      if (key in saved) load.extensions[key] = saved[key]
      else delete load.extensions[key]
    }
  }
}
const render = (component, props) => renderToStaticMarkup(h(component, props))
const summary = { week_key:'2026-12-21', org_id:null, headline:'核对本周任务', scope_name:'全校' }

test('登录时铃铛收起，零待办、加载中、失败时也能点开，周报不会计入原有的 17 项', () => {
  const { default: TodoBell } = readComponent('TodoBell.tsx')
  for (const todos of [{ data:{total:0, items:[]} },{ loading:true },{ failed:true },{ data:{total:17, items:[]} }]) {
    const html = render(TodoBell, { todos })
    assert.match(html, /<button[^>]+aria-expanded="false"/)
    assert.doesNotMatch(html, /disabled|role="dialog"|本周教学管理分析/)
    if (todos.data) assert.ok(html.includes(todos.data.total + ' 项待办'))
  }
})

test('周报摘要显示未读和复查，读过的报告仍可打开', () => {
  const { WeeklyRow } = readComponent('WeeklyRow.tsx')
  const output = state => render(WeeklyRow, {summary, state, due:2})
  assert.match(output('unread'), /未读/)
  assert.match(output('unread'), /2 项.*复查/)
  assert.doesNotMatch(output('read'), /未读/)
  assert.match(output('read'), /<button.*核对本周任务/)
  assert.match(output('dismissed'), /本周无需处理/)
})

test('已读和无需处理只属于当前账号、权限、范围和本期，不留名单或周报内容', () => {
  const { readStatus, saveStatus } = readComponent('weeklyState.ts')
  const values = new Map()
  const storage = {setItem:(k,v)=>values.set(k,v), getItem:k=>values.get(k)}
  saveStatus('1:admin:9', summary, 'dismissed', storage)
  assert.equal(readStatus('1:admin:9', summary, storage),'dismissed')
  for (const owner of ['2:admin:9', '1:branch_secretary:9', '1:admin:8']) {
    assert.equal(readStatus(owner, summary, storage),'unread')
  }
  for (const patch of [{org_id:9}, {week_key:'2026-12-28'}]) {
    assert.equal(readStatus('1:admin:9', {...summary,...patch},storage),'unread')
  }
  assert.doesNotMatch(JSON.stringify([...values]), /全校|核对本周任务/)
  assert.equal(readStatus('owner', summary, {getItem(){ throw Error() }}),'unread')
})

test('少数人参与只列出覆盖人数，不显示题目、百分比或建议批量下发', () => {
  const { PracticeEvidence } = readComponent('WeeklyEvidence.tsx')
  const html = render(PracticeEvidence, {members:11, practice:{participants:2, limited:true, attempts:5,
    correct:1, topics:[{name:'不应显示的题目',participants:2,correct:1,attempts:5,limited:true,questions:[]}]}})
  assert.match(html, /11 人中有 2 人/)
  assert.doesNotMatch(html, /20%|不应显示的题目|发布/)
})

test('周报末尾用统计说明解释学习记录，有研判时保留建议来源', () => {
  const { WeekNotes } = readComponent('WeeklyDrawer.tsx')
  const data = {members:7, tasks:{changed:false}, practice:{participants:0, limited:true},
    priority:{focus:'empty', source:'local', advice:'正式考试另计。'}}
  const notes = (overrides, showEvidence=false) => render(WeekNotes, {data:{...data,...overrides},showEvidence})
  const empty = notes({})
  assert.match(empty, /<footer.*统计说明.*注册满 7 天.*单独登录不计入.*正式考试另计/)
  assert.doesNotMatch(empty, /教学建议|AI 建议|核对建议|参与人数或覆盖率不足/)
  assert.equal(notes({members:0}), '')
  const ai = notes({priority:{focus:'tasks',source:'ai',advice:'核对任务名单。'},tasks:{changed:true}}, true)
  assert.match(ai, /AI 建议.*核对任务名单.*统计说明.*当前名单.*知识点至少有 5 人/)
  assert.equal(ai.match(/当前名单/g).length, 1)
})

test('接口误回首页或周报对象时，阻止误读为组织列表或空周报', async () => {
  const api = readComponent('../services/teachingWeek.ts')
  const request = readComponent('../services/request.ts').default
  const previous = request.defaults.adapter
  try {
    for (const wrong of ['<!doctype html>', summary]) {
      request.defaults.adapter = async config => ({config, data:wrong, status:200, headers:{}})
      await assert.rejects(api.getWeeklyOrgs())
      await assert.rejects(api.getWeekDetail(undefined, false, new AbortController().signal))
    }
    request.defaults.adapter = async config => ({config, data:[{id:7,name:'第一支部'}], status:200, headers:{}})
    assert.deepEqual(await api.getWeeklyOrgs(),[{id:7,name:'第一支部'}])
  } finally {
    request.defaults.adapter = previous
  }
})

const detail = {
  ...summary, org_id:7, end:'2026-12-24T15:00:00+08:00', priority:{source:'local', headline:'重新核对后的事实'},
  learning:{participants:4,duration_seconds:4800,completed:11,self_study:{participants:4,duration_seconds:4800,completed:11}},
  organizations:[{id:7,name:'第一支部'}], tasks:{items:[]}, inactivity:{items:[]}, practice:{topics:[]},
}

test('无任务的周报展示自主学习人数、时长和完成量，混合学习单列自学部分', () => {
  const { StudyOverview, Facts } = readComponent('WeeklyDrawer.tsx')
  const data = {...detail, members:7, priority:{focus:'learning',headline:'本周有 4 名学员自主学习。'},
    tasks:{total:0,previous_total:0}, inactivity:{eligible:6,count:2},practice:{participants:0,limited:true,topics:[]}}
  const overview = render(StudyOverview, {data})
  assert.match(overview, /本周有 4 名学员自主学习.*学习参与人数.*<strong>4<\/strong> \/ 7 人.*累计学习时长.*1小时20分.*学完资料.*<strong>11<\/strong> 份/)
  assert.doesNotMatch(overview, /其中自主学习/)
  const facts = render(Facts, {data})
  assert.match(facts, /均无必修任务.*近 7 天无学习记录.*<strong>2<\/strong> \/ 6 人.*普通练习参与人数/)
  const mixed = render(StudyOverview, {data:{...data, learning:{...data.learning, duration_seconds:5100, participants:5}}})
  assert.match(mixed, /1小时25分.*其中自主学习.*4 人.*1小时20分.*11 份资料/)
  assert.doesNotMatch(render(StudyOverview, {data:{...data,members:0}}), /学习参与人数|累计学习时长/)
})

test('旧周报未提供本周学习数据时，不把缺失值误报成零', async () => {
  const api = readComponent('../services/teachingWeek.ts')
  const request = readComponent('../services/request.ts').default
  const previous = request.defaults.adapter
  try {
    request.defaults.adapter = async config => ({config,data:{...detail,learning:undefined},status:200,headers:{}})
    await assert.rejects(api.getWeekDetail(7, false, new AbortController().signal), /核对周报范围/)
  } finally {
    request.defaults.adapter = previous
  }
})

test('AI 请求失败只回查一次同一组织的详情，并采用服务端重新核对的事实', async () => {
  const { loadWeeklyReport } = readComponent('WeeklyDrawer.tsx')
  const request = readComponent('../services/request.ts').default
  const previous = request.defaults.adapter
  const {signal} = new AbortController()
  const calls = []
  try {
    request.defaults.adapter = async config => {
      calls.push([config.method, config.url, config.params.org_id])
      assert.equal(config.signal, signal)
      if (config.method === 'post') throw Error('AI 请求超时')
      return {config, data:detail, status:200, headers:{}}
    }
    assert.deepEqual(await loadWeeklyReport(7, true, signal), detail)
    assert.deepEqual(calls, [
      ['post','/admin/teaching-week/interpret',7],
      ['get','/admin/teaching-week/detail',7],
    ])
    request.defaults.adapter = async config => {
      if (config.method === 'post') throw Error('网关不可用')
      return {config, data:{...detail, org_id:8}, status:200, headers:{}}
    }
    await assert.rejects(loadWeeklyReport(7, true, signal), /核对周报范围/)
  } finally {
    request.defaults.adapter = previous
  }
})

test('鉴权拒绝、切换组织取消请求和普通详情失败时不再请求其他周报', async () => {
  const { loadWeeklyReport } = readComponent('WeeklyDrawer.tsx')
  const request = readComponent('../services/request.ts').default
  const previous = request.defaults.adapter
  try {
    for (const status of [401,403,'abort','detail']) {
      const controller = new AbortController()
      const calls = []
      request.defaults.adapter = async config => {
        calls.push(config.method)
        if (status === 'abort') controller.abort()
        throw Object.assign(Error('请求失败'), {
          config:{...config, _retry:true}, isAxiosError:true, response:{status:typeof status === 'number' ? status : 503},
        })
      }
      await assert.rejects(loadWeeklyReport(7, status !== 'detail', controller.signal))
      assert.deepEqual(calls, [status === 'detail' ? 'get' : 'post'])
    }
  } finally {
    request.defaults.adapter = previous
  }
})
