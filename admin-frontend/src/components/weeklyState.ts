export type WeekIssue = { week_key:string; org_id:number | null }
export type ReadingState = 'unread' | 'read' | 'dismissed'

// Keep only the most recent week and the decision for each account and scope.
const key = (owner:string, issue:WeekIssue) => 'teaching-week:v1:' + owner + ':' + (issue.org_id ?? 'all')

export function readStatus(owner:string, issue:WeekIssue, storage?:Pick<Storage,'getItem'>): ReadingState {
  try {
    const value = (storage ?? localStorage).getItem(key(owner,issue))
    if (value === issue.week_key + ':dismissed') return 'dismissed'
    if (value === issue.week_key + ':read') return 'read'
  } catch { /* Private browsing may disable storage. */ }
  return 'unread'
}

export function saveStatus(owner:string, issue:WeekIssue, state:Exclude<ReadingState,'unread'>,
                           storage?:Pick<Storage,'setItem'>) {
  try { (storage ?? localStorage).setItem(key(owner,issue), issue.week_key + ':' + state) }
  catch { /* The report remains readable without local storage. */ }
}
