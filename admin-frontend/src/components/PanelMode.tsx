import { App, Button, Modal } from 'antd'
import { DownOutlined, RightOutlined } from '@ant-design/icons'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { careSizes, parsePreference, type Mode } from './panelPreferences'
import './panel.css'

const choices = [
  { value: 'normal', label: '普通版', description: '标准字号，适合浏览更多内容' },
  { value: 'care', label: '关怀版', description: '放大按钮，进入后可在顶部调节六档字号' },
] as const

function readPreference(key: string) {
  try {
    return parsePreference(localStorage.getItem(key), localStorage.getItem(key + ':size'))
  } catch {
    return parsePreference(null, null)
  }
}

export default function PanelMode({ id }: { id: number }) {
  const key = 'school:panel:' + (import.meta.env.VITE_API_BASE_URL || 'default') + ':' + id
  const { message } = App.useApp()
  const navigate = useNavigate()
  const toggleRef = useRef<HTMLButtonElement>(null)
  const [{ mode, level }, setPreference] = useState(() => readPreference(key))
  const care = mode === 'care'

  function choose(value: Mode, nextLevel = level) {
    setPreference({ mode: value, level: nextLevel })
    try {
      localStorage.setItem(key + ':size', String(nextLevel))
      localStorage.setItem(key, value)
    } catch {
      message.warning({ key: 'panel-mode', content: '本次切换已生效，浏览器未允许保存偏好。' })
    }
  }

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === key + ':size' || event.key === null) setPreference(readPreference(key))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key])

  useLayoutEffect(() => {
    const { body } = document
    body.dataset.care = care ? 'large' : 'normal'
    if (care) {
      const size = careSizes[level - 1]
      body.dataset.careLevel = String(level)
      body.style.setProperty('--care-size', `max(${size}px, ${size / 16}rem)`)
    }
    window.dispatchEvent(new Event('resize'))
    return () => {
      delete body.dataset.care
      delete body.dataset.careLevel
      body.style.removeProperty('--care-size')
    }
  }, [care, level])

  return <>
    <Modal
      className="panel-mode-picker" centered width={460} open={!mode} footer={null}
      title="选择适合你的显示方式" maskClosable={false}
      onCancel={() => setPreference({ mode: 'normal', level })}
      afterClose={() => toggleRef.current?.focus()}
    >
      <p>本设备会记住你的选择。可随时在页面顶部切换版本。</p>
      {choices.map(item => (
        <button key={item.value} type="button" data-size={item.value} onClick={() => choose(item.value)}>
          <strong>{item.label}</strong>
          <span>{item.description}</span>
          <RightOutlined aria-hidden="true" />
        </button>
      ))}
    </Modal>
    <div className="panel-mode-controls" role="group" aria-label="显示与辅助功能">
      <span role="status">{care ? `关怀版，字号第 ${level} 档` : '普通版'}</span>
      {care && <>
        <Button onClick={() => navigate('/ai-query#voice')}>语音助手</Button>
        <div className="panel-size">
          <select aria-label="关怀版字号" value={level} onChange={event => choose('care', Number(event.target.value))}>
            {careSizes.map((size, i) => <option key={size} value={i + 1}>字号 {i + 1}档</option>)}
          </select>
          <DownOutlined aria-hidden="true" />
        </div>
      </>}
      {mode && <Button ref={toggleRef} onClick={() => choose(care ? 'normal' : 'care')}>
        {care ? '返回普通版' : '进入关怀版'}
      </Button>}
    </div>
  </>
}
