import { useEffect, useRef, useState } from 'react'
import { App } from 'antd'

type Load = (params: { org_id: number } | undefined, signal: AbortSignal) => Promise<Blob>

/** 离开页面、关闭报告或切换查看范围后，丢弃上一次导出的结果。 */
export function useReportDownload(orgId?: number, enabled = true) {
  const { message } = App.useApp()
  const [exporting, setExporting] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    setExporting(false)
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [orgId, enabled])

  async function download(name: string, load: Load) {
    if (!enabled || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setExporting(true)
    try {
      const blob = await load(orgId == null ? undefined : { org_id: orgId }, controller.signal)
      if (controller.signal.aborted) return
      if (!(blob instanceof Blob) || !blob.size) throw new Error()
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = name.replace(/[\\/:*?"<>|]/g, '_')
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    } catch {
      if (!controller.signal.aborted) message.error('导出失败，请确认查看范围后重试。')
    } finally {
      if (pending.current === controller) {
        pending.current = null
        setExporting(false)
      }
    }
  }
  return { exporting, download }
}
