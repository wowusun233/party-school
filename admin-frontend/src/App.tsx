import { lazy, Suspense } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { Spin } from 'antd'
import { useAuthStore } from './stores/authStore'
import BasicLayout from './layouts/BasicLayout'
import Login from './pages/Login'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const Organization = lazy(() => import('./pages/Organization'))
const Personnel = lazy(() => import('./pages/Personnel'))
const Content = lazy(() => import('./pages/Content'))
const Tasks = lazy(() => import('./pages/Tasks'))
const QuestionBank = lazy(() => import('./pages/QuestionBank'))
const ExamPapers = lazy(() => import('./pages/ExamPapers'))
const Tests = lazy(() => import('./pages/Tests'))
const Statistics = lazy(() => import('./pages/Statistics'))
const AIQuery = lazy(() => import('./pages/AIQuery'))

function PrivateRoute({ children, roles }: { children: React.ReactNode; roles?: string[] }) {
  const { user, isAuthenticated } = useAuthStore()
  if (!isAuthenticated) return <Navigate to="/login" replace />
  if (roles && user && !roles.includes(user.role)) return <Navigate to="/" replace />
  return <Suspense fallback={<Spin size="large" style={{ display: 'flex', justifyContent: 'center', marginTop: 200 }} />}>{children}</Suspense>
}

/**
 * 登录页外层：用 pathname 作为 key 强制重新挂载。
 *
 * 不加 key 时 /login/admin 与 /login/secretary 会复用同一个组件实例，
 * 上一个入口留下的错误提示（formError）会被带到下一个入口。
 */
function LoginWithKey() {
  const { pathname } = useLocation()
  return <Login key={pathname} />
}

export default function App() {
  const { isAuthenticated } = useAuthStore()

  return (
    <Routes>
      {/* /login 为身份选择入口；/login/admin、/login/secretary 为各自登录页。
          key 用 pathname：否则两个入口复用同一个组件实例，上一个入口的
          错误提示状态会带到下一个入口。 */}
      <Route path="/login" element={isAuthenticated ? <Navigate to="/" replace /> : <Login />} />
      <Route
        path="/login/:entryKey"
        element={isAuthenticated ? <Navigate to="/" replace /> : <LoginWithKey />}
      />
      <Route path="/" element={<BasicLayout />}>
        <Route index element={<PrivateRoute><Dashboard /></PrivateRoute>} />
        <Route path="organization" element={<PrivateRoute roles={['super_admin', 'admin', 'branch_secretary']}><Organization /></PrivateRoute>} />
        <Route path="personnel" element={<PrivateRoute roles={['super_admin', 'admin', 'branch_secretary']}><Personnel /></PrivateRoute>} />
        <Route path="content" element={<PrivateRoute roles={['super_admin', 'admin']}><Content /></PrivateRoute>} />
        <Route path="tasks" element={<PrivateRoute roles={['super_admin', 'admin', 'branch_secretary']}><Tasks /></PrivateRoute>} />
        <Route path="question-bank" element={<PrivateRoute roles={['super_admin', 'admin']}><QuestionBank /></PrivateRoute>} />
        <Route path="exam-papers" element={<PrivateRoute roles={['super_admin', 'admin', 'branch_secretary']}><ExamPapers /></PrivateRoute>} />
        <Route path="tests" element={<PrivateRoute roles={['super_admin', 'admin', 'branch_secretary']}><Tests /></PrivateRoute>} />
        <Route path="statistics" element={<PrivateRoute roles={['super_admin', 'admin', 'branch_secretary']}><Statistics /></PrivateRoute>} />
        <Route path="ai-query" element={<PrivateRoute roles={['super_admin', 'admin', 'branch_secretary']}><AIQuery /></PrivateRoute>} />
      </Route>
    </Routes>
  )
}
