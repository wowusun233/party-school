import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AimOutlined, MinusOutlined, PlusOutlined, ExpandOutlined } from '@ant-design/icons'
import type { ReactNode } from 'react'

export interface Org {
  id: number
  name: string
  parent_id: number | null
  org_code: string
  org_type: string
  member_count: number
  children?: Org[]
}

type Box = { x: number; y: number; w: number; h: number }
type Branch = { org: Org; box: Box; group?: Box; tone: string }
type Edge = { from: number; to: number; path: string; tone: string }

const cardWidth = 212
const cardHeight = 86
const step = 330
const tones = ['blue', 'jade', 'violet', 'amber', 'ocean', 'rose']

// Every subtree owns a vertical band. Put a parent's direct members below
// its card, so their panel never overlaps the links to subordinate branches.
export function layout(tree: Org[], opened: number[]) {
  const nodes: Branch[] = []
  const edges: Edge[] = []
  let width = 0
  function visit(org: Org, x: number, top: number): number {
    const tone = tones[nodes.length % tones.length]
    const children = org.children || []
    const parent = children.length > 0
    const open = opened.includes(org.id)
    const cols = parent ? 1 : Math.min(3, Math.max(1, org.member_count))
    const rows = Math.min(3, Math.max(1, Math.ceil(org.member_count / cols)))
    const groupHeight = 52 + rows * 60 + (rows - 1) * 8 + 14
    const groupWidth = parent ? cardWidth : 32 + cols * 150 + (cols - 1) * 8
    const ownHeight = open ? parent ? cardHeight + 32 + groupHeight : groupHeight : cardHeight
    const box = { x, y: top, w: cardWidth, h: cardHeight }
    const node: Branch = { org, box, tone }
    nodes.push(node)
    const firstChild = nodes.length
    let bottom = top
    const direct: Branch[] = []
    for (const child of children) {
      const next = nodes.length
      bottom = visit(child, x + step, bottom + (direct.length ? 28 : 0))
      direct.push(nodes[next])
    }
    const height = Math.max(bottom - top, ownHeight)
    if (height > bottom - top) {
      const offset = (height - (bottom - top)) / 2
      for (const child of nodes.slice(firstChild)) {
        child.box.y += offset
        if (child.group) child.group.y += offset
      }
    }
    const center = top + height / 2
    box.y = center - (parent ? ownHeight : cardHeight) / 2
    if (open) {
      node.group = {
        x: parent ? x : x + cardWidth + 90,
        y: parent ? box.y + cardHeight + 32 : center - groupHeight / 2,
        w: groupWidth, h: groupHeight,
      }
    }
    width = Math.max(width, x + cardWidth, node.group ? node.group.x + groupWidth : 0)
    return top + height
  }

  let height = 0
  for (const org of tree) height = visit(org, 0, height + (height ? 44 : 0))
  const byId = new Map(nodes.map(node => [node.org.id, node]))
  function connect(node: Branch, end: Box, to: number, tone: string) {
    const a = node.box.x + node.box.w, b = node.box.y + node.box.h / 2
    const x = end.x, y = end.y + end.h / 2
    const bend = (x - a) * 0.54
    edges.push({ from: node.org.id, to, tone,
      path: `M${a},${b} C${a + bend},${b} ${x - bend},${y} ${x},${y}` })
  }
  for (const node of nodes) {
    for (const child of node.org.children || []) {
      const next = byId.get(child.id)!
      connect(node, next.box, child.id, next.tone)
    }
    if (!node.group) continue
    if (node.group.x !== node.box.x) connect(node, node.group, node.org.id, node.tone)
    else edges.push({ from: node.org.id, to: node.org.id, tone: node.tone,
      path: `M${node.box.x + cardWidth / 2},${node.box.y + cardHeight} v32` })
  }
  return { nodes, edges, width, height }
}

export function place(box: Box) {
  return { left: box.x, top: box.y, width: box.w, height: box.h }
}

