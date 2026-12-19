import { useEffect, useState } from 'react'
import { Alert, Button, Checkbox, Input } from 'antd'
import dayjs from 'dayjs'
import request from '../../services/request'
import './evidence.css'

type Row = {id:number;name:string;count:number;readers:number;unread:number;attempts:number}
export type EvidenceFacts = {
  start:string;end:string;members:number;active:number;articles:Row[];questions:Row[]
  windows?:{start:string;end:string}[]
}
type Props = {
  facts: EvidenceFacts
  org: string
  kind: 'task'|'paper'|'exam'
  ids: number[]
  least: boolean
  change?: (ids:number[])=>void
  paper?: number
  range: [dayjs.Dayjs,dayjs.Dayjs]
  minutes?: number
  scores?: Record<number, number>
  maxAttempts?: number
}
type Detail = {id:number;duration_minutes:number;question_count:number;total_score:number;pass_score:number;questions:{question_id:number;stem:string;score:number}[]}
const pct=(a:number,b:number)=> b ? Number((100*a/b).toFixed(1))+'%' : '暂无样本'

export default function Evidence({facts:f,org,kind,ids,least,change,paper,range,minutes,scores,maxAttempts=1}:Props) {
  const [chartExpanded, setChartExpanded] = useState(false)
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(3)
  const [detail,setDetail]=useState<Detail>()
  const [failed,setFailed]=useState(false)
  const exam=kind==='exam', task=kind==='task'
  useEffect(()=>{
    setDetail(undefined);setFailed(false)
    if(!exam||!paper)return
    let live=true
    request.get<unknown,Detail>('/papers/'+paper).then(item=>{if(live)setDetail(item)}).catch(()=>{if(live)setFailed(true)})
    return ()=>{live=false}
  },[exam,paper])
  const duration=minutes??(detail?.id===paper?detail?.duration_minutes:undefined)
  const sorted=task ? (least?f.articles:[...f.articles].sort((a,b)=>b.count-a.count)) : f.questions
  const chosen=new Set(ids)
  const picked = sorted.filter(c => chosen.has(c.id))
  const term = change ? search.trim().toLowerCase() : ''
  const others = sorted.filter(c => !chosen.has(c.id) && c.name.toLowerCase().includes(term))
  // 已选项目始终可见，便于搜索其他候选时复核与取消。只渲染当前批次的对照项。
  const rows = picked.concat(others.slice(0, change ? limit : 3))
  const span=range[1].diff(range[0],'minute')
  const overlap=f.windows?.filter(w=>range[0].isBefore(dayjs(w.end))&&range[1].isAfter(dayjs(w.start)))
  const sample=task?f.articles.filter(c=>c.readers>0).length:f.questions.filter(c=>c.attempts>0).length
  const explanation=task
    ? least?'按读过的人数从少到多排序，包含零阅读。只推荐仍有人未读的已发布文章。':'优先选读过但未读完人数多的文章。未开始阅读的人单独列出。'
    :'按首答错误人数从多到少选题。错误率用答错人数除以实际作答人数，未作答学员不计入。'
  const byQuestion = new Map(f.questions.map(q => [q.id, q]))
  const chartRows = exam
    ? (detail?.id === paper ? detail?.questions.map(q => byQuestion.get(q.question_id)).filter((c): c is Row => !!c) ?? [] : [])
    : rows
  const chart = chartExpanded ? chartRows : chartRows.slice(0, 6)
  return <section className="basis" aria-label="审核依据">
    <header><strong>{org}</strong><span>{f.start} 至 {f.end} · 按学员去重</span></header>
    <div className="basis-kpis">
      <div>直属在用学员<b>{f.members} 人</b></div>
      <div>期间活跃<b>{f.active} 人</b></div>
      <div>{exam?'考试窗口':task?'零阅读文章':'有错答的候选题'}<b>{exam?span+' 分钟':task?f.articles.filter(c=>!c.readers).length+' 篇':f.questions.filter(c=>c.count>0).length+' 道'}</b></div>
      <div>{exam?'答题时长':'本次已选'}<b>{exam?(duration?duration+' 分钟':'待选试卷'):ids.length+(task?' 篇':' 道')}</b></div>
    </div>
    {chart.length>0&&<figure className="basis-chart">
      <figcaption>{task?'文章阅读分布':exam?'这份试卷的历史首答表现':'候选题首答表现'} · {chart.length} / {chartRows.length} 项
        {chartRows.length>6&&<Button type="link" size="small" aria-expanded={chartExpanded}
          onClick={()=>setChartExpanded(!chartExpanded)}>{chartExpanded?'收起图表':'展开完整图表'}</Button>}
      </figcaption>
      <div className="basis-legend"><span>{task?'读完':'答对'}</span><span>{task?'读过未完成':'答错'}</span>{task&&<span>未读</span>}</div>
      {chart.map(c=>{
        const total=task?f.members:c.attempts
        const parts=task?[c.readers-c.count,c.count,c.unread]:[c.attempts-c.count,c.count]
        const labels=task?['读完','读过未完成','未读']:['答对','答错']
        const note=parts.map((n,i)=>labels[i]+n+'人').join('，')
        return <div key={c.id} className="basis-bar" title={total?note:'暂无样本'}>
          <span>{!exam&&(chosen.has(c.id)?'已选 · ':'对照 · ')}{c.name}</span>
          <div role="img" aria-label={c.name+'，'+(total?note:'暂无样本')}>
            {total>0&&parts.map((n,i)=><i key={i} style={{width:pct(n,total)}}>{n/total>=.14?n:''}</i>)}
          </div>
          <b>{total?(task?'未读 '+c.unread+' 人':'错 '+c.count+'/'+total+' · '+pct(c.count,total)):'暂无样本'}</b>
        </div>
      })}
      <small>条形内数字为人数{exam?'，仅展示能匹配本期统计的试题，完整题目见下表。':'。'}</small>
    </figure>}
    {!exam?<><p>{explanation} {task?'任务发给所选组织，未读人数仅用于选文。':'组织仅用于选题，发布试卷后还需单独安排考试。'}</p>
      {!sorted.length ? <Alert type="info" message={task ? '暂无已发布的文章。' : '暂无可用试题。'} />
        : !sample && <Alert type="warning" message={task?'本期没有可比较的阅读记录，不能区分阅读偏好。':'候选题暂无本期作答记录。'}/>}
      {picked.length < chosen.size && <Alert type="warning" message={'有 ' + (chosen.size - picked.length) + ' 项不在本期候选范围内，请核对草稿明细。'} />}
      {change && sorted.length > 3 && <div className="basis-filter">
        <Input allowClear aria-label="搜索未选项目" placeholder={task ? '搜索未选文章标题' : '搜索未选题目'}
          value={search} onChange={event => { setSearch(event.target.value); setLimit(3) }}/>
        <span role="status">{term ? '匹配 ' : '未选 '}{others.length} 项</span>
      </div>}
      {rows.length>0&&<div className="basis-table"><table>
        <caption>{change?'勾选可调整方案':'待发布清单与候选对照'} · {task?'阅读覆盖情况':'练习首答情况'}</caption>
        <thead><tr><th>选择</th><th>{task?'文章':'题目'}</th><th>{task?'阅读覆盖率':'首答错误率'}</th><th>{task?'未读':'答错 / 作答'}</th><th>{task?'读过未完成':'分值'}</th></tr></thead>
        <tbody>{rows.map(c=>{
          const checked=chosen.has(c.id)
          const a=task?c.readers:c.count,b=task?f.members:c.attempts
          return <tr key={c.id} data-picked={checked}>
            <td>{change?<Checkbox aria-label={c.name} checked={checked} onChange={()=>change(checked?ids.filter(id=>id!==c.id):[...ids,c.id])}/>:checked?'已选':'对照'}</td>
            <td>{c.name}{task&&c.readers===0&&!!f.members&&<em>零阅读</em>}{!task&&c.attempts>0&&c.attempts<5&&<em>样本少于 5 人</em>}</td>
            <td><b>{pct(a,b)}</b>{task&&<small>{a} / {b} 人</small>}
              {!!b&&<div className="basis-meter"><div style={{width:pct(a,b),background:task?'#2877ad':'#ba671e'}}/></div>}</td>
            <td>{task?c.unread+' 人':c.count+' / '+c.attempts+' 人'}</td><td>{task?c.count+' 人':checked?(scores?.[c.id]??5)+' 分':'—'}</td>
          </tr>
        })}</tbody>
      </table></div>}
      {change && limit < others.length && <Button type="link" onClick={() => setLimit(n => n + 20)}>
        再显示 {Math.min(20, others.length - limit)} 项
      </Button>}
      {change && limit > 3 && <Button type="link" onClick={() => setLimit(3)}>收起对照</Button>}
    </>:<>
      <p>面向所选组织，{maxAttempts>0?'每人限考 '+maxAttempts+' 次':'不限考试次数'}。上方人数为学习统计口径，最终名单由考试分配范围决定。</p>
      {duration&&span>0&&<figure className="basis-chart">
        <figcaption>考试时间安排 · {range[0].format('MM-DD HH:mm')} 至 {range[1].format('MM-DD HH:mm')}</figcaption>
        <div className="basis-timing" aria-label="考试窗口与答题时间对照">
          <div style={{width:Math.min(100,duration/span*100)+'%'}}/>
        </div>
        <small>深蓝为答题所需时间，浅蓝为可用余量。若从开始时刻作答，将在 {range[0].add(duration,'minute').format('MM-DD HH:mm')} 用完答题时长。</small>
      </figure>}
      {duration&&<p>考试窗口 {span} 分钟，扣除答题时间后{span>=duration?'余 '+(span-duration)+' 分钟':'还差 '+(duration-span)+' 分钟'}。</p>}
      {overlap?.length?<Alert type="warning" message="本组织已有考试与本次安排重叠，请核对时间"
        description={overlap.map(w=>dayjs(w.start).format('MM-DD HH:mm')+' 至 '+dayjs(w.end).format('MM-DD HH:mm')).join('、')}/>:
        <p>{overlap?'未发现直接分配到该组织的已发布考试时间重叠。个人和其他组织安排需另行核对。':'暂时无法核对考试冲突，请手动检查。'}</p>}
      {paper&&(!detail||detail.id!==paper?<p>{failed?'读取试卷详情失败，请重新选择试卷。':'正在读取试卷…'}</p>:<>
        <strong>卷面核对 · {detail.question_count??detail.questions.length} 题 · 满分 {detail.total_score} 分 · 及格 {detail.pass_score} 分</strong>
        <div className="basis-table"><table><thead><tr><th>题目</th><th>分值</th><th>本期首答错 / 作答</th></tr></thead>
          <tbody>{detail.questions.map((q,i)=>{
            const stat=byQuestion.get(q.question_id)
            return <tr key={i}><td>{i+1}. {q.stem}</td><td>{q.score} 分</td><td>{stat?.attempts?stat.count+' / '+stat.attempts+' 人 · '+pct(stat.count,stat.attempts):'无可用样本'}</td></tr>
          })}</tbody></table></div>
      </>)}
    </>}
  </section>
}
