import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Empty, Input, Modal, Select, Spin, message } from 'antd'
import { ApartmentOutlined, BankOutlined, HolderOutlined, MinusOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons'
import { orgAPI, type Member } from '../../services/organization'
import { ORG_TYPE_MAP, ROLE_MAP } from '../../utils/constants'
import { layout, MapCanvas, place, type Org } from './OrgMap'
import './members.css'

type Transfer = { source: Org; member: Member }
const pageSize = 60

function GroupMembers({ org, onDrag, onMove, cols }: {
  cols: number
  org: Org
  onDrag: (item?: Transfer) => void
  onMove: (item: Transfer) => void
}) {
  const [keyword, setKeyword] = useState('')
  const [members, setMembers] = useState<Member[]>([])
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState(false)
  const [page, setPage] = useState(1)
  const [retry, setRetry] = useState(0)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let stale = false
    setBusy(true)
    setError(false)
    if (page === 1) {
      setMembers([])
      setTotal(0)
      if (list.current) list.current.scrollTop = 0
    }
    const timer = window.setTimeout(async () => {
      try {
        const data = await orgAPI.members(org.id, { keyword: keyword.trim(), page, page_size: pageSize })
        if (stale) return
        setMembers(prev => [...prev.slice(0, (data.page - 1) * pageSize), ...data.items])
        setTotal(data.total)
      } catch {
        if (!stale) setError(true)
      } finally {
        if (!stale) setBusy(false)
      }
    }, keyword && page === 1 ? 220 : 0)
    return () => { stale = true; clearTimeout(timer) }
  }, [org, page, keyword, retry])

  const more = members.length < total
  function loadMore() {
    if (!busy && !error && more) setPage(page + 1)
  }

  return <>
    <div className="map-group-head">
      <strong>直属成员</strong>
      {org.member_count > cols * 3 || keyword
        ? <Input size="small" allowClear prefix={<SearchOutlined />}
          placeholder="姓名或账号" aria-label={'搜索' + org.name + '成员'} value={keyword}
          onChange={e => { setKeyword(e.target.value); setPage(1) }} />
        : <small>{org.member_count} 人</small>}
    </div>
    <div className="member-list" ref={list} aria-label={org.name + '直属成员'}
      style={{ gridTemplateColumns: 'repeat(' + cols + ', minmax(0, 1fr))' }}
      onScroll={e => {
        const el = e.currentTarget
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 22) loadMore()
      }}>
      {members.map(m => {
        const inactive = m.status === 'inactive'
        const description = [m.real_name, m.username, ROLE_MAP[m.role] || m.role,
          inactive ? '已停用' : '在用'].join(' · ')
        return <button type="button" key={m.id} draggable
          className={'member-tag' + (inactive ? ' inactive' : '')}
          title={description + '。拖到其他组织或点击调动'} aria-label={'调动 ' + description}
          onClick={() => onMove({ source: org, member: m })}
          onDragStart={event => {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('text/plain', String(m.id))
            onDrag({ source: org, member: m })
          }}
          onDragEnd={() => onDrag()}>
          <span className="member-initial">{Array.from(m.real_name)[0]}</span>
          <span className="member-name"><b>{m.real_name}</b>
            <small>{ROLE_MAP[m.role] || m.role}{inactive && ' · 停用'}</small>
          </span>
          <HolderOutlined />
        </button>
      })}
      {busy ? <Spin size="small" /> : error
        ? <button className="member-more" onClick={() => setRetry(n => n + 1)}>加载失败，点击重试</button>
        : more ? <button className="member-more" onClick={loadMore}>加载更多（{members.length}/{total}）</button>
          : !members.length && <span className="member-empty">{keyword ? '未找到匹配成员' : '暂无直属成员'}</span>}
    </div>
  </>
}

