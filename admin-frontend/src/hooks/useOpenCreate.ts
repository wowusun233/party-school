import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

/** 快捷操作复用各页的表单初始化逻辑，消费一次后清空导航状态。 */
export function useOpenCreate(open: () => void) {
  const location = useLocation()
  const navigate = useNavigate()
  const handled = useRef<string | null>(null)
  useEffect(() => {
    if (!location.state?.openCreate || handled.current === location.key) return
    handled.current = location.key
    open()
    navigate(location.pathname + location.search + location.hash, { replace: true, state: null })
  }, [location, navigate, open])
}
