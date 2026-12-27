import dayjs from 'dayjs'
import './schedule.css'

/** 考试时间是北京时间的本地值，与表单一致，不做 UTC 转换。 */
export default function SchedulePeriod({ start, end, withTime = false }: {
  start?: string | null
  end?: string | null
  withTime?: boolean
}) {
  function endpoint(label: string, value?: string | null) {
    const date = value ? dayjs(value) : null
    return <div>
      <span>{label}</span>
      {date ? <time>
        <span>{date.format('YYYY-MM-DD')}</span>
        {withTime && <> <span>{date.format('HH:mm:ss')}</span></>}
      </time> : '—'}
    </div>
  }
  return <div className="schedule-period">
    {endpoint('开始', start)}
    {endpoint('结束', end)}
  </div>
}
