// Only used by the local demo and its standalone export. Never call the live API.
import { useState } from 'react'
import ReactDOM from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { ConfigProvider, App, Button } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { antdTheme } from './src/theme/antdTheme'
import { chooseLandscape } from './src/theme/landscape'
import './src/styles/global.css'
import { useAuthStore } from './src/stores/authStore'
import request from './src/services/request'
import School from './src/App'
import { VoiceCheck } from './src/pages/AIQuery/Voice'
import './assistant-preview.css'
import dayjs from 'dayjs'
import { previewExamRow, previewStatistics } from './assistant-statistics'
import { branchOptions } from './src/pages/Statistics/branchOptions'

document.documentElement.dataset.preview = 'true'

const groups=[
  {id:1,name:'25级学生党支部',org_code:'A01',org_type:'branch',parent_id:null},
  {id:2,name:'智科251',org_code:'A02',org_type:'branch',parent_id:1},
  {id:3,name:'智科252',org_code:'A03',org_type:'branch',parent_id:1}
]
function profile(admin:boolean) {
  return {id:admin?90002:90001,username:admin?'admin':'secretary',real_name:admin?'演示管理员':'演示书记',role:admin?'super_admin':'branch_secretary',org_id:1,org_name:groups[0].name,avatar_url:''}
}
const user=profile(location.hash==='#admin')
useAuthStore.persist.setOptions({name:'assistant-demo-only'})
useAuthStore.setState({user,isAuthenticated:true,accessToken:null,refreshToken:null})
const now=dayjs().startOf('day')
const stamp=(days:number,hour=9)=>now.add(days,'day').hour(hour).format('YYYY-MM-DDTHH:mm:ss')
const articles=['中国共产党章程学习要点','基层党组织的基本职责','专题学习与社会实践','党员的权利和义务','组织生活会学习指南','志愿服务案例选读'].map((name,i)=>({id:i+1,name,count:[8,4,0,2,1,1][i],readers:[14,7,0,18,3,20][i]}))
const questions=['党的根本宗旨是什么？','党的组织原则是什么？','入党誓词包含哪些内容？','党员的基本义务有哪些？','如何开展批评与自我批评？','党员教育有哪些基本方式？'].map((name,i)=>({id:i+1,name,count:[9,6,4,2,1,0][i],attempts:[16,10,12,4,11,0][i]}))
const sheet={id:10,title:'党章基础知识测验',duration_minutes:30,status:'published',created_by:user.id,created_at:stamp(-75),question_count:4,total_score:20,
  questions:questions.slice(0,4).map(q=>({question_id:q.id,stem:q.name,score:5,question_type:'single_choice'})),pass_score:12}
