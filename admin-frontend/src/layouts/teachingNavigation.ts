// 旧链接和站内跳转使用相同的侧栏。列表始终是所在模块的默认页面。
export function adaptiveTab(tab: string | null) {
  return tab === 'diagnostics' || tab === 'paper' ? tab : 'graph'
}

export function teachingNavigation(pathname: string, search: string, role?: string) {
  if (role !== 'super_admin' && role !== 'admin') return
  const path = pathname.toLowerCase().replace(/\/+$/, '')
  if (path === '/revisions' || path.startsWith('/revisions/')) {
    return { path: '/question-bank', tool: 'revisions' }
  }
  if (path === '/adaptive') {
    const tool = adaptiveTab(new URLSearchParams(search).get('tab'))
    return { path: tool === 'graph' ? '/question-bank' : '/exam-papers', tool }
  }
}
