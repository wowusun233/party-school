import type { StatisticsScope } from '../../services/statistics'

export type BranchOption = { value: number | 'all'; label: string }

/** 只展示从当前账号所属组织可达的节点，同名组织通过上级路径区分。 */
export function branchOptions(scope: StatisticsScope | null, rootId?: number): BranchOption[] {
  if (!rootId || scope?.root_id !== rootId || !Array.isArray(scope.orgs)) return []
  const root = scope.orgs.find(o => o.id === rootId)
  if (!root) return []
  const children = new Map<number, StatisticsScope['orgs']>()
  for (const org of scope.orgs) {
    if (org.parent_id == null) continue
    if (!children.has(org.parent_id)) children.set(org.parent_id, [])
    children.get(org.parent_id)!.push(org)
  }
  const options: BranchOption[] = [
    { value: 'all', label: '本级及全部下级 · ' + root.name },
    { value: rootId, label: '仅本级 · ' + root.name },
  ]
  const seen = new Set([rootId])
  const queue = [{ id: rootId, path: '' }]
  for (const parent of queue) {
    for (const org of children.get(parent.id) ?? []) {
      if (seen.has(org.id)) continue
      seen.add(org.id)
      const path = parent.path ? parent.path + ' / ' + org.name : org.name
      options.push({ value: org.id, label: path + ' · 仅直属' })
      queue.push({ id: org.id, path })
    }
  }
  return options
}
