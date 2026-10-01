import { Outlet } from 'react-router-dom'
import { Layout, Typography } from 'antd'

const { Text } = Typography

export default function UserLayout() {
  return (
    <div
      style={{
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
        position: 'relative',
      }}
    >
      {/* 背景装饰圆 */}
      <div
        style={{
          position: 'absolute',
          top: '-120px',
          right: '-80px',
          width: 360,
          height: 360,
          borderRadius: '50%',
          background: 'rgba(255,255,255,0.05)',
          pointerEvents: 'none',
        }}
      />
      <div
        style={{
          position: 'absolute',
          bottom: '-100px',
          left: '-60px',
          width: 280,
          height: 280,
          borderRadius: '50%',
          background: 'rgba(255,255,255,0.05)',
          pointerEvents: 'none',
        }}
      />

      <Outlet />

      {/* 底部版权 */}
      <Text
        style={{
          position: 'absolute',
          bottom: 24,
          color: 'rgba(255,255,255,0.5)',
          fontSize: 13,
        }}
      >
        Copyright © {new Date().getFullYear()} 数智党校学习系统
      </Text>
    </div>
  )
}
