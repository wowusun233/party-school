/**
 * 胶囊状态标签：色底 + 同色圆点
 *
 * 与 antd <Tag> 的区别：本项目用胶囊 + 圆点表达状态语义，
 * 色板固定为四档，避免各页面自选颜色导致同一状态在不同页显示不同色。
 *
 * 圆点由 .pill::before 绘制；noDot 时加 .pill-plain 关掉它（用于角色、分类等非状态标签）。
 */
import type { CSSProperties, ReactNode } from 'react'

export type PillTone = 'blue' | 'green' | 'gold' | 'red' | 'gray'

export interface StatusPillProps {
  tone?: PillTone
  children: ReactNode
  /** 不显示前置圆点（用于角色、分类等非状态标签） */
  noDot?: boolean
  style?: CSSProperties
}

export default function StatusPill({
  tone = 'gray',
  children,
  noDot = false,
  style,
}: StatusPillProps) {
  return (
    <span className={`pill pill-${tone}${noDot ? ' pill-plain' : ''}`} style={style}>
      {children}
    </span>
  )
}
