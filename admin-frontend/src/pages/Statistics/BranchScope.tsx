import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Alert, Button, Select, Spin } from 'antd'
import { useAuthStore } from '../../stores/authStore'
import { statisticsAPI } from '../../services/statistics'
import { useMetricResource } from '../../hooks/useMetricResource'
import { branchOptions } from './branchOptions'

/** 每个页面独立选择，只用于读取。需等 ready 后再请求，未指定组织表示整个授权范围。 */
export function useBranchScope() {
  const { state, pathname, search, hash } = useLocation()
  const navigate = useNavigate()
  const user = useAuthStore(s => s.user)
  const isSecretary = user?.role === 'branch_secretary'
  const rootId = isSecretary ? user.org_id : undefined
  const owner = [user?.id, user?.role, rootId].join(':')
  const initialOrgId: number | undefined = isSecretary && state?.scopeUser === user?.id && state?.scopeRoot === rootId
    ? state.scopeOrgId : undefined
  const [choice, setChoice] = useState({ owner, id: initialOrgId })
  useEffect(() => {
    // 仪表盘的待办和统计链接仅带入一次当前选择，其他入口默认汇总。
    if (state?.scopeOrgId == null) return
    const { scopeOrgId, scopeUser, scopeRoot, ...rest } = state
    navigate(pathname + search + hash, { replace: true, state: rest })
  }, [state, pathname, search, hash, navigate])
  useEffect(() => {
    setChoice(last => last.owner === owner ? last : { owner, id: undefined })
  }, [owner])
  const resource = useMetricResource(statisticsAPI.getScope, undefined, !!rootId, 120_000)
  const options = useMemo(() => branchOptions(resource.data, rootId), [resource.data, rootId])
  const selected = isSecretary && choice.owner === owner ? choice.id : undefined
  const current = options.find(o => o.value === (selected ?? 'all'))
  const ready = isSecretary ? !!current : !!user
  const failed = isSecretary && !resource.loading && !ready
  function select(orgId?: number) {
    if (!options.some(o => o.value === (orgId ?? 'all'))) return false
    setChoice({ owner, id: orgId })
    return true
  }
  return {
    viewKey: owner + ':' + (selected ?? 'all'),
    isSecretary, ready, failed, loading: resource.loading, select,
    orgId: ready ? selected : undefined, label: current?.label ?? '',
    retry: resource.retry, options, unbound: isSecretary && !rootId,
  }
}

export type BranchScope = ReturnType<typeof useBranchScope>

export function BranchScopeSelect({ scope, disabled = false }: { scope: BranchScope; disabled?: boolean }) {
  if (!scope.isSecretary) return null
  if (scope.unbound) return <Alert type="warning" showIcon message="尚未绑定组织，请联系管理员。" />
  if (scope.loading) return <Spin aria-label="正在读取可查看的组织" />
  if (scope.failed) return scope.options.length
    ? <Alert type="warning" showIcon message="所选组织已不在可查看范围内。"
        action={<Button onClick={() => scope.select()}>返回汇总</Button>} />
    : <Alert type="error" showIcon message="无法确认组织范围，请重试或联系管理员。"
        action={<Button onClick={scope.retry}>重试</Button>} />
  return <Select<number | 'all'>
    aria-label="选择查看范围" showSearch optionFilterProp="label" disabled={disabled}
    value={scope.orgId ?? 'all'} options={scope.options} style={{ width: 'min(100%, 320px)' }}
    onChange={value => scope.select(value === 'all' ? undefined : value)}
  />
}