const everyOrg=groups.map(g=>({assignee_type:'org',assignee_id:g.id}))
const demoExam={status:'ended',test_type:'formal_exam',created_by:user.id,max_attempts:2,paper_id:sheet.id,paper_title:sheet.title,assignments:everyOrg}
const db:any={
  orgs:groups,
  contents:articles.map(a=>({id:a.id,title:a.name,content_type:'article',status:'published',is_public:true,body:'本地示例正文，供学习内容管理预览。',created_at:stamp(-35),published_at:stamp(-31),view_count:33+a.readers,tags:[]})),
  questions:questions.map(q=>({id:q.id,stem:q.name,status:'active',score:5,difficulty:'easy',question_type:'single_choice',options:[{key:'A',text:'示例选项一'},{key:'B',text:'示例选项二'}],answer:'A',created_at:stamp(-7)})),
  users:Array.from({length:33},(_,i)=>{const org=groups[i<26?0:i<29?1:2];return {id:100+i,username:'demo'+(i+1),real_name:'示例学员 '+(i+1),role:'member',status:'active',org_id:org.id,org_name:org.name,created_at:stamp(-80)}}),
  tasks:[...groups.map((org,i)=>({
    id:11+i,title:['党章专题阅读','基层组织建设专题','党员义务专题'][i],org_id:org.id,org_name:org.name,
    assigned_by:user.id,status:'active',start_date:stamp(-30).slice(0,10),end_date:stamp(5).slice(0,10),
    content_items:articles.slice(i,i+3).map(a=>({content_id:a.id,title:a.name,content_type:'article'})),
    is_mandatory:true,created_at:stamp(-30)
  })),{
    id:14,title:'志愿服务拓展阅读',org_id:1,org_name:groups[0].name,
    assigned_by:user.id,status:'active',start_date:stamp(-30).slice(0,10),end_date:stamp(5).slice(0,10),
    content_items:[{content_id:6,title:articles[5].name,content_type:'article'}],is_mandatory:false,created_at:stamp(-30)
  }],
  tests:[
    {...demoExam,id:12,title:'支部专题测验',status:'published',created_at:stamp(-1),max_attempts:1,start_time:stamp(1,10),end_time:stamp(1,11),assignments:everyOrg.slice(0,1)},
    {...demoExam,id:13,title:'党章学习阶段考核',status:'published',created_at:stamp(-5),start_time:stamp(-3),end_time:stamp(2,18)},
    {...demoExam,id:14,title:'党章基础专项练习',test_type:'practice',created_at:stamp(-12),start_time:stamp(-10),end_time:stamp(-4,18),assignments:[]},
    {...demoExam,id:15,title:'党员权利义务测验',created_at:stamp(-36),start_time:stamp(-33),end_time:stamp(-32,18)},
    {...demoExam,id:16,title:'党章基础知识摸底',created_at:stamp(-69),start_time:stamp(-65),end_time:stamp(-64,18)}
  ],
  papers:[sheet,...[
    ['党章基础知识进阶卷','published'],['党员权利和义务','published'],['党章学习综合卷','draft'],
    ['支部工作基础知识','draft'],['党的组织原则','published'],['志愿服务案例分析','archived'],
    ['党章学习入门卷','archived'],['党员教育专题','published'],['党史知识竞赛','draft'],
    ['组织生活会实务','published'],['党章基础知识巩固卷','published']
  ].map(([title,status],i)=>({...sheet,id:11+i,title,status,created_at:stamp(-76-i)}))]
}
let seq=200
const history:any[]=[]
const rows=(key:string):any[]=>db[key]
const orgName=(id:number)=>groups.find(o=>o.id===id)?.name
function options(id:number,days:number) {
  const members=rows('users').filter(u=>u.org_id===id&&u.status==='active'&&u.role==='member').length
  const factor=(id===1?1:0.6)+(days>7 ? 0.1:0)+(days>30 ? 0.1:0)
  const active=Math.min(members,Math.round(members*.8+(days>7?2:0)))
  const n=(num:number)=>Math.min(active,Math.round(num*members*factor/26))
  return {start:now.subtract(days-1,'day').format('YYYY-MM-DD'),end:now.format('YYYY-MM-DD'),members,active,
    articles:rows('contents').filter(c=>c.status==='published'&&c.content_type==='article').map(c=>{
      const stat=articles.find(a=>a.id===c.id)
      const readers=n(stat?.readers||0)
      return {id:c.id,name:c.title,count:n(stat?.count||0),readers,unread:members-readers}
    }).sort((a,b)=>a.readers-b.readers||b.count-a.count||a.id-b.id),
    questions:rows('questions').filter(q=>q.status==='active').map(q=>{
      const stat=questions.find(x=>x.id===q.id)
      return {id:q.id,name:q.stem,count:n(stat?.count||0),attempts:n(stat?.attempts||0)}
    }).sort((a,b)=>b.count-a.count),
    windows:rows('tests').filter(t=>t.status==='published'&&t.assignments?.some((a:any)=>a.assignee_type==='org'&&a.assignee_id===id)).map(t=>({start:t.start_time,end:t.end_time}))
  }
}
function page(items:any[],p:any) {
  const size=p.page_size||p.pageSize||p.size||20, index=p.page||p.current||1
  return {items:items.slice((index-1)*size,index*size),total:items.length,page:index,page_size:size}
}
function tree(parent:number|null=null):any[]{
  return groups.filter(g=>(g.parent_id??null)===parent).map(g=>({...g,member_count:rows('users').filter(u=>u.org_id===g.id).length,children:tree(g.id)}))
}
const defaultWeights={engagement:30,knowledge:25,completion:25,exam_performance:15,consistency:5,overall_quality:0}
let weights={...defaultWeights}
function previewScope(orgId?: number) {
  const current = useAuthStore.getState().user
  if (!current || !['admin', 'super_admin', 'branch_secretary'].includes(current.role)) throw new Error('无权查看统计数据')
  const admin = current.role !== 'branch_secretary'
  const rootId = admin ? null : current.org_id
  const allowed = admin ? groups.map(g => g.id) : branchOptions({ root_id: rootId, orgs: groups }, current.org_id)
    .flatMap(o => typeof o.value === 'number' ? [o.value] : [])
  if (!admin && (!allowed.length || (orgId != null && !allowed.includes(orgId)))) throw new Error('无权查看该组织')
  return { admin, rootId, allowed }
}
function stats(path:string,p:any,method:string,body:any){
  const orgId=p.org_id
  const {admin,rootId,allowed}=previewScope(orgId)
  if(path==='/statistics/scope')return {root_id:rootId,orgs:groups.filter(g=>allowed.includes(g.id))}
  if(path==='/statistics/export')throw new Error('请连接真实后台导出统计报表')
  if(path==='/statistics/eval-weights'){
    if(!admin)throw new Error('仅管理员可以设置评分权重')
    if(method==='put')weights={...body}
    return {weights,defaults:defaultWeights}
  }
  if(path==='/statistics/ai'){
    const count=history.filter(h=>admin&&orgId==null||
      (allowed.includes(h.author_org_id)&&(orgId==null||h.author_org_id===orgId)&&h.author_role==='branch_secretary')).length
    return {total:count,conversation_count:count,days:p.days||7,ai_users:!admin&&count?1:0,success_rate:count?100:0,avg_elapsed_ms:0,by_source:[],by_role:[],trend_days:[],trend_by_source:{}}
  }
  if(path==='/statistics/ranking')return page([],p)
  return previewStatistics(db,now,path,{...p,scopeIds:admin?undefined:allowed})
}
// 仅使用本页内存里的示例学员。以学员编号生成可重复的练习、学习和积分记录，
// 因此同一周期内的支部汇总、个人榜和下钻明细能逐项核对。
function previewQuery(body:any, current:any) {
  const replay=history.find(row=>row.id===body.replay_id)
  const parent=history.find(row=>row.id===body.parent_id)
  const prior=replay||parent
  const q:string=(replay?.query_text||body.query_text||'').normalize('NFKC').trim()
  const admin=current?.role==='super_admin'||current?.role==='admin'
  const old=prior?.chart_config
  const ranking=/排行榜|积分|个人榜|支部榜|组织榜|总榜/.test(q)||!!(old?.board&&/^(?:查看|看)?(?:今日|本周|本月|前\s*\d+\s*名)$/.test(q))
  const byOrg=ranking&&admin&&!/个人|学员|成员/.test(q)&&(/支部榜|组织榜|人均|各支部/.test(q)||old?.board==='org')
  const period=/今日|今天/.test(q)?'day':/本月|这个月/.test(q)?'month':/总榜|总积分|累计/.test(q)?'all'
    :/本周|这周/.test(q)?'week':old?.period||'week'
  const periodNames:Record<string,string>={day:'今日',week:'本周',month:'本月',all:'累计'}
  const range=ranking?periodNames[period]:q.match(/近\d+天|今日|本周|本月/)?.[0]||prior?.range||'近7天'
  const days=range==='本月'?now.date():range==='今日'?1:range==='累计'?90:parseInt(range.slice(1))||7
  const explicit=groups.find(g=>q.includes(g.name))?.id||body.org_id
  const oid=byOrg||(/各支部|全部|全校/.test(q)&&admin)?undefined
    :explicit||(/本支部|本组织/.test(q)?current?.org_id:prior?.oid)||(!admin?current?.org_id:undefined)
  const selected=body.indices?.map((i:number)=>parent?.data[i]).filter(Boolean)
  const scope=groups.filter(g=>(!oid||g.id===oid)&&(!selected?.[0]?.组织||selected.some((r:any)=>r.组织===g.name)))
  const members=rows('users').filter(u=>u.status==='active'&&u.role==='member'&&scope.some(g=>g.id===u.org_id)
    &&(!selected?.[0]?.学员||selected.some((r:any)=>r.学员===u.real_name))).map(u=>{
    const i=u.id-99
    const attempts=days+3+(i*11)%19
    const correct=Math.round(attempts*(.56+(i*7)%43/100))
    const assigned=4, done=i%7===0?1:i%3===0?4:3
    const overdue=i%5===0||i%7===0?Math.min(assigned-done,1+i%2):0
    const minutes=Math.round((5+(i*17)%43)*Math.sqrt(days))
    const read=Math.floor(minutes/12)
    return {name:u.real_name,org:u.org_id,attempts,correct,assigned,done,overdue,minutes,read,points:minutes+read*5}
  })
  const sum=(list:typeof members,k:'attempts'|'correct'|'assigned'|'done'|'overdue'|'points'|'minutes'|'read')=>
    list.reduce((n,m)=>n+m[k],0)
  const pct=(a:number,b:number)=>b?Math.round(a*1000/b)/10:0
  const grouped=scope.map(g=>({g,list:members.filter(m=>m.org===g.id)})).filter(x=>x.list.length)
  const label=oid?orgName(oid):'全部示例支部'
  const result:any={id:++seq,query_text:q,root_id:parent?.root_id||seq,turn:(parent?.turn||0)+1,
    parent_id:parent?.id,parent_question:parent?.query_text,favorite:false,available:true,created_at:new Date().toISOString(),
    range,oid,filters:['本地示例',label,range],source:'由浏览器生成的模拟记录，仅供体验，未查询真实后台。',
    choices:[],data:[],analysis:'',advice:'',suggested_questions:[]}
  function show(data:any[],key:string,x_field:string,type:string,answer:string,analysis:string,advice:string,suggestions:string[]){
    result.data=data
    result.answer_text='示例数据 · '+(data.length?answer:'当前范围没有匹配记录，请调整筛选后再试。')
    result.analysis=analysis
    result.advice=advice
    result.suggested_questions=suggestions
    if(data.length)result.chart_config={key,x_field,type,title:label+' · '+range,allowed:['bar','horizontal','dot']}
    return result
  }
  if(ranking) {
    const limit=Math.min(100,Math.max(1,Number(q.match(/前\s*(\d+)\s*名/)?.[1])||old?.limit||10))
    const org_by_rank:Record<string,number>={}
    const board=byOrg?grouped.map(({g,list})=>{
      const total=sum(list,'points')
      return {id:g.id,组织:g.name,人均积分:Math.round(total*10/list.length)/10,总积分:total,
        人数:list.length,学习分钟:sum(list,'minutes'),完成篇数:sum(list,'read')}
    }).sort((a,b)=>b.人均积分-a.人均积分||b.总积分-a.总积分||a.id-b.id)
      .slice(0,limit).map(({id,...r},i)=>{org_by_rank[i+1]=id;return {名次:i+1,...r}})
      :members.slice().sort((a,b)=>b.points-a.points||b.minutes-a.minutes).slice(0,limit)
        .map((m,i)=>({名次:i+1,学员:m.name,组织:orgName(m.org),积分:m.points,学习分钟:m.minutes,完成篇数:m.read}))
    const kind=byOrg?'支部榜':'个人榜',metric=byOrg?'人均积分':'积分',axis=byOrg?'组织':'学员'
    const first:any=board[0]
    show(board,metric,axis,'horizontal',range+kind+'共展示 '+board.length+' 条，**'+first?.[axis]+'** 以 '+first?.[metric]+' 分排名第一。',
      byOrg?'按支部人均积分排序，便于比较不同规模的支部。':'按个人积分从高到低排列，积分相同时优先显示学习时间更长的学员。',
      byOrg?'点击支部条目，可继续查看该支部的个人榜。':'可切换统计周期，或点击学习分钟、完成篇数对比同一批学员。',
      [byOrg?'查看全部个人榜':admin?'查看支部榜':'查看今日个人榜',period==='month'?'查看本周积分榜':'查看本月积分榜','查看总榜'])
    if(result.chart_config)Object.assign(result.chart_config,{board:byOrg?'org':'personal',period,limit,scoped:!!oid&&admin,org_by_rank})
    return result
  }
  if(/逾期|过期|超期|未完成.*任务/.test(q)){
    const tasks=members.filter(m=>m.overdue).map(m=>({学员:m.name,组织:orgName(m.org),必修:'是',
      已逾期:m.overdue,逾期天数:1+(m.attempts%6),待补任务:m.overdue===2?'党章导读、组织生活学习':'党章导读'}))
      .sort((a,b)=>b.逾期天数-a.逾期天数)
    return show(tasks,'逾期天数','学员','horizontal',tasks.length+' 名学员仍有 **'+sum(members,'overdue')+' 项**必修任务逾期未完成。',
      '每人展示最早逾期任务的逾期天数，已逾期列统计该学员全部逾期项。','建议优先联系逾期时间较长或有多项未完成任务的学员。',
      ['本月学习完成率','查看文章阅读情况','根据本支部学习情况发布学习任务'])
  }
  if(/完成率|任务进度|学习进度|任务完成|完成情况/.test(q)){
    const data=grouped.map(({g,list})=>{
      const total=sum(list,'assigned'),done=sum(list,'done'),late=sum(list,'overdue')
      return {组织:g.name,'任务完成率%':pct(done,total),已分配:total,已完成:done,待完成:total-done-late,已逾期:late}
    })
    const done=sum(members,'done'),total=sum(members,'assigned')
    return show(data,'任务完成率%','组织',data.length===1?'gauge':'bar','已完成 '+done+' / '+total+' 项学习任务，整体完成率 **'+pct(done,total)+'%**。',
      '完成率按已完成任务人次除以已分配人次计算，待完成与已逾期分别列示。','切换堆叠柱状图查看各支部的任务状态分布。',
      ['本月逾期未完成的必修任务','近30天自主练习正确率','查看文章阅读情况'])
  }
  if(/正确率|准确率|自主练习|答题情况/.test(q)&&!/错题|错答/.test(q)){
    const data=members.map(m=>({学员:m.name,组织:orgName(m.org),'正确率%':pct(m.correct,m.attempts),答题数:m.attempts,正确数:m.correct}))
      .sort((a,b)=>a['正确率%']-b['正确率%'])
    const correct=sum(members,'correct'),total=sum(members,'attempts')
    return show(data,'正确率%','学员','horizontal',members.length+' 人共答题 '+total+' 次，答对 '+correct+' 次，整体正确率 **'+pct(correct,total)+'%**。',
      '按个人正确率从低到高排列。整体正确率按所有作答次数加权计算。','先查看高频错题，再根据薄弱知识点拟定练习卷。',
      ['查看练习错题','根据本支部错题组卷','本月学习完成率'])
  }
  const facts=scope.map(g=>options(g.id,days))
  if(/题|练习|错答/.test(q)){
    const data=(facts[0]?.questions||[]).map(item=>({题目:item.name,首答错误人数:facts.reduce((n,f)=>n+(f.questions.find(x=>x.id===item.id)?.count||0),0)}))
      .sort((a,b)=>b.首答错误人数-a.首答错误人数)
    return show(data,'首答错误人数','题目','horizontal','已汇总 '+data.length+' 道练习题的首答错误情况。',
      '首答错误人数按题目从多到少排列。','可选择高频错题组卷，再安排考试。',['根据本支部错题组卷','近30天自主练习正确率'])
  }
  if(/阅读|未读|文章|资料/.test(q)){
    const data=(facts[0]?.articles||[]).map(item=>({资料:item.name,未读人数:facts.reduce((n,f)=>n+(f.articles.find(x=>x.id===item.id)?.unread||0),0)}))
      .sort((a,b)=>b.未读人数-a.未读人数)
    return show(data,'未读人数','资料','horizontal','已汇总 '+data.length+' 篇文章的未读情况。',
      '按未读人数从多到少排列。','可将阅读覆盖较低的文章纳入下次学习任务。',['根据本支部阅读人数最少的文章发布学习任务','本月学习完成率'])
  }
  result.answer_text='本地预览仅演示学习完成率、练习正确率、逾期任务、积分榜、文章阅读和错题分析。请试试下方问题。'
  result.suggested_questions=['本月学习完成率','近30天自主练习正确率','本周个人积分榜','本月逾期未完成的必修任务']
  return result
}
function mock(config:any) {
  const path=config.url.split('?')[0].replace(/\/$/,'')
  const method=config.method,p=config.params||{}
  const body=(typeof config.data==='string'?JSON.parse(config.data):config.data)||{}
  const [,key,id,sub,child]=path.split('/')
  const current=useAuthStore.getState().user
  let data:any=[]
  if(path==='/auth/login'){
    if(!['admin','secretary'].includes(body.username)||body.password!=='demo1234')throw new Error('请使用顶部提示的演示账号和密码')
    data={user:profile(body.username==='admin'),access_token:'preview',refresh_token:'preview'}
  }
  else if(path==='/admin/todos') data={total:0,items:[]}
  else if(path==='/orgs/tree')data=tree()
  else if(key==='orgs'&&sub==='members'){
    if(method==='put'){
      const u=rows('users').find(x=>x.id===+child)
      u.org_id=body.target_org_id;u.org_name=orgName(u.org_id)
      data=u
    }else data=page(rows('users').filter(u=>u.org_id===+id),p)
  }
  else if(key==='adaptive'||key==='policy-revisions')throw new Error('离线预览仅提供示例题库。请在连接配套后端的管理后台使用此功能。')
  else if(path==='/questions/categories'||path==='/categories')data=[{id:1,name:'党章学习'}]
  else if(path==='/tags')data=[]
  else if(path==='/papers/groups')data=page([],p)
  else if(key==='tests'&&sub==='results')data=[]
  else if (method==='get' && !id && (key==='tests' || key==='papers')) {
    const secretary = key==='tests' && current?.role==='branch_secretary'
    const allowed = secretary ? previewScope(p.org_id).allowed : undefined
    const scope = secretary && p.org_id!=null ? [p.org_id] : allowed
    const keyword = p.keyword?.trim().toLowerCase()
    const items = rows(key).flatMap(row => {
      if (p.status && row.status !== p.status) return []
      if (key==='papers') return !keyword || row.title.toLowerCase().includes(keyword) ? [row] : []
      if (p.test_type && row.test_type !== p.test_type) return []
      if ((p.start_date || p.end_date) && !row.start_time && !row.end_time) return []
      if (p.start_date && row.end_time && row.end_time.slice(0,10)<p.start_date) return []
      if (p.end_date && row.start_time && row.start_time.slice(0,10)>p.end_date) return []
      const paper_title = rows('papers').find(paper=>paper.id===row.paper_id)?.title ?? row.paper_title
      if (keyword && ![row.title,paper_title,row.paper_group_title].some(t=>t?.toLowerCase().includes(keyword))) return []
      const view = previewExamRow({...row,paper_title}, rows('users'), scope, secretary ? current.id : undefined)
      return !secretary || view.assignments.length || (p.org_id==null && row.created_by===current.id) ? [view] : []
    })
    data = page(items,p)
  }
  else if (method==='get' && !id && current?.role==='branch_secretary' && ['users','tasks'].includes(key)) {
    const { allowed } = previewScope(p.org_id)
    const scope = p.org_id == null ? allowed : [p.org_id]
    const matches = (row:any) => (!p.status || row.status===p.status) && (!p.role || row.role===p.role) &&
      (!p.keyword || [row.title,row.real_name,row.username].some(v=>v?.includes(p.keyword)))
    data=page(rows(key).filter(row=>scope.includes(row.org_id) && matches(row)),p)
  }
  else if(key==='records'&&id==='task')data={items:[],total:0,completed:0}
  else if(path==='/collect/sources')data=[{key:'12371',name:'共产党员网'},{key:'qstheory',name:'求是网'},{key:'people_dangjian',name:'人民网党建'}]
  else if(path==='/collect/search') data={items:[1,2].map(n=>({title:body.keyword+' · 示例文章 '+n,source_key:'12371',source_name:'模拟采集来源',summary:'这是本地预览结果，供测试预览正文和导入草稿。',relevance:98-n,url:'https://example.invalid/'+n,preview:{body:'这是示例文章正文，仅用于演示智能采集、核对和导入学习内容库的流程。'.repeat(12),source:'预览示例'}}))}
  else if(key==='statistics')data=stats(path,p,method,body)
  else if(path==='/ai/assistant/options')data=p.org_id?options(p.org_id,p.days||7):groups
  else if(path==='/ai/nl-query/history')data=history.slice(0,50)
  else if(path==='/ai/nl-query'){
    data=previewQuery(body,current)
    history.unshift({...data,author_org_id:current?.org_id,author_role:current?.role})
  } else if(path.startsWith('/ai/nl-query/history/')){
    data=history.find(x=>x.id===+child)
    if(!data)throw new Error('这条预览记录已删除，请重新查询')
    if(path.endsWith('/favorite'))data.favorite=!data.favorite
  } else if(key==='ai'&&method==='delete') {
    const i=history.findIndex(x=>x.id===+sub)
    if(i>=0)history.splice(i,1)
  } else if(Object.prototype.hasOwnProperty.call(db,key)){
    const list=rows(key),record=list.find(r=>r.id===+id)
    if(method==='get'){
      if(id)data=record
      else data=page(list.filter(row=>['status','role','org_id','content_type','test_type','question_type'].every(k=>!p[k]||p[k]===row[k])&&
        (!p.keyword||[row.title,row.name,row.real_name,row.stem].some(v=>v?.includes(p.keyword)))),p)
    } else if(method==='delete'&&record&&!sub){
      list.splice(list.indexOf(record),1)
    } else if((method==='post'&&!id)||(method==='put'&&record&&(!sub||['status','role'].includes(sub)))){
      const draft=['tasks','papers','tests','contents'].includes(key)
      const row=record||{id:++seq,status:draft?'draft':'active',created_at:dayjs().format('YYYY-MM-DDTHH:mm:ss'),created_by:current?.id,assigned_by:current?.id}
      if(key==='orgs'&&body.parent_id){
        let ancestor=groups.find(o=>o.id===body.parent_id)
        while(ancestor){if(ancestor.id===row.id)throw new Error('组织不能移到自身或其下级');const nextId=ancestor.parent_id;ancestor=groups.find(o=>o.id===nextId)}
      }
      Object.assign(row,body)
      delete row.password
      if(body.org_id)row.org_name=orgName(body.org_id)
      if(body.question_ids){
        row.questions=body.question_ids.map((q:any)=>({...q,stem:rows('questions').find(x=>x.id===q.question_id)?.stem}))
        row.question_count=row.questions.length
        row.total_score=row.questions.reduce((sum:number,q:any)=>sum+Number(q.score),0)
      }
      if(body.content_ids)row.content_items=body.content_ids.map((c:number)=>({content_id:c,title:rows('contents').find(x=>x.id===c)?.title,content_type:'article'}))
      if(body.paper_id)row.paper_title=rows('papers').find(x=>x.id===body.paper_id)?.title
      if(body.assignee_ids)row.assignments=body.assignee_ids.map((a:number)=>({assignee_type:body.assignee_type,assignee_id:a}))
      if(!record)list.unshift(row)
      data=row
    }else throw new Error('此操作需要真实后台，演示数据未变更')
  }else if(method!=='get')throw new Error('此操作需要真实后台，演示数据未变更')
  return JSON.parse(JSON.stringify(data??null))
}
request.defaults.adapter=async (config:any)=>({data:mock(config),status:200,statusText:'OK',headers:{},config})

