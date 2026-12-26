import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import PanelMode from '../components/PanelMode'
import { Link, Outlet, useNavigate, useLocation } from 'react-router-dom'
import { Layout, Dropdown, Avatar } from 'antd'
import type { MenuProps } from 'antd'
import {
  DashboardOutlined,
  TeamOutlined,
  UserOutlined,
  BookOutlined,
  FileTextOutlined,
  QuestionCircleOutlined,
  FileProtectOutlined,
  FormOutlined,
  BarChartOutlined,
  LogoutOutlined,
  ReadOutlined,
  DownOutlined,
} from '@ant-design/icons'
import { useAuthStore } from '../stores/authStore'
import assistantIcon from '../assets/ai-assistant.png'
import TodoBell from '../components/TodoBell'
import { useMetricResource } from '../hooks/useMetricResource'
import { adminAPI } from '../services/admin'
import { teachingNavigation } from './teachingNavigation'
import './layout.css'
import '../components/workspace.css'

const { Header, Content } = Layout

/* ── 模块定义：顺序与角色可见性与原侧边栏保持一致 ──────── */
const menuItems = [
  { key: '/', icon: <DashboardOutlined />, label: '仪表盘', roles: ['super_admin', 'admin', 'branch_secretary'] },
  { key: '/organization', icon: <TeamOutlined />, label: '组织与人员', roles: ['super_admin', 'admin', 'branch_secretary'] },
  { key: '/content', icon: <BookOutlined />, label: '内容管理', roles: ['super_admin', 'admin'] },
  { key: '/tasks', icon: <FileTextOutlined />, label: '学习任务', roles: ['super_admin', 'admin', 'branch_secretary'] },
  { key: '/question-bank', icon: <QuestionCircleOutlined />, label: '题库管理', roles: ['super_admin', 'admin'] },
  { key: '/exam-papers', icon: <FileProtectOutlined />, label: '试卷管理', roles: ['super_admin', 'admin', 'branch_secretary'] },
  { key: '/tests', icon: <FormOutlined />, label: '考试管理', roles: ['super_admin', 'admin', 'branch_secretary'] },
  { key: '/statistics', icon: <BarChartOutlined />, label: '数据统计', roles: ['super_admin', 'admin', 'branch_secretary'] },
  {
    key: '/ai-query',
    icon: <img className="nav-assistant-icon" src={assistantIcon} alt="" width={22} height={22} draggable={false} />,
    label: 'AI 助手',
    roles: ['super_admin', 'admin', 'branch_secretary'],
  },
]

const roleLabelMap: Record<string, string> = {
  super_admin: '超级管理员',
  admin: '管理员',
  branch_secretary: '支部书记',
}