export function MapCanvas({ graph, children, active, toggle, expanded, canManage = true }: {
  graph: ReturnType<typeof layout>
  children: ReactNode
  active?: number
  toggle: () => void
  expanded: boolean
  canManage?: boolean
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const pan = useRef<{ x: number; y: number; left: number; top: number } | undefined>(undefined)
  const [manual, setManual] = useState<number>()
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [large, setLarge] = useState(false)
  const slot = useRef<HTMLDivElement>(null)
  const [host] = useState(() => document.createElement('div'))
  // 移动同一个挂载点，避开卡片裁剪和顶栏层叠，同时保留成员搜索与滚动状态。
  useLayoutEffect(() => {
    const parent = large ? document.body : slot.current!
    parent.appendChild(host)
    return () => host.remove()
  }, [host, large])
  useLayoutEffect(() => {
    if (!large) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (e.target !== document.body && !(e.target instanceof Element && e.target.closest('.org-map'))) return
      setLarge(false)
      reset()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [large])
  const { width, height, nodes, edges } = graph
  useLayoutEffect(() => {
    const el = viewport.current!
    const observer = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const fit = Math.min((size.w - 80) / width, (size.h - 70) / height, 1.1)
  const zoom = manual ?? Math.max(0.78, fit)
  function adjust(next: number) {
    const el = viewport.current!
    const x = (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth
    const y = (el.scrollTop + el.clientHeight / 2) / el.scrollHeight
    setManual(Math.min(2, Math.max(0.35, next)))
    requestAnimationFrame(() => {
      el.scrollLeft = x * el.scrollWidth - el.clientWidth / 2
      el.scrollTop = y * el.scrollHeight - el.clientHeight / 2
    })
  }
  function reset() {
    setManual(undefined)
    viewport.current?.scrollTo(0, 0)
  }
  const canvas = <div className={'org-map' + (large ? ' wide' : '')}>
    <div className="map-tools">
      <span className="map-summary"><b>{nodes.length}</b> 个组织 · <b>{nodes.reduce((n, x) => n + x.org.member_count, 0)}</b> 名直属成员</span>
      <button onClick={toggle}>{expanded ? '收起成员' : '展开成员'}</button>
      <span className="map-divider" />
      <button title="缩小" onClick={() => adjust(zoom - .1)}><MinusOutlined /></button>
      <button className="map-percent" title="原始大小" onClick={() => adjust(1)}>{Math.round(zoom * 100)}%</button>
      <button title="放大" onClick={() => adjust(zoom + .1)}><PlusOutlined /></button>
      <button title="重置视图" onClick={reset}><AimOutlined /></button>
      <button title={large ? '退出大图' : '查看大图'} onClick={() => { setLarge(!large); reset() }}><ExpandOutlined /></button>
    </div>
    <div className="map-viewport" ref={viewport}
      onPointerDown={e => {
        if (e.button !== 0 || e.pointerType !== 'mouse' || (e.target as Element).closest('button, input, .map-group')) return
        const el = e.currentTarget
        pan.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop }
        el.setPointerCapture(e.pointerId)
      }}
      onPointerMove={e => {
        const start = pan.current
        if (start) {
          e.currentTarget.scrollLeft = start.left - e.clientX + start.x
          e.currentTarget.scrollTop = start.top - e.clientY + start.y
        }
      }}
      onLostPointerCapture={() => { pan.current = undefined }}
    >
      <div className="map-sheet" style={{ width: width * zoom + 78, height: height * zoom + 68 }}>
        <div className="map-world" style={{ width, height, transform: 'scale(' + zoom + ')' }}>
          <svg className="map-links" width={width} height={height} aria-hidden>
            {edges.map(edge => <path key={edge.from + '-' + edge.to} d={edge.path}
              data-tone={edge.tone} className={active === edge.from || active === edge.to ? 'lit' : ''} />)}
          </svg>
          {children}
        </div>
      </div>
    </div>
    <div className="map-help">{canManage
      ? '点击成员查看档案　·　拖动成员到目标组织调动　·　拖动组织到另一个组织上调整上级　·　拖动空白处平移'
      : '点击成员查看档案　·　数据范围：本组织（含下级组织）　·　拖动空白处平移'}</div>
  </div>
  return <><div className="org-map-slot" ref={slot} />{createPortal(canvas, host)}</>
}
