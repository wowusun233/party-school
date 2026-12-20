import type { CSSProperties, ReactNode } from 'react'
import { AuditOutlined, CheckCircleOutlined, TeamOutlined, ThunderboltOutlined } from '@ant-design/icons'

export type StatAccent = 'blue' | 'sky' | 'green' | 'gold' | 'red'

/** 同一项指标在仪表盘和数据统计中使用相同的图标和颜色。 */
export const overviewCardStyles = {
  total_users: { icon: <TeamOutlined />, accent: 'blue' },
  active_users: { icon: <ThunderboltOutlined />, accent: 'sky' },
  completion_rate: { icon: <CheckCircleOutlined />, accent: 'green' },
  pass_rate: { icon: <AuditOutlined />, accent: 'red' },
} as const

export interface StatCardProps {
  icon: ReactNode
  /** 主标签，如「总成员数」 */
  label: string
  /** 副标签，说明统计口径 */
  hint?: string
  /** 数值，字符串形式以便直接传 '87' */
  value: ReactNode
  /** 单位后缀，如 '%' */
  suffix?: ReactNode
  accent?: StatAccent
  style?: CSSProperties
}

const ACCENT_COLOR: Record<StatAccent, string> = {
  blue: 'var(--c-primary)',
  sky: '#2F86C6',
  green: 'var(--c-success)',
  gold: 'var(--c-warning)',
  red: 'var(--c-accent)',
}

/** 仅绿色和红色卡片的数字跟随图标配色。 */
const ACCENT_NUM_COLOR: Partial<Record<StatAccent, string>> = {
  green: '#26664A',
  red: '#9E1C21',
}

export default function StatCard({
  icon,
  label,
  hint,
  value,
  suffix,
  accent = 'blue',
  style,
}: StatCardProps) {
  return (
    <div
      className="stat-card"
      style={{ ['--stat-accent' as string]: ACCENT_COLOR[accent], ...style }}
    >
      <span className="stat-card-icon" aria-hidden="true">{icon}</span>
      <div className="stat-card-label">
        {label}
        {hint && <i>{hint}</i>}
      </div>
      <div
        className="stat-card-num"
        style={ACCENT_NUM_COLOR[accent] ? { color: ACCENT_NUM_COLOR[accent] } : undefined}
      >
        {value}
        {suffix != null && <small>{suffix}</small>}
      </div>
    </div>
  )
}
