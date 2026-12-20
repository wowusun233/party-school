import { Alert, Button, Empty, Skeleton } from 'antd'
import type { ReactNode } from 'react'

export function MetricFailure({ title, retry }: { title: string; retry: () => void }) {
  return <Alert type="error" showIcon message={title}
    action={<Button size="small" onClick={retry}>重试</Button>} style={{ marginBottom: 12 }} />
}

export function MetricPanel({ loading, failed, hasRows, empty, height = 300, children }: {
  loading: boolean; failed: boolean; hasRows: boolean; empty: ReactNode; height?: number; children: ReactNode
}) {
  if (loading) return <div style={{ minHeight: height }}><Skeleton active title={false} paragraph={{ rows: height < 180 ? 3 : 6 }} /></div>
  if (failed || !hasRows) return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: height }}>
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={failed ? '数据暂不可用' : empty} />
    </div>
  )
  return <>{children}</>
}
