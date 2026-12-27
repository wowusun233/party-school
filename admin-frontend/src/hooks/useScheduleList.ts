import { useEffect, useReducer, useState, type Dispatch, type SetStateAction } from 'react'

type Page<T> = { items: T[]; total: number }
type Pagination = { page: number; page_size: number }
type ListOptions = {
  enabled?: boolean
  pagination: Pagination
  setPagination: Dispatch<SetStateAction<Pagination>>
}

// 切换页码、筛选条件或组织时取消旧请求。写操作完成后刷新当前条件，
// 避免晚到的响应将用户带回上一次筛选的结果。
export function useScheduleList<T>(
  load: (signal: AbortSignal) => Promise<Page<T> | T[]>,
  failure: string,
  { enabled = true, pagination, setPagination }: ListOptions,
) {
  const [revision, reload] = useReducer((n: number) => n + 1, 0)
  const [{ data, total }, setPage] = useState<{ data: T[]; total: number }>({ data: [], total: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    setLoading(true)
    setError('')
    load(signal).then(result => {
      if (signal.aborted) return
      const items = Array.isArray(result) ? result : result.items
      const total = Array.isArray(result) ? items.length : result.total ?? items.length
      // 后端会把越界页码调回末页，即使有返回记录也要同步分页器。
      const last = Math.max(1, Math.ceil(total / pagination.page_size))
      if (pagination.page > last) {
        setPagination({ ...pagination, page: last })
        return
      }
      setPage({ data: items, total })
    }).catch(error => {
      if (signal.aborted) return
      setPage({ data: [], total: 0 })
      const detail = error?.response?.data?.message ?? error?.response?.data?.detail
      setError(typeof detail === 'string' && detail ? detail : failure)
    }).finally(() => {
      if (!signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [load, failure, revision, enabled, pagination, setPagination])

  return { data, total, loading, error, reload }
}

// 选项只在当前账号和组织下复用。空数组代表成功，失败则下次打开时重试。
export function useScheduleOptions<T>(load: (signal: AbortSignal) => Promise<T[]>, enabled: boolean) {
  const [options, setOptions] = useState<T[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!enabled || options) return
    const controller = new AbortController()
    setFailed(false)
    load(controller.signal).then(items => {
      if (!controller.signal.aborted) setOptions(items)
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  }, [enabled, options, load])

  return { items: options ?? [], loading: enabled && !options && !failed, failed }
}