export default function BasicLayout() {
  const { user, logout } = useAuthStore()
  const navigate = useNavigate()
  const location = useLocation()
  // 仪表盘和铃铛共用同一份待办，每两分钟更新。
  const todos = useMetricResource(adminAPI.getTodos, undefined, !!user, 120_000)

  const visibleItems = useMemo(
    () => menuItems.filter((item) => user && item.roles.includes(user.role)),
    [user],
  )

  /* 电脑端显示全部主导航，只有小屏幕才收起放不下的入口。 */
  const navRef = useRef<HTMLElement | null>(null)
  const probeRef = useRef<HTMLDivElement | null>(null)
  const [navKeys, setNavKeys] = useState(() => visibleItems.map(item => item.key))
  const section = teachingNavigation(location.pathname, location.search, user?.role)
  const current = section?.path ?? (location.pathname === '/personnel' ? '/organization' : location.pathname)

  useLayoutEffect(() => {
    const measure = () => {
      const nav = navRef.current
      const probe = probeRef.current
      if (!nav || !probe) return

      const widths = Array.from(probe.children, el => el.getBoundingClientRect().width)
      const moreWidth = widths.pop() ?? 0
      const gap = parseFloat(getComputedStyle(nav).columnGap) || 0
      const available = nav.getBoundingClientRect().width
      const keys = visibleItems.map(item => item.key)
      let next = keys
      if (window.innerWidth < 960 && widths.reduce((sum, width) => sum + width + gap, -gap) > available) {
        // 优先保留当前模块、题库管理和 AI 入口，展示时仍保持原导航顺序。
        let remaining = available - moreWidth
        next = []
        for (const key of new Set([current, '/question-bank', '/ai-query', ...keys])) {
          const index = keys.indexOf(key)
          if (index < 0 || widths[index] + gap > remaining) continue
          next.push(key)
          remaining -= widths[index] + gap
        }
      }
      setNavKeys(prev => prev.length === next.length && next.every(key => prev.includes(key)) ? prev : next)
    }

    measure()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    if (navRef.current) resize?.observe(navRef.current)
    if (probeRef.current) resize?.observe(probeRef.current)
    window.addEventListener('resize', measure)
    return () => {
      resize?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [visibleItems, current])

  const shown = visibleItems.filter(item => navKeys.includes(item.key))
  const overflow = visibleItems.filter(item => !navKeys.includes(item.key))

  const overflowMenu: MenuProps = {
    items: overflow.map(({ key, icon, label }) => ({ key, icon, label })),
    selectable: true,
    selectedKeys: [current],
    onClick: ({ key }) => navigate(key),
  }

  const identity = [user?.real_name, roleLabelMap[user?.role ?? ''] ?? user?.role].filter(Boolean).join(' · ')
  const userMenuItems: MenuProps['items'] = [{
    type: 'group',
    label: <span className="account-identity">{identity}</span>,
    children: [{ key: 'logout', icon: <LogoutOutlined />, label: '退出登录' }],
  }]

  const handleUserMenuClick = ({ key }: { key: string }) => {
    if (key === 'logout') {
      logout()
      // 回到身份选择入口，而不是直接落到某一身份的表单
      navigate('/login', { replace: true })
    }
  }

  /* ── 面包屑 ─────────────────────────────────────────── */
  const breadcrumbItems = useMemo(() => {
    const pathParts = (section?.path ?? location.pathname).split('/').filter(Boolean)
    const crumbs: { label: string; path: string }[] = [{ label: '首页', path: '/' }]
    let currentPath = ''
    for (const part of pathParts) {
      currentPath += `/${part}`
      const menuItem = menuItems.find((m) => m.key === currentPath)
      crumbs.push({ label: currentPath === '/personnel' ? '人员管理' : menuItem?.label || part, path: currentPath })
    }
    return crumbs
  }, [location.pathname, section?.path])

  // 实际导航和测量探针共用按钮，关怀版切换字号后同样按真实尺寸计算。
  const navButton = (item: (typeof menuItems)[number]) => (
    <button
      key={item.key}
      type="button"
      className={`nav-pill${current === item.key ? ' is-active' : ''}`}
      aria-current={current === item.key ? 'page' : undefined}
      onClick={() => navigate(item.key)}
    >
      {item.key === '/ai-query' && item.icon}
      {item.label}
    </button>
  )

  return (
    <Layout className="panel-shell">
      {/* ── 顶栏：白色 + 胶囊导航 ─────────────────────────── */}
      <Header className="topbar">
        <div className="topbar-brand">
          <div className="topbar-logo">
            <ReadOutlined />
          </div>
          <div className="topbar-brand-text">
            <b>数智党校</b>
            <span>管理后台</span>
          </div>
        </div>

        <nav className="topbar-nav" aria-label="主导航" ref={navRef}>
          {shown.map(navButton)}
          {overflow.length > 0 && (
            <Dropdown menu={overflowMenu} trigger={['click']} placement="bottomRight">
              <button type="button" className="nav-pill nav-more" aria-haspopup="menu">
                更多 <DownOutlined style={{ fontSize: 10 }} />
              </button>
            </Dropdown>
          )}
        </nav>

        <div className="topbar-right">
          {user && <PanelMode key={user.id} id={user.id} />}
          <TodoBell todos={todos} />
          <Dropdown trigger={['click']} menu={{ items: userMenuItems, onClick: handleUserMenuClick }}>
            <button type="button" className="topbar-user" aria-haspopup="menu"
              aria-label={`${identity}，账号菜单`}>
              <Avatar
                size={30}
                style={{ background: 'linear-gradient(145deg,#2E6BA8,#1B4F8A)', flex: '0 0 auto' }}
                icon={<UserOutlined />}
              />
              <span className="topbar-user-meta">
                <b title={user?.real_name}>{user?.real_name}</b>
                <span>{roleLabelMap[user?.role ?? ''] ?? user?.role}</span>
              </span>
              <DownOutlined style={{ fontSize: 10, color: 'var(--c-text-faint)' }} />
            </button>
          </Dropdown>
        </div>
      </Header>

      {/* ── 面包屑条 ─────────────────────────────────────── */}
      <nav className="subbar" aria-label="当前位置">
        {breadcrumbItems.map((crumb, i) => (
          <span key={crumb.path} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            {i > 0 && <span className="subbar-sep">/</span>}
            {i === breadcrumbItems.length - 1 ? (
              <span className="subbar-current" aria-current="page">{crumb.label}</span>
            ) : (
              <Link className="subbar-link" to={crumb.path}>{crumb.label}</Link>
            )}
          </span>
        ))}
      </nav>

      <Content className="content-area">
        <div className="content-inner">
          <Outlet context={todos} />
        </div>
        {/* 备案信息（工信部要求网站首页底部展示并链接到工信部） */}
        <div className="beian-footer">
          <a href="https://beian.miit.gov.cn" target="_blank" rel="noreferrer">
            浙ICP备2026108756号-1
          </a>
          <span className="beian-sep">·</span>
          <a href="https://beian.miit.gov.cn" target="_blank" rel="noreferrer">
            工信部备案查询
          </a>
        </div>
      </Content>

      {/* 用于测量导航项真实宽度的隐藏探针 */}
      <div className="nav-probe" ref={probeRef} aria-hidden="true">
        {visibleItems.map(navButton)}
        <button type="button" className="nav-pill nav-more">
          更多 <DownOutlined style={{ fontSize: 10 }} />
        </button>
      </div>
    </Layout>
  )
}
