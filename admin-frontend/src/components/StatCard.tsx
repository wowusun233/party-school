/**
 * 指标卡：左侧 2px 彩条 + 左标签右大号衬线数字
 *
 * 视觉基准 docs/ui-redesign/prototype.html
 * 数字用思源宋体 tabular-nums，字号随 stat-grid 列数自适应。
 */
import type { CSSProperties, ReactNode } from 'react'

export type StatAccent = 'blue' | 'sky' | 'green' | 'gold' | 'red'

export interface StatCardProps {
  icon?: ReactNode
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

/** 数字着色只用于「正向/负向」两张卡，其余保持墨色，避免颜色泛滥 */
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
      style={{ ['--stat-bar' as string]: ACCENT_COLOR[accent], ...style }}
    >
      {icon && <span className="stat-card-icon" aria-hidden="true">{icon}</span>}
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
