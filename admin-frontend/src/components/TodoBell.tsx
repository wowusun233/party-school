/**
 * 顶栏待办铃铛。
 *
 * 数据来自后端聚合接口 /admin/todos —— 不在前端编造数字。
 * 返回空列表时若强行弹面板，用户点开只会看到"暂无"，故此时面板整体禁用，
 * 避免做出一个可点但无内容的摆设。
 */
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Popover, Spin } from 'antd'
import {
  BellOutlined,
  FileProtectOutlined,
  ClockCircleOutlined,
  UserOutlined,
  CheckCircleFilled,
  RightOutlined,
} from '@ant-design/icons'
import { adminAPI, type AdminTodoItem } from '../services/admin'

const POLL_MS = 120_000 // 2 分钟刷新一次

/** 按待办类型选图标；isAlert 的项用党建红，表示需要尽快处理 */
const TODO_META: Record<string, { icon: React.ReactNode; alert?: boolean }> = {
  user_inactive: { icon: <UserOutlined style={{ fontSize: 15 }} />, alert: true },
  draft_test: { icon: <FileProtectOutlined style={{ fontSize: 15 }} /> },
  paper_empty: { icon: <FileProtectOutlined style={{ fontSize: 15 }} />, alert: true },
  task_due: { icon: <ClockCircleOutlined style={{ fontSize: 15 }} /> },
}

export default function TodoBell() {
  const navigate = useNavigate()
  const [items, setItems] = useState<AdminTodoItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    try {
      const res = await adminAPI.getTodos()
      if (res) {
        setItems(res.items ?? [])
        setTotal(res.total ?? 0)
      }
    } catch {
      // 待办不是关键路径，失败时保持静默、不打扰用户
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    const timer = setInterval(load, POLL_MS)
    return () => clearInterval(timer)
  }, [load])

  const hasTodo = total > 0

  const panel = (
    <div className="todo-panel">
      <div className="todo-panel-head">
        <b>待办事项</b>
        <span>{hasTodo ? `共 ${total} 项` : '暂无待办'}</span>
      </div>

      {loading ? (
        <div style={{ padding: '28px 0', textAlign: 'center' }}>
          <Spin />
        </div>
      ) : hasTodo ? (
        <div className="todo-list">
          {items.map((item) => {
            const meta = TODO_META[item.type] ?? {}
            return (
              <button
                key={item.type}
                type="button"
                className="todo-item"
                onClick={() => navigate(item.route)}
              >
                <span className={`todo-item-icon${meta.alert ? ' is-alert' : ''}`}>
                  {meta.icon ?? <FileProtectOutlined style={{ fontSize: 15 }} />}
                </span>
                <span className="todo-item-body">
                  <b>{item.title}</b>
                  <span title={item.hint}>{item.hint}</span>
                </span>
                <span className={`todo-item-count${meta.alert ? ' is-alert' : ''}`}>
                  {item.count}
                </span>
                <RightOutlined style={{ fontSize: 10, color: 'var(--c-text-faint)' }} />
              </button>
            )
          })}
        </div>
      ) : (
        <div className="todo-empty">
          <div className="todo-empty-icon">
            <CheckCircleFilled />
          </div>
          当前没有需要处理的事项
        </div>
      )}
    </div>
  )

  const bell = (
    <button type="button" className="icon-btn" title={hasTodo ? `${total} 项待办` : '暂无待办'}>
      <Badge count={total} size="small" offset={[2, -2]}>
        <BellOutlined style={{ fontSize: 16, color: 'inherit' }} />
      </Badge>
    </button>
  )

  // 无待办时不挂 Popover：宁可不给交互，也不给一个点开只有"暂无"的假交互
  if (!hasTodo) {
    return (
      <span style={{ display: 'flex', cursor: 'default', opacity: 0.5 }} title="暂无待办">
        <BellOutlined style={{ fontSize: 16, color: 'var(--c-text-faint)' }} />
      </span>
    )
  }

  return (
    <Popover
      content={panel}
      trigger="click"
      placement="bottomRight"
      arrow={false}
      styles={{ body: { padding: 16 } }}
    >
      {bell}
    </Popover>
  )
}