function PreviewBar(){
  const current=useAuthStore(s=>s.user)
  const navigate=useNavigate()
  const path=useLocation().pathname
  const [voiceOpen, setVoiceOpen] = useState(false)
  function reset(){
    if(current){
      const key='school:panel:'+(import.meta.env.VITE_API_BASE_URL||'default')+':'+current.id
      try {
        localStorage.removeItem(key)
        localStorage.removeItem(key+':size')
      } catch { /* If storage is unavailable, reload will show the picker anyway. */ }
    }
    location.hash=current?.role==='super_admin'?'admin':'secretary'
    location.reload()
  }
  function switchRole(){
    location.hash=current?.role==='super_admin'?'secretary':'admin'
    location.reload()
  }
  return <aside className="demo-bar" aria-label="本地预览设置">
    <div className="demo-bar-row">
      <div className="demo-caption"><b>本地预览</b><span>示例数据 · 刷新或切换身份后重置 · 不会真实发布</span></div>
      {current?<><Button size="small" onClick={()=>navigate(path==='/ai-query' ? '/' : '/ai-query')}>{path==='/ai-query'?'查看仪表盘':'前往 AI 助手'}</Button>
        {path!=='/statistics' && <Button size="small" onClick={()=>navigate('/statistics')}>数据统计</Button>}
        <Button size="small" onClick={switchRole}>{current.role==='super_admin'?'切换书记':'切换超级管理员'}</Button>
        <Button size="small" aria-expanded={voiceOpen} onClick={()=>setVoiceOpen(!voiceOpen)}>{voiceOpen?'收起检测':'语音检测'}</Button>
        <Button size="small" onClick={reset}>重选版本</Button>
        <Button size="small" onClick={()=>{useAuthStore.getState().logout();navigate('/login')}}>体验登录</Button></>:
        <b>仅限模拟账号 · 书记 secretary ｜ 管理员 admin ｜ 密码 demo1234，请勿输入真实密码</b>}
    </div>
    {current && voiceOpen && <VoiceCheck/>}
  </aside>
}
const root = document.getElementById('root')!
root.dataset.landscape = chooseLandscape()
ReactDOM.createRoot(root).render(
  <ConfigProvider theme={antdTheme} locale={zhCN}><App>
    <MemoryRouter initialEntries={['/ai-query']}><PreviewBar/><School/></MemoryRouter>
  </App></ConfigProvider>
)
