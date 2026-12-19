import { lazy, Suspense } from 'react'
import { Alert, Drawer, Spin } from 'antd'
import { useAuthStore } from '../../stores/authStore'
import { canUseTool, managementCommand, toolTitles, type Tool } from './managementCommands'

export { canUseTool, toolFor, type Tool } from './managementCommands'

const Organization = lazy(() => import('../Organization'))
const Content = lazy(() => import('../Content'))
const QuestionBank = lazy(() => import('../QuestionBank'))
const Statistics = lazy(() => import('../Statistics'))
const Tasks = lazy(() => import('../Tasks'))
const Papers = lazy(() => import('../ExamPapers'))
const Tests = lazy(() => import('../Tests'))

export default function AdminTools({ tool, query, close }: { tool: Tool; query: string; close: () => void }) {
  const role = useAuthStore(s => s.user?.role)
  const command = managementCommand(query)
  const org = command?.tool === 'organization' ? command.action : undefined
  const content = command?.tool === 'content' ? command : undefined
  const questions = command?.tool === 'questions' ? command.action : undefined
  const tip = org === 'secretary' ? '在组织图谱中选中目标组织，再选择「创建书记账号」。'
    : org === 'move' ? '在组织图谱中将成员拖到目标组织，核对调动信息后确认。'
    : tool === 'statistics' ? '可在统计页面切换时间范围，关闭面板即可返回对话。'
    : '请核对后再提交，关闭面板即可返回对话。'

  return (
    <Drawer open title={'AI 助手 · ' + toolTitles[tool]} width="min(1480px, 100vw)" onClose={close}
      maskClosable={false} styles={{ body: { background: '#f5faff', padding: 'clamp(12px, 2vw, 28px)' } }}>
      {canUseTool(role, tool, query) ? (
        <div className="panel-shell" key={query}>
          <Alert type="info" showIcon style={{ marginBottom: 18, overflowWrap: 'anywhere' }}
            message={query} description={tip} />
          <Suspense fallback={<Spin aria-label="正在加载管理页面" />}>
            {tool === 'organization' && (
              <Organization
                initialTab={org === 'people' || org === 'newPerson' || org === 'importPeople' ? 'people' : 'org'}
                initialAction={org === 'newOrg' || org === 'newPerson' || org === 'importPeople' ? org : undefined}
              />
            )}
            {tool === 'content' && <Content collectTopic={content?.topic} initialCreate={content?.create} />}
            {tool === 'questions' && <QuestionBank initialAction={questions} />}
            {tool === 'statistics' && <Statistics />}
            {tool === 'tasks' && <Tasks />}
            {tool === 'papers' && <Papers />}
            {tool === 'tests' && <Tests />}
          </Suspense>
        </div>
      ) : <Alert type="warning" showIcon message="当前账号没有此操作的权限，请关闭面板返回对话。" />}
    </Drawer>
  )
}
