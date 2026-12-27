import { useEffect, useState, type ReactNode } from 'react'
import { Button, Drawer, Pagination, Skeleton } from 'antd'
import type { WeekReport, WeekTopic } from '../services/teachingWeek'
import { taskAPI } from '../services/task'
import StudentHistory from '../pages/Statistics/StudentHistory'
import '../pages/Statistics/student-learning.css'
import { beijingTime, duration } from '../pages/Statistics/chartData'
import { MetricFailure } from './MetricFeedback'

export const rate = (count:number | null, total:number) =>
  count == null || !total ? '—' : Number((100 * count / total).toFixed(1)) + '%'

function Page<T>({rows, render}: {rows:T[]; render:(row:T)=>ReactNode}) {
  const [page, setPage] = useState(1)
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / 6)))
  return <>
    <div className="week-records">{rows.slice((current-1)*6, current*6).map(render)}</div>
    {rows.length > 6 && <Pagination simple size="small" total={rows.length} pageSize={6} current={current}
      onChange={setPage} showSizeChanger={false} />}
  </>
}

type Task = WeekReport['tasks']['items'][number]
type Student = WeekReport['inactivity']['items'][number]
type Progress = {user_id:number;real_name:string;completed_count:number;total_count:number}

function TaskProgress({task}: {task:Task}) {
  const [records, setRecords] = useState<Progress[]>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    setFailed(false)
    taskAPI.getProgress(task.id, task.org_id ?? undefined)
      .then(rows => { if (live) setRecords(rows) })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [task, attempt])
  if (failed) return <MetricFailure title="任务记录加载失败" retry={() => setAttempt(attempt + 1)} />
  if (!records) return <Skeleton active paragraph={{rows:2}} />
  return <div className="week-report">
    <p>任务管理中的原始进度，只列出已有学习记录的人员。材料篇数按当前任务清单统计。</p>
    {records.length ? <Page rows={records} render={row => <div key={row.user_id}>
      <span>{row.real_name}</span><b>已学完 {row.completed_count} / {row.total_count} 篇</b>
    </div>} /> : <p>该任务暂无学习记录。</p>}
  </div>
}

function Topic({topic}: {topic:WeekTopic}) {
  return <details className="week-topic">
    <summary>{topic.name} · {topic.participants} 人首答，答对 {topic.correct}/{topic.attempts} 题次
      （{rate(topic.correct,topic.attempts)}）</summary>
    {topic.materials.length > 0 && <p>关联教材　{topic.materials.map(m => '《' + m.title + '》').join('、')}</p>}
    <Page rows={topic.questions} render={q => <article key={q.id}>
      <small>题目版本 #{q.version}　首答正确 {q.correct}/{q.attempts} 题次</small>
      <h5>{q.stem}</h5>
      {q.wrong_option && <p>高频误选　{q.wrong_option}（{q.wrong_count} 人次）</p>}
      {q.analysis && <p>原题解析　{q.analysis}</p>}
    </article>} />
  </details>
}

export function PracticeEvidence({members, practice}: Pick<WeekReport,'members'|'practice'>) {
  const topics = practice.limited ? [] : practice.topics.filter(t => !t.limited)
  return <>
    <p>{members} 人中有 {practice.participants} 人参与普通练习。</p>
    {topics.length > 0 && <Page rows={topics} render={topic => <Topic key={topic.id} topic={topic} />} />}
  </>
}

export default function WeeklyEvidence({data}: {data: WeekReport}) {
  const { tasks, inactivity, learning } = data
  const self = learning.self_study
  const [task, setTask] = useState<Task>()
  const [student, setStudent] = useState<Student>()
  return <section className="week-evidence" aria-label="分析依据">
    <h3>自主学习</h3>
    <p>{beijingTime(data.start)} 至 {beijingTime(data.end)}</p>
    <p>{self.participants
      ? `${self.participants} 名学员自主学习，累计 ${duration(self.duration_seconds)}，学完 ${self.completed} 份资料。`
      : '本周暂无自主学习记录。'}</p>
    <h3>必修任务完成情况</h3>
    {tasks.previous_total > 0 && <p>上周同期从 {beijingTime(data.previous_start)} 至 {beijingTime(data.previous_end)}。</p>}
    {tasks.items.length ? <Page rows={tasks.items} render={item => <div key={item.id}>
      <span><b>{item.title}</b><small>{item.org_name} · {item.due_date ? item.due_date + ' 截止' : '无截止日期'}</small></span>
      <button className="week-link" onClick={() => setTask(item)}>已完成 {item.done}/{item.total} 人 · 查记录</button>
    </div>} /> : <p>本周暂无应完成的必修任务。</p>}
    <h3>近 7 天的学习记录</h3>
    <p>自 {beijingTime(inactivity.since)} 起，{inactivity.eligible
      ? `共统计 ${inactivity.eligible} 人，其中 ${inactivity.count} 人无学习记录。`
      : '暂无符合统计条件的学员。'}</p>
    {inactivity.count > 0 && <Page rows={inactivity.items} render={item => <div key={item.id}>
      <span>{item.name} · {item.org_name}</span>
      <Button type="link" onClick={() => setStudent(item)}>查看学习记录</Button>
    </div>} />}
    <h3>知识点与首答记录</h3>
    <PracticeEvidence members={data.members} practice={data.practice} />
    <Drawer open={!!task || !!student} width="min(880px, 100vw)" rootClassName="student-drawer"
      title={task?.title || (student && student.name + '的学习与考试记录')}
      onClose={() => { setTask(undefined); setStudent(undefined) }}>
      {task && <TaskProgress task={task} key={task.id} />}
      {student && <StudentHistory userId={student.id} orgId={data.org_id ?? undefined} key={student.id} />}
    </Drawer>
  </section>
}
