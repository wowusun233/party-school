import { useState } from 'react'
import { useAuthStore } from '../stores/authStore'
import { useMetricResource } from '../hooks/useMetricResource'
import { getWeekSummary } from '../services/teachingWeek'
import { readStatus } from './weeklyState'
import { WeeklyRow } from './WeeklyRow'
import { fetchFollowupSummary } from './WeeklyFollowups'
import WeeklyDrawer from './WeeklyDrawer'
import { Link } from 'react-router-dom'
import { Badge, Popover, Skeleton } from 'antd'
import {
  BellOutlined, FileProtectOutlined, ClockCircleOutlined, UserOutlined,
  CheckCircleFilled, RightOutlined,
} from '@ant-design/icons'
import type { AdminTodos } from '../services/admin'
import { MetricFailure } from './MetricFeedback'

export type TodoResource = ReturnType<typeof useMetricResource<AdminTodos>>

const TODO_META: Record<string, { icon: React.ReactNode; alert?: boolean }> = {
  user_inactive: { icon: <UserOutlined />, alert: true },
  draft_test: { icon: <FileProtectOutlined /> },
  paper_empty: { icon: <FileProtectOutlined />, alert: true },
  task_due: { icon: <ClockCircleOutlined /> },
}

export function TodoList({ todos, onSelect, linkState }: { todos: TodoResource; onSelect?: () => void; linkState?: Record<string, unknown> }) {
  if (todos.loading) return <Skeleton active title={false} paragraph={{ rows: 2 }} />
  if (todos.failed) return <MetricFailure title="待办加载失败" retry={todos.retry} />
  if (!todos.data?.items.length) {
    return <div className="todo-empty">
      <span className="todo-empty-icon"><CheckCircleFilled /></span>
      当前没有待办事项
    </div>
  }
  return <div className="todo-list">
    {todos.data.items.map(item => {
      const meta = TODO_META[item.type]
      return <Link className="todo-item" key={item.type} to={item.route} state={linkState} onClick={onSelect}>
        <span aria-hidden className={meta?.alert ? 'todo-item-icon is-alert' : 'todo-item-icon'}>
          {meta?.icon ?? <FileProtectOutlined />}
        </span>
        <span className="todo-item-body">
          <b>{item.title}</b>
          <span title={item.hint}>{item.hint}</span>
        </span>
        <span className={meta?.alert ? 'todo-item-count is-alert' : 'todo-item-count'}>{item.count}</span>
        <RightOutlined aria-hidden style={{ fontSize: 11, color: 'var(--c-text-faint)' }} />
      </Link>
    })}
  </div>
}

const followups = (params?:{org_id?:number}, signal?:AbortSignal) =>
  fetchFollowupSummary(params?.org_id, signal)

export default function TodoBell({ todos }: { todos: TodoResource }) {
  const user = useAuthStore(s => s.user)
  const owner = [user?.id, user?.role, user?.org_id].join(':')
  return <Bell key={owner} owner={owner} todos={todos} />
}

function Bell({ todos, owner }: { todos: TodoResource; owner:string }) {
  const [open, setOpen] = useState(false)
  const [reading, setReading] = useState(false)
  const total = todos.data?.total ?? 0
  // The weekly requests only run while the administrator has opened the bell.
  const summary = useMetricResource(getWeekSummary, undefined, open, 300_000)
  const reviews = useMetricResource(followups, undefined, open, 120_000)
  return <>
    <Popover
      content={<div className="todo-panel">
        <div className="todo-panel-head">
          <b>待办事项</b>
          {todos.data && <span>共 {total} 项</span>}
        </div>
        <WeeklyRow summary={summary.data} failed={summary.failed}
          due={reviews.data?.due_count ?? 0}
          state={summary.data ? readStatus(owner, summary.data) : 'unread'}
          onOpen={() => { setOpen(false); setReading(true) }} />
        <TodoList todos={todos} onSelect={() => setOpen(false)} />
      </div>}
      trigger="click"
      placement="bottomRight"
      align={{ overflow: { shiftX: true, shiftY: true, adjustY: true } }}
      arrow={false}
      open={open}
      onOpenChange={setOpen}
      styles={{ body: { padding: 16 } }}
    >
      <button type="button" className="icon-btn" aria-label={todos.failed ? '待办加载失败' : `${total} 项待办`} aria-expanded={open}>
        <Badge count={total} size="small" offset={[2, -2]}>
          <BellOutlined style={{ fontSize: 16, color: 'inherit' }} />
        </Badge>
      </button>
    </Popover>
    {reading && <WeeklyDrawer owner={owner} onClose={() => setReading(false)} />}
  </>
}
