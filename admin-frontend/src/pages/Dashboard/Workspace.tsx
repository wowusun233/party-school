import { useEffect, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import {
  ArrowRightOutlined, CalendarOutlined, CheckSquareOutlined, EditOutlined,
  FileAddOutlined, FormOutlined, RobotOutlined, TeamOutlined,
} from '@ant-design/icons'
import { TodoList, type TodoResource } from '../../components/TodoBell'
import { greeting } from './greeting'
import { adminAPI } from '../../services/admin'
import { useMetricResource } from '../../hooks/useMetricResource'
import { BranchScopeSelect, type BranchScope } from '../Statistics/BranchScope'

export type StatsLinkState = { scopeOrgId?: number; scopeUser?: number; scopeRoot?: number }

export function Welcome({ name, isAdmin, scope, link }: {
  name: string; isAdmin: boolean; scope: BranchScope; link?: StatsLinkState
}) {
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
        {isAdmin ? '全校学习概况' : scope.label || '学习概况'}
        {scope.ready && <span>每 30 秒更新</span>}
      </div>
    </div>
    <div className="dashboard-scope">
      <BranchScopeSelect scope={scope} />
      {scope.ready && <Link to="/statistics" state={link} className="dashboard-report">查看数据统计 <ArrowRightOutlined aria-hidden /></Link>}
    </div>
  </header>
}

export function Workspace({ isAdmin, link }: { isAdmin: boolean; link?: StatsLinkState }) {
  const allTodos = useOutletContext<TodoResource>()
  const selected = useMetricResource(adminAPI.getTodos, link?.scopeOrgId, link?.scopeOrgId != null, 120_000)
  const todos = link?.scopeOrgId != null ? selected : allTodos
  return <div className="dashboard-tools">
    <section className="card-flat dashboard-shortcuts">
      <h2>快捷操作</h2>
      <nav aria-label="快捷操作">
        <Link to="/tasks" state={{ openCreate: true }}><FileAddOutlined aria-hidden />新建任务</Link>
        {isAdmin && <Link to="/question-bank" state={{ openCreate: true }}><EditOutlined aria-hidden />添加题目</Link>}
        <Link to="/tests" state={{ openCreate: true }}><FormOutlined aria-hidden />创建考试</Link>
        <Link to="/statistics" state={{ ...link, tab: 'students' }}><TeamOutlined aria-hidden />学员明细</Link>
        <Link to="/ai-query"><RobotOutlined aria-hidden />AI 助手</Link>
      </nav>
    </section>
    <section className="card-flat dashboard-todos">
      <h2><CheckSquareOutlined aria-hidden />待办事项
        {!!todos.data?.total && <span className="todo-total">{todos.data.total}</span>}
      </h2>
      <TodoList todos={todos} linkState={link} />
    </section>
  </div>
}
