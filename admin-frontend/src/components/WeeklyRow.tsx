import { FundProjectionScreenOutlined, RightOutlined } from '@ant-design/icons'
import type { WeekSummary } from '../services/teachingWeek'
import type { ReadingState } from './weeklyState'
import './teaching-week.css'

export function WeeklyRow({ summary, due, state, failed, onOpen }: {
  summary: WeekSummary | null; due:number; state:ReadingState; failed:boolean; onOpen:()=>void
}) {
  return <button type="button" className="todo-item week-row" onClick={onOpen} aria-haspopup="dialog">
    <span className="todo-item-icon" aria-hidden><FundProjectionScreenOutlined /></span>
    <span className="todo-item-body">
      <b>本周教学管理分析</b>
      <span>{summary?.headline ?? (failed ? '摘要加载失败，点击重新查看' : '正在汇总本周学习情况…')}</span>
      {due > 0 && <span className="week-due">{due} 项教学安排已到复查日</span>}
      {state === 'dismissed' && <span>已标记为本周无需处理</span>}
    </span>
    {summary && state === 'unread' && <i className="week-dot" role="img" aria-label="未读" />}
    <RightOutlined aria-hidden style={{fontSize:11, color:'var(--c-text-faint)'}} />
  </button>
}
