import { useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Form, Input, Button, App } from 'antd'
import {
  UserOutlined,
  LockOutlined,
  ReadOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
  ArrowRightOutlined,
  LeftOutlined,
  WarningOutlined,
} from '@ant-design/icons'
import { useAuthStore } from '../../stores/authStore'
import { authAPI } from '../../services/auth'
import { LOGIN_ENTRIES, findLoginEntry } from '../../config/loginEntries'

/** 入口图标：按 key 取，与条目定义解耦 */
const ENTRY_ICON: Record<string, React.ReactNode> = {
  admin: <SafetyCertificateOutlined style={{ fontSize: 21 }} />,
  secretary: <TeamOutlined style={{ fontSize: 21 }} />,
}

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 12.5,
  fontWeight: 500,
  color: 'var(--c-text-muted)',
  marginBottom: 8,
}

const footnoteStyle: React.CSSProperties = {
  marginTop: 22,
  textAlign: 'center',
  fontSize: 11.5,
  color: 'var(--c-text-faint)',
  lineHeight: 1.9,
}

const beianStyle: React.CSSProperties = {
  marginTop: 6,
  textAlign: 'center',
  fontSize: 11,
  color: 'var(--c-text-faint)',
}

export default function Login() {
  const [loading, setLoading] = useState(false)
  /** 页面内联错误：不依赖 toast，保证任何情况下用户都能看到反馈 */
  const [formError, setFormError] = useState('')
  const navigate = useNavigate()
  const { entryKey } = useParams<{ entryKey?: string }>()
  const { login } = useAuthStore()
  // 必须用 App.useApp() 取 message：静态 message.* 不消费 ConfigProvider 上下文，
  // 在 React 19 + antd v5 下调用后 toast 不会渲染（控制台会警告）。
  const { message } = App.useApp()

  const entry = findLoginEntry(entryKey)

  /** 未选入口 → 身份选择态；选中 → 该入口的登录表单 */
  const goEntry = (key?: string) =>
    navigate(key ? `/login/${key}` : '/login', { replace: true })

  const onFinish = async (values: { username: string; password: string }) => {
    if (!entry) return
    setFormError('')
    setLoading(true)
    try {
      const result = await authAPI.login(values)
      const { access_token: accessToken, refresh_token: refreshToken, user } = result

      // 真实角色由后端返回。入口与实际角色不符时拒绝登录，
      // 否则入口标签会与实际身份脱节（例如从支部书记入口用管理员账号登录成功）。
      if (!user || !entry.roles.includes(user.role)) {
        setFormError(user ? entry.deniedHint : '登录响应缺少身份信息，请检查后端返回结构')
        message.error(entry.deniedHint)
        return
      }

      login(user, accessToken, refreshToken)
      message.success('登录成功')
      navigate('/', { replace: true })
    } catch (error: any) {
      const msg =
        error?.message ||
        error?.response?.data?.detail ||
        '登录失败，请检查用户名和密码'
      setFormError(msg)
      message.error(msg)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div style={{ display: 'flex', minHeight: '100vh' }}>
      {/* ── 左：品牌面板 ───────────────────────────────── */}
      <div
        style={{
          flex: '0 0 46%',
          background:
            'linear-gradient(158deg, #0E2E52 0%, var(--c-primary) 52%, var(--c-primary-mid) 100%)',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '64px 58px',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {/* 细网格纹理 */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundImage:
              'linear-gradient(rgba(255,255,255,.055) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.055) 1px, transparent 1px)',
            backgroundSize: '46px 46px',
            pointerEvents: 'none',
          }}
        />
        {/* 两处柔光 */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background:
              'radial-gradient(circle at 18% 22%, rgba(255,255,255,.10) 0%, transparent 46%), radial-gradient(circle at 78% 84%, rgba(120,190,255,.14) 0%, transparent 42%)',
            pointerEvents: 'none',
          }}
        />

        <div style={{ position: 'relative', zIndex: 2, maxWidth: 400, color: '#fff' }}>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: 15,
              background: 'rgba(255,255,255,.13)',
              border: '1px solid rgba(255,255,255,.22)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: 30,
            }}
          >
            <ReadOutlined style={{ fontSize: 26 }} />
          </div>

          <h1
            style={{
              fontFamily: 'var(--font-serif)',
              fontSize: 40,
              fontWeight: 600,
              letterSpacing: '0.1em',
              lineHeight: 1.2,
              marginBottom: 16,
              color: '#fff',
            }}
          >
            数智党校
          </h1>
          <div
            style={{ fontSize: 14, lineHeight: 1.95, color: 'rgba(255,255,255,.74)' }}
          >
            AI 驱动的智慧党建学习平台
            <br />
            管理后台 · 组织 / 学习 / 考试 / 数据一体化
          </div>

          <div
            style={{
              width: 44,
              height: 2,
              background: 'rgba(255,255,255,.34)',
              margin: '30px 0',
            }}
          />

          <div style={{ display: 'flex', gap: 34 }}>
            {[
              ['546', '在册党员'],
              ['6', '基层支部'],
              ['24h', '智能答疑'],
            ].map(([num, label]) => (
              <div key={label}>
                <b
                  style={{
                    display: 'block',
                    fontFamily: 'var(--font-serif)',
                    fontSize: 23,
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                    color: '#fff',
                    marginBottom: 6,
                  }}
                >
                  {num}
                </b>
                <span
                  style={{
                    fontSize: 12,
                    color: 'rgba(255,255,255,.56)',
                    letterSpacing: '0.04em',
                  }}
                >
                  {label}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── 右：身份选择 / 登录表单 ─────────────────────── */}
      <div
        style={{
          flex: 1,
          background: 'var(--c-bg)',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 48,
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 424,
            background: 'var(--c-surface)',
            border: '1px solid var(--c-border)',
            borderRadius: 12,
            padding: '38px 38px 34px',
            boxShadow: 'var(--shadow-card)',
          }}
        >
          {entry ? (
            /* ── 表单态 ─────────────────────────────────── */
            <>
              <button type="button" className="login-back" onClick={() => goEntry()}>
                <LeftOutlined style={{ fontSize: 11 }} />
                返回身份选择
              </button>

              <h2
                style={{
                  fontFamily: 'var(--font-serif)',
                  fontSize: 23,
                  fontWeight: 600,
                  color: 'var(--c-text-heading)',
                  letterSpacing: '0.02em',
                }}
              >
                {entry.formTitle}
              </h2>
              <div
                style={{ fontSize: 13, color: 'var(--c-text-muted)', margin: '9px 0 28px' }}
              >
                {entry.formDesc}
              </div>

              <Form name={`login-${entry.key}`} onFinish={onFinish} autoComplete="off">
                <div style={{ marginBottom: 17 }}>
                  <label style={labelStyle}>账号</label>
                  <Form.Item
                    name="username"
                    rules={[{ required: true, message: '请输入用户名' }]}
                    style={{ marginBottom: 0 }}
                  >
                    <Input
                      size="large"
                      placeholder="用户名"
                      prefix={<UserOutlined style={{ color: 'var(--c-text-faint)' }} />}
                    />
                  </Form.Item>
                </div>

                <div style={{ marginBottom: 26 }}>
                  <label style={labelStyle}>密码</label>
                  <Form.Item
                    name="password"
                    rules={[{ required: true, message: '请输入密码' }]}
                    style={{ marginBottom: 0 }}
                  >
                    <Input.Password
                      size="large"
                      placeholder="密码"
                      prefix={<LockOutlined style={{ color: 'var(--c-text-faint)' }} />}
                    />
                  </Form.Item>
                </div>

                <Button
                  type="primary"
                  htmlType="submit"
                  loading={loading}
                  block
                  style={{
                    height: 44,
                    fontSize: 14,
                    fontWeight: 500,
                    letterSpacing: '0.06em',
                  }}
                >
                  {entry.buttonText}
                </Button>
              </Form>

              {/* 内联错误：不依赖 toast 渲染 */}
              {formError && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    marginTop: 16,
                    padding: '10px 12px',
                    background: 'var(--c-accent-soft)',
                    border: '1px solid #F3D3D5',
                    borderRadius: 'var(--r-ctrl)',
                    fontSize: 12.5,
                    lineHeight: 1.6,
                    color: 'var(--c-accent)',
                  }}
                >
                  <WarningOutlined style={{ marginTop: 2, flex: '0 0 auto' }} />
                  <span>{formError}</span>
                </div>
              )}

              <div style={footnoteStyle}>{entry.footnote}</div>
            </>
          ) : (
            /* ── 身份选择态 ─────────────────────────────── */
            <>
              <h2
                style={{
                  fontFamily: 'var(--font-serif)',
                  fontSize: 23,
                  fontWeight: 600,
                  color: 'var(--c-text-heading)',
                  letterSpacing: '0.02em',
                  textAlign: 'center',
                }}
              >
                请选择登录身份
              </h2>
              <div
                style={{
                  fontSize: 13,
                  color: 'var(--c-text-muted)',
                  margin: '9px 0 26px',
                  textAlign: 'center',
                  lineHeight: 1.7,
                }}
              >
                不同身份可使用的功能不同，请按账号实际角色选择。
              </div>

              <div className="login-entry-list">
                {LOGIN_ENTRIES.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className="login-entry-card"
                    onClick={() => goEntry(item.key)}
                  >
                    <span className="login-entry-icon">{ENTRY_ICON[item.key]}</span>
                    <span className="login-entry-body">
                      <b>{item.title}</b>
                      <p>{item.desc}</p>
                      <span className="login-entry-cta">
                        前往登录
                        <ArrowRightOutlined style={{ fontSize: 10 }} />
                      </span>
                    </span>
                  </button>
                ))}
              </div>

              <div style={footnoteStyle}>账号问题请联系组织部信息科</div>

              <div style={beianStyle}>
                <a
                  href="https://beian.miit.gov.cn"
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: 'inherit', textDecoration: 'none' }}
                >
                  浙ICP备2026108756号-1
                </a>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
