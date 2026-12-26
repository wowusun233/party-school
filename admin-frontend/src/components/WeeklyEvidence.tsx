import { useEffect, useState, type ReactNode } from 'react'
import { Button, Drawer, Pagination, Skeleton } from 'antd'
import type { WeekReport, WeekTopic } from '../services/teachingWeek'
import { taskAPI } from '../services/task'
import StudentHistory from '../pages/Statistics/StudentHistory'
import '../pages/Statistics/student-learning.css'
import { beijingTime } from '../pages/Statistics/chartData'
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
    <p>{members} 人中有 {practice.participants} 人参与普通练习。只统计当前可用的普通练习题，每人每题版取本周首次有效作答，剔除考试保留题。</p>
    {topics.length > 0 && <Page rows={topics} render={topic => <Topic key={topic.id} topic={topic} />} />}
    <p className="week-note">同一题可关联多个知识点，总数去重。每个知识点至少有 5 人参与且覆盖本范围 30% 的学员才展示正确率。原题和相同误选均需达到 3 人才展示。</p>
  </>
}

export default function WeeklyEvidence({data}: {data: WeekReport}) {
  const { tasks, inactivity } = data
  const [task, setTask] = useState<Task>()
  const [student, setStudent] = useState<Student>()
  return <section className="week-evidence" aria-label="分析依据">
    <h3>必修任务完成情况</h3>
    <p>本周从 {beijingTime(data.start)} 至 {beijingTime(data.end)}。上周同期从 {beijingTime(data.previous_start)} 至 {beijingTime(data.previous_end)}。</p>
    <p>每人每项任务计 1 人次，学完任务中全部已发布材料才计为完成。两期按当前名单和任务设置回算，无法还原过去的调动或延期。</p>
    {tasks.items.length ? <Page rows={tasks.items} render={item => <div key={item.id}>
      <span><b>{item.title}</b><small>{item.org_name} · {item.due_date ? item.due_date + ' 截止' : '无截止日期'}</small></span>
      <button className="week-link" onClick={() => setTask(item)}>已完成 {item.done}/{item.total} 人 · 查记录</button>
    </div>} /> : <p>本周暂无应完成的必修任务。</p>}
    <h3>近 7 天的学习记录</h3>
    <p>从 {beijingTime(inactivity.since)} 起，检查仍有未完成任务且可完整观察 7 天的 {inactivity.eligible} 名学员。学习时长、学完材料、复习、有效交卷和智能练习均计入，单独登录不计入。</p>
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
