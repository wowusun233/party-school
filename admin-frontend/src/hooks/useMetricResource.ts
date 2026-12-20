import { useCallback, useEffect, useState } from 'react'

type FetchMetrics<T> = (params?: { org_id?: number }, signal?: AbortSignal) => Promise<T>
type Snapshot<T> = { orgId?: number; data: T | null; pending: boolean; failed: boolean }

/** Each statistics panel owns its request, including cancellation on a filter change. */
export function useMetricResource<T>(fetcher: FetchMetrics<T>, orgId?: number, enabled = true, intervalMs = 30_000) {
  const [snapshot, setSnapshot] = useState<Snapshot<T> | null>(null)
  const [revision, refresh] = useState(0)
  const retry = useCallback(() => refresh(value => value + 1), [])

  useEffect(() => {
    if (!enabled) return
    let request: AbortController | undefined
    function load() {
      if (request) return
      const controller = new AbortController()
      request = controller
      setSnapshot(last => last?.orgId === orgId && last?.data != null
        ? { ...last, pending: true }
        : { orgId, data: null, pending: true, failed: false })
      void fetcher(orgId == null ? undefined : { org_id: orgId }, controller.signal)
        .then(data => {
          if (!controller.signal.aborted) setSnapshot({ orgId, data, pending: false, failed: false })
        })
        .catch(() => {
          if (!controller.signal.aborted) setSnapshot({ orgId, data: null, pending: false, failed: true })
        })
        .finally(() => { if (request === controller) request = undefined })
    }
    load()
    const timer = setInterval(load, intervalMs)
    return () => { clearInterval(timer); request?.abort() }
  }, [enabled, fetcher, orgId, revision, intervalMs])

  const state = snapshot?.orgId === orgId ? snapshot : null
  return {
    data: enabled ? state?.data ?? null : null,
    loading: enabled && (!state || (state.pending && state.data == null)),
    failed: enabled && !!state?.failed,
    retry,
  }
}
