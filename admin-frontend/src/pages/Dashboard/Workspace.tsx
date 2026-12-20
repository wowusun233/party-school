import { useEffect, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import {
  ArrowRightOutlined, CalendarOutlined, CheckSquareOutlined, EditOutlined,
  FileAddOutlined, FormOutlined, RobotOutlined, TeamOutlined,
} from '@ant-design/icons'
import { TodoList, type TodoResource } from '../../components/TodoBell'
import { greeting } from './greeting'

export function Welcome({ name, isAdmin }: { name: string; isAdmin: boolean }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])
  const { salutation, date } = greeting(now)

  return <header className="dashboard-welcome">
    <div>
      <div className="dashboard-date"><CalendarOutlined aria-hidden />{date}</div>
      <h1 className="page-title">{salutation}，{name}</h1>
      <div className="dashboard-caption">
        {isAdmin ? '全校学习概况' : '本支部直属学员学习概况'}
        <span>每 30 秒更新</span>
      </div>
    </div>
    <Link to="/statistics" className="dashboard-report">查看数据统计 <ArrowRightOutlined aria-hidden /></Link>
  </header>
}

export function Workspace({ isAdmin }: { isAdmin: boolean }) {
  const todos = useOutletContext<TodoResource>()
  return <div className="dashboard-tools">
    <section className="card-flat dashboard-shortcuts">
      <h2>快捷操作</h2>
      <nav aria-label="快捷操作">
        <Link to="/tasks" state={{ openCreate: true }}><FileAddOutlined aria-hidden />新建任务</Link>
        {isAdmin && <Link to="/question-bank" state={{ openCreate: true }}><EditOutlined aria-hidden />添加题目</Link>}
        <Link to="/tests" state={{ openCreate: true }}><FormOutlined aria-hidden />创建考试</Link>
        <Link to="/statistics" state={{ tab: 'students' }}><TeamOutlined aria-hidden />学员明细</Link>
        <Link to="/ai-query"><RobotOutlined aria-hidden />AI 助手</Link>
      </nav>
    </section>
    <section className="card-flat dashboard-todos">
      <h2><CheckSquareOutlined aria-hidden />待办事项
        {!!todos.data?.total && <span className="todo-total">{todos.data.total}</span>}
      </h2>
      <TodoList todos={todos} />
    </section>
  </div>
}
