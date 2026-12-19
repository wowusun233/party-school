import { useEffect, useMemo, useRef, useState } from 'react'
import { Outlet, useNavigate, useLocation } from 'react-router-dom'
import { Layout, Menu, Dropdown, Avatar } from 'antd'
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
  RobotOutlined,
  LogoutOutlined,
  ReadOutlined,
  DownOutlined,
} from '@ant-design/icons'
import { useAuthStore } from '../stores/authStore'
import TodoBell from '../components/TodoBell'
import './layout.css'

const { Header, Content } = Layout

/* ── 模块定义：顺序与角色可见性与原侧边栏保持一致 ──────── */
const menuItems = [
  { key: '/', icon: <DashboardOutlined />, label: '仪表盘', roles: ['super_admin', 'admin', 'branch_secretary'] },
  { key: '/organization', icon: <TeamOutlined />, label: '组织管理', roles: ['super_admin', 'admin', 'branch_secretary'] },
  { key: '/personnel', icon: <UserOutlined />, label: '人员管理', roles: ['super_admin', 'admin', 'branch_secretary'] },
  { key: '/content', icon: <BookOutlined />, label: '内容管理', roles: ['super_admin', 'admin'] },
  { key: '/tasks', icon: <FileTextOutlined />, label: '学习任务', roles: ['super_admin', 'admin', 'branch_secretary'] },
  { key: '/question-bank', icon: <QuestionCircleOutlined />, label: '题库管理', roles: ['super_admin', 'admin'] },
  { key: '/exam-papers', icon: <FileProtectOutlined />, label: '试卷管理', roles: ['super_admin', 'admin'] },
  { key: '/tests', icon: <FormOutlined />, label: '考试管理', roles: ['super_admin', 'admin'] },
  { key: '/statistics', icon: <BarChartOutlined />, label: '数据统计', roles: ['super_admin', 'admin', 'branch_secretary'] },
  { key: '/ai-query', icon: <RobotOutlined />, label: 'AI查询', roles: ['super_admin', 'admin'] },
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

  const visibleItems = useMemo(
    () => menuItems.filter((item) => user && item.roles.includes(user.role)),
    [user],
  )

  /* ── 导航溢出：按可用宽度计算能放几个胶囊，其余收进「更多」 ── */
  const navRef = useRef<HTMLElement | null>(null)
  const probeRef = useRef<HTMLDivElement | null>(null)
  const [navLimit, setNavLimit] = useState(visibleItems.length)

  useEffect(() => {
    const measure = () => {
      const nav = navRef.current
      const probe = probeRef.current
      if (!nav || !probe) return

      const widths = Array.from(probe.children).map(
        (el) => (el as HTMLElement).getBoundingClientRect().width,
      )
      // 探针的最后一项是「更多」按钮的实测宽度（含图标），用它做溢出预算
      const moreWidth = widths.length > visibleItems.length ? widths[widths.length - 1] : 58
      const itemWidths = widths.slice(0, visibleItems.length).map((w) => w + 2) // +2 = gap
      const available = nav.getBoundingClientRect().width

      if (itemWidths.reduce((a, b) => a + b, 0) - 2 <= available) {
        setNavLimit(itemWidths.length) // 全部放得下，不显示「更多」
        return
      }

      let total = 0
      let fit = 0
      const budget = available - moreWidth - 2 // 预留「更多」按钮
      for (let i = 0; i < itemWidths.length; i++) {
        if (total + itemWidths[i] <= budget) {
          total += itemWidths[i]
          fit = i + 1
        } else {
          break
        }
      }
      setNavLimit(fit)
    }

    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [visibleItems])

  const shown = visibleItems.slice(0, navLimit)
  const overflow = visibleItems.slice(navLimit)

  const overflowMenu: MenuProps = {
    items: overflow.map(({ key, icon, label }) => ({ key, icon, label })),
    selectedKeys: [location.pathname],
    onClick: ({ key }) => navigate(key),
  }

  const userMenuItems: MenuProps['items'] = [
    { key: 'logout', icon: <LogoutOutlined />, label: '退出登录' },
  ]

  const handleUserMenuClick = ({ key }: { key: string }) => {
    if (key === 'logout') {
      logout()
      // 回到身份选择入口，而不是直接落到某一身份的表单
      navigate('/login', { replace: true })
    }
  }

  /* ── 面包屑 ─────────────────────────────────────────── */
  const breadcrumbItems = useMemo(() => {
    const pathParts = location.pathname.split('/').filter(Boolean)
    const crumbs: { label: string; path: string }[] = [{ label: '首页', path: '/' }]
    let currentPath = ''
    for (const part of pathParts) {
      currentPath += `/${part}`
      const menuItem = menuItems.find((m) => m.key === currentPath)
      crumbs.push({ label: menuItem?.label || part, path: currentPath })
    }
    return crumbs
  }, [location.pathname])

  const isActive = (key: string) =>
    key === '/' ? location.pathname === '/' : location.pathname.startsWith(key)

  return (
    <Layout style={{ minHeight: '100vh', background: 'var(--c-bg)' }}>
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

        <nav className="topbar-nav" ref={navRef}>
          {shown.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`nav-pill${isActive(item.key) ? ' is-active' : ''}`}
              onClick={() => navigate(item.key)}
            >
              {item.label}
            </button>
          ))}
          {overflow.length > 0 && (
            <Dropdown menu={overflowMenu} trigger={['click']} placement="bottomRight">
              <button type="button" className="nav-pill nav-more">
                更多 <DownOutlined style={{ fontSize: 10 }} />
              </button>
            </Dropdown>
          )}
        </nav>

        <div className="topbar-right">
          <TodoBell />
          <Dropdown menu={{ items: userMenuItems, onClick: handleUserMenuClick }}>
            <div className="topbar-user">
              <Avatar
                size={30}
                style={{ background: 'linear-gradient(145deg,#2E6BA8,#1B4F8A)', flex: '0 0 auto' }}
                icon={<UserOutlined />}
              />
              <div className="topbar-user-meta">
                <b>{user?.real_name}</b>
                <span>{roleLabelMap[user?.role ?? ''] ?? user?.role}</span>
              </div>
              <DownOutlined style={{ fontSize: 10, color: 'var(--c-text-faint)' }} />
            </div>
          </Dropdown>
        </div>
      </Header>

      {/* ── 面包屑条 ─────────────────────────────────────── */}
      <div className="subbar">
        {breadcrumbItems.map((crumb, i) => (
          <span key={crumb.path} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            {i > 0 && <span className="subbar-sep">/</span>}
            {i === breadcrumbItems.length - 1 ? (
              <span className="subbar-current">{crumb.label}</span>
            ) : (
              <span
                className="subbar-link"
                onClick={() => navigate(crumb.path)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => e.key === 'Enter' && navigate(crumb.path)}
              >
                {crumb.label}
              </span>
            )}
          </span>
        ))}
      </div>

      <Content className="content-area">
        <div className="content-inner">
          <Outlet />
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
        {visibleItems.map((item) => (
          <button key={item.key} type="button" className="nav-pill">
            {item.label}
          </button>
        ))}
        <button type="button" className="nav-pill nav-more">
          更多 <DownOutlined style={{ fontSize: 10 }} />
        </button>
      </div>
    </Layout>
  )
}