export default function MemberTree({ tree, reload }: { tree: Org[]; reload: () => Promise<void> }) {
  const ids = useMemo(() => {
    function collect(list: Org[]): number[] {
      return list.flatMap(org => [org.id, ...collect(org.children || [])])
    }
    return collect(tree)
  }, [tree])
  const [opened, setOpened] = useState<number[]>(() => ids.length <= 6 ? ids : [])
  const [active, setActive] = useState<number>()
  const graph = useMemo(() => layout(tree, opened), [tree, opened])
  const [dragging, setDragging] = useState<Transfer>()
  const [over, setOver] = useState<number>()
  const [moving, setMoving] = useState<Transfer>()
  const [target, setTarget] = useState<number>()
  const [saving, setSaving] = useState(false)

  function drag(item?: Transfer) {
    setDragging(item)
    setOver(undefined)
  }

  function choose(item: Transfer, destination?: number) {
    setMoving(item)
    setTarget(destination)
  }

  const orgs = graph.nodes.map(node => node.org)
  const destination = orgs.find(org => org.id === target)

  async function transfer() {
    if (!moving || !destination || saving || destination.id === moving.source.id) return
    setSaving(true)
    try {
      await orgAPI.transfer(moving.source.id, moving.member.id, destination.id)
      message.success(moving.member.real_name + ' 已转入 ' + destination.name)
      setMoving(undefined)
      await reload()
    } catch (e) {
      message.error(e instanceof Error ? e.message : '调动失败，请刷新重试')
    } finally { setSaving(false) }
  }

  if (!tree.length) return <Empty description="暂无组织数据" />
  return <>
    <MapCanvas graph={graph} active={over ?? active} expanded={opened.length > 0}
      toggle={() => setOpened(opened.length ? [] : ids)}>
      {graph.nodes.map(({ org, box, group, tone }) => {
        const valid = dragging && dragging.source.id !== org.id
        const parent = !!org.children?.length
        const cols = parent ? 1 : Math.min(3, Math.max(1, org.member_count))
        const dropProps = {
          onDragOver: (e: React.DragEvent) => {
            if (!valid) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            setOver(org.id)
          },
          onDragLeave: (e: React.DragEvent) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(undefined)
          },
          onDrop: (e: React.DragEvent) => {
            e.preventDefault()
            if (valid) choose(dragging, org.id)
            drag()
          },
          onMouseEnter: () => setActive(org.id),
          onMouseLeave: () => setActive(undefined),
          'data-tone': tone,
          'data-over': over === org.id,
        }
        return <Fragment key={org.id}>
          <button className="org-target" {...dropProps} style={place(box)}
            title={org.name + ' · ' + org.org_code} aria-expanded={!!group}
            onClick={() => setOpened(keys => group ? keys.filter(k => k !== org.id) : [...keys, org.id])}>
            <span className="org-symbol">{org.org_type === 'party_committee' ? <BankOutlined /> : <ApartmentOutlined />}</span>
            <span className="org-info">
              <b>{org.name}</b>
              <small>{ORG_TYPE_MAP[org.org_type] || org.org_type} · {org.member_count} 人</small>
            </span>
            <span className="org-toggle">{group ? <MinusOutlined /> : <PlusOutlined />}</span>
            {org.parent_id != null && <i className="map-port left" />}
            {(parent || group) && <i className="map-port right" />}
            {parent && group && <i className="map-port bottom" />}
          </button>
          {group && <section className="map-group" {...dropProps} style={place(group)} aria-label={org.name + '成员'}>
            <i className={'map-port ' + (parent ? 'top' : 'left')} />
            <GroupMembers key={org.id + '-' + org.member_count} org={org} cols={cols} onDrag={drag} onMove={choose} />
          </section>}
        </Fragment>
      })}
    </MapCanvas>
    <Modal open={!!moving} title="确认调动成员" okText="确认调动" cancelText="取消"
      confirmLoading={saving} okButtonProps={{ disabled: !destination || destination.id === moving?.source.id }}
      onCancel={() => { if (!saving) setMoving(undefined) }} onOk={transfer}>
      {moving && <>
        <p>{moving.member.real_name}（{moving.member.username}）目前属于 {moving.source.name}（{moving.source.org_code}）。</p>
        <Select aria-label="目标组织" placeholder="选择目标组织" style={{ width: '100%' }}
          showSearch optionFilterProp="label" value={target} onChange={setTarget}
          options={orgs.filter(o => o.id !== moving.source.id).map(o => ({ value: o.id, label: o.name + ' · ' + o.org_code }))} />
        <p>调动保留成员角色和学习记录。{moving.member.role === 'branch_secretary' && '支部书记的管理范围将随组织变更。'}</p>
      </>}
    </Modal>
  </>
}
