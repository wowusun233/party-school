/**
 * 页头：eyebrow + 衬线大标题 + 灰色副标题 + 右侧操作区
 *
 * 用法：
 *   <PageHeader
 *     eyebrow="Dashboard / 数据总览"
 *     title="今日学习概况"
 *     subtitle="汇总全校党员学习进度、活跃情况与考试结果。"
 *     actions={<Button>刷新</Button>}
 *   />
 */
import type { ReactNode } from 'react'

export interface PageHeaderProps {
  /** 小号大写英文分类标签，如 "Personnel / 人员管理" */
  eyebrow?: string
  /** 衬线大标题 */
  title: ReactNode
  /** 13px 灰色副标题 */
  subtitle?: ReactNode
  /** 右侧操作区（按钮、时间戳等） */
  actions?: ReactNode
}

export default function PageHeader({ eyebrow, title, subtitle, actions }: PageHeaderProps) {
  return (
    <div className="page-head">
      <div>
        {eyebrow && <div className="page-eyebrow">{eyebrow}</div>}
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-head-actions">{actions}</div>}
    </div>
  )
}
