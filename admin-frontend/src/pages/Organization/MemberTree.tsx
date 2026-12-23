import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Col, DatePicker, Empty, Form, Input, Modal, Radio, Row, Select, Spin, message } from 'antd'
import dayjs from 'dayjs'
import { ApartmentOutlined, BankOutlined, HolderOutlined, MinusOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons'
import { orgAPI, type Member } from '../../services/organization'
import { userAPI } from '../../services/user'
import { useAuthStore } from '../../stores/authStore'
import { ORG_TYPE_MAP, ROLE_MAP } from '../../utils/constants'
import { layout, MapCanvas, place, type Org } from './OrgMap'
import './members.css'

type Transfer = { source: Org; member: Member }
const pageSize = 60

function GroupMembers({ org, onDrag, onOpen, onAddSecretary, onContext, canDrag, cols }: {
  cols: number
  org: Org
  onDrag: (item?: Transfer) => void
  onOpen: (item: Transfer) => void
  onAddSecretary?: (org: Org) => void
  onContext?: (item: Transfer, e: React.MouseEvent) => void
  canDrag: boolean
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
      {onAddSecretary && (
        <button type="button" className="member-add" title={'为「' + org.name + '」创建支部书记账号'}
          onClick={() => onAddSecretary(org)}>＋书记账号</button>
      )}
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
        return <button type="button" key={m.id} draggable={canDrag}
          className={'member-tag' + (inactive ? ' inactive' : '')}
          title={description + (canDrag ? '。点击查看档案，拖到其他组织可调动' : '。点击查看档案')}
          aria-label={'查看档案 ' + description}
          onClick={() => onOpen({ source: org, member: m })}
          onContextMenu={e => { e.preventDefault(); e.stopPropagation(); onContext?.({ source: org, member: m }, e) }}
          onDragStart={event => {
            if (!canDrag) return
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

export default function MemberTree({ tree, reload, canManage = true, onEditOrg, onCreateChild, onDeleteOrg }: {
  tree: Org[]
  reload: () => Promise<void>
  canManage?: boolean
  onEditOrg?: (org: Org) => void
  onCreateChild?: (org: Org) => void
  onDeleteOrg?: (org: Org) => void
}) {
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
  const [editing, setEditing] = useState<Transfer>()
  const [profileLoading, setProfileLoading] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileForm] = Form.useForm()
  const [draggingOrg, setDraggingOrg] = useState<Org>()
  const [movingOrg, setMovingOrg] = useState<{ source: Org; target: Org }>()
  const [savingOrg, setSavingOrg] = useState(false)
  const [creatingFor, setCreatingFor] = useState<Org>()
  const [secretaryForm] = Form.useForm()
  const [savingSecretary, setSavingSecretary] = useState(false)
  const [duplicates, setDuplicates] = useState<any[]>([])
  const [reuseExisting, setReuseExisting] = useState(true)
  const authUser = useAuthStore((s) => s.user)
  const isSuperAdmin = authUser?.role === 'super_admin'
  const [ctx, setCtx] = useState<
    | { kind: 'org'; x: number; y: number; org: Org }
    | { kind: 'member'; x: number; y: number; org: Org; member: Member }
  >()

  useEffect(() => {
    if (!ctx) return
    const close = () => setCtx(undefined)
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Element && e.target.closest('.ctx-menu'))) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      }
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('scroll', onScroll, true)
    document.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [ctx])

  function toggleOrg(org: Org) {
    setOpened(keys => keys.includes(org.id) ? keys.filter(k => k !== org.id) : [...keys, org.id])
  }

  async function setMemberSecretary(m: Member) {
    try {
      await userAPI.update(m.id, { role: 'branch_secretary' })
      message.success(m.real_name + ' 已设为支部书记')
      await reload()
    } catch (e) { message.error(e instanceof Error ? e.message : '设置失败') }
  }

  async function toggleMemberStatus(m: Member) {
    const next = m.status === 'inactive' ? 'active' : 'inactive'
    try {
      await userAPI.update(m.id, { status: next })
      message.success(m.real_name + (next === 'active' ? ' 已启用' : ' 已停用'))
      await reload()
    } catch (e) { message.error(e instanceof Error ? e.message : '操作失败') }
  }

  async function resetMemberPassword(m: Member) {
    try {
      const res: any = await userAPI.resetPassword(m.id)
      Modal.success({
        title: '密码已重置',
        content: (res?.message || '密码已重置') + '（请转告 ' + m.real_name + ' 并提醒尽快修改）',
      })
    } catch (e) { message.error(e instanceof Error ? e.message : '重置失败') }
  }

  function removeMember(m: Member) {
    Modal.confirm({
      title: '确定删除成员「' + m.real_name + '」？',
      content: '将删除该账号及其学习记录、考试记录，删除后不可恢复。',
      okText: '删除', okButtonProps: { danger: true }, cancelText: '取消',
      onOk: async () => {
        try {
          await userAPI.delete(m.id)
          message.success('已删除 ' + m.real_name)
          await reload()
        } catch (e) { message.error(e instanceof Error ? e.message : '删除失败') }
      },
    })
  }

  function drag(item?: Transfer) {
    setDragging(item)
    setOver(undefined)
  }

  function choose(item: Transfer, destination?: number) {
    setMoving(item)
    setTarget(destination)
  }

  const orgs = graph.nodes.map(node => node.org)
  const blockedOrg = draggingOrg ? descendantsOf(draggingOrg) : new Set<number>()
  const destination = orgs.find(org => org.id === target)

  function descendantsOf(org: Org): Set<number> {
    const ids = new Set<number>()
    const walk = (o: Org) => (o.children || []).forEach(c => { ids.add(c.id); walk(c) })
    walk(org)
    return ids
  }

  async function openProfile(item: Transfer) {
    // 管理员账号（含超级管理员）不允许支部书记查看/编辑
    if (!canManage && (item.member.role === 'super_admin' || item.member.role === 'admin')) {
      message.warning('无权查看或编辑管理员账号')
      return
    }
    setEditing(item)
    setProfileLoading(true)
    profileForm.resetFields()
    try {
      const user: any = await userAPI.getById(item.member.id)
      profileForm.setFieldsValue({
        real_name: user.real_name,
        phone: user.phone || '',
        email: user.email || '',
        gender: user.gender,
        role: user.role,
        status: user.status,
        org_id: user.org_id,
        party_join_date: user.party_join_date ? dayjs(user.party_join_date) : null,
        remark: user.remark || '',
      })
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载成员档案失败')
      setEditing(undefined)
    } finally { setProfileLoading(false) }
  }

  async function findDuplicates(name: string): Promise<any[]> {
    const kw = (name || '').trim()
    if (!creatingFor || !kw) { setDuplicates([]); return [] }
    try {
      const res: any = await userAPI.getList({ keyword: kw, org_id: creatingFor.id, page: 1, page_size: 20 })
      const items = ((res?.items || []) as any[]).filter(
        (u: any) => (u.real_name || '').trim() === kw && u.role !== 'super_admin' && u.role !== 'admin'
      )
      setDuplicates(items)
      setReuseExisting(items.length > 0)
      if (items.length > 0 && items[0].phone && !secretaryForm.getFieldValue('phone')) {
        secretaryForm.setFieldsValue({ phone: items[0].phone })
      }
      return items
    } catch { return [] }
  }

  async function createSecretary() {
    if (!creatingFor || savingSecretary) return
    let values: any
    try { values = await secretaryForm.validateFields() } catch { return }
    setSavingSecretary(true)
    try {
      const name = (values.real_name || '').trim()
      let matches = duplicates
      let fresh = false
      if (!matches.length) { matches = await findDuplicates(name); fresh = true }
      const shouldReuse = matches.length > 0 && (fresh ? true : reuseExisting)
      const phone = (values.phone || '').trim() || (matches[0]?.phone || '')
      if (shouldReuse) {
        const target = matches[0]
        if (!phone) {
          message.warning('请填写手机号：复用原账号后，需要用手机号 + 密码登录管理后台')
          return
        }
        await userAPI.update(target.id, {
          role: 'branch_secretary',
          password: values.password,
          phone,
        })
        message.success('已将「' + target.real_name + '」设为支部书记：复用原账号，登录账号为手机号 ' + phone)
      } else {
        await userAPI.create({
          username: values.username.trim(),
          password: values.password,
          real_name: name,
          org_id: creatingFor.id,
          role: 'branch_secretary',
          phone: values.phone?.trim() || null,
        })
        message.success('已为「' + creatingFor.name + '」创建书记账号：' + name + '（' + values.username.trim() + '）')
      }
      setCreatingFor(undefined)
      secretaryForm.resetFields()
      setDuplicates([])
      setReuseExisting(true)
      await reload()
    } catch (e) {
      message.error(e instanceof Error ? e.message : '创建失败')
    } finally { setSavingSecretary(false) }
  }

  async function saveProfile() {
    if (!editing || savingProfile) return
    let values: any
    try { values = await profileForm.validateFields() } catch { return }
    setSavingProfile(true)
    try {
      const payload: any = {
        real_name: values.real_name,
        phone: values.phone?.trim() || null,
        email: values.email?.trim() || null,
        gender: values.gender,
        party_join_date: values.party_join_date ? values.party_join_date.format('YYYY-MM-DD') : null,
        remark: values.remark?.trim() || null,
      }
      // 只有管理员/超管能改角色、状态与所属组织
      if (canManage) {
        payload.role = values.role
        payload.status = values.status
        payload.org_id = values.org_id
      }
      await userAPI.update(editing.member.id, payload)
      message.success(editing.member.real_name + ' 的档案已保存')
      setEditing(undefined)
      await reload()
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败')
    } finally { setSavingProfile(false) }
  }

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
    <MapCanvas graph={graph} active={over ?? active} expanded={opened.length > 0} canManage={canManage}
      toggle={() => setOpened(opened.length ? [] : ids)}>
      {graph.nodes.map(({ org, box, group, tone }) => {
        const valid = canManage && !!dragging && dragging.source.id !== org.id
        const validOrg = canManage && !!draggingOrg && draggingOrg.id !== org.id && !blockedOrg.has(org.id)
        const parent = !!org.children?.length
        const cols = parent ? 1 : Math.min(3, Math.max(1, org.member_count))
        const dropProps = {
          onDragOver: (e: React.DragEvent) => {
            if (!valid && !validOrg) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            setOver(org.id)
          },
          onDragLeave: (e: React.DragEvent) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(undefined)
          },
          onDrop: (e: React.DragEvent) => {
            e.preventDefault()
            if (draggingOrg && validOrg) setMovingOrg({ source: draggingOrg, target: org })
            else if (dragging && valid) choose(dragging, org.id)
            drag()
            setDraggingOrg(undefined)
          },
          onMouseEnter: () => setActive(org.id),
          onMouseLeave: () => setActive(undefined),
          'data-tone': tone,
          'data-over': over === org.id,
        }
        return <Fragment key={org.id}>
          <button className="org-target" {...dropProps} style={place(box)} draggable={canManage}
            title={org.name + ' · ' + org.org_code + (canManage ? '。拖动到其他组织可调整上级' : '')}
            aria-expanded={!!group}
            onDragStart={e => {
              if (!canManage) return
              e.stopPropagation()
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', 'org:' + org.id)
              drag()
              setDraggingOrg(org)
            }}
            onDragEnd={() => { setDraggingOrg(undefined); setOver(undefined) }}
            onContextMenu={e => {
              e.preventDefault()
              e.stopPropagation()
              setCtx({ kind: 'org', x: e.clientX, y: e.clientY, org })
            }}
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
            <GroupMembers key={org.id + '-' + org.member_count} org={org} cols={cols} onDrag={drag}
              onOpen={openProfile} canDrag={canManage}
              onContext={(item, e) => {
                e.preventDefault()
                e.stopPropagation()
                setCtx({ kind: 'member', x: e.clientX, y: e.clientY, org: item.source, member: item.member })
              }}
              onAddSecretary={canManage ? (target: Org) => { secretaryForm.resetFields(); setDuplicates([]); setReuseExisting(true); setCreatingFor(target) } : undefined} />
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

    {/* 成员档案：点击成员卡片打开 */}
    <Modal open={!!editing} title="成员档案" width={640} okText="保存" cancelText="取消"
      confirmLoading={savingProfile} maskClosable={!savingProfile}
      onCancel={() => { if (!savingProfile) setEditing(undefined) }} onOk={saveProfile}>
      {editing && <>
        <div className="profile-head">
          <span className="member-initial big">{Array.from(editing.member.real_name)[0]}</span>
          <div>
            <b>{editing.member.real_name}</b>
            <small>账号：{editing.member.username} · 点击保存后生效，可在此修改所属组织</small>
          </div>
        </div>
        {profileLoading
          ? <div style={{ textAlign: 'center', padding: 28 }}><Spin /></div>
          : <Form form={profileForm} layout="vertical">
            <Row gutter={16}>
              <Col span={12}>
                <Form.Item name="real_name" label="姓名" rules={[{ required: true, message: '请输入姓名' }]}>
                  <Input maxLength={20} />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="phone" label="手机号" rules={[{ pattern: /^1[3-9]\d{9}$/, message: '请输入有效的手机号' }]}>
                  <Input maxLength={11} />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Item name="gender" label="性别">
                  <Select options={[{ value: 'male', label: '男' }, { value: 'female', label: '女' }]} />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="email" label="邮箱" rules={[{ type: 'email', message: '请输入有效的邮箱地址' }]}>
                  <Input maxLength={60} />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Item name="role" label="角色" rules={[{ required: true, message: '请选择角色' }]}>
                  <Select disabled={!canManage}>
                    {Object.entries(ROLE_MAP).map(([key, label]) => (
                      <Select.Option key={key} value={key}>{label}</Select.Option>
                    ))}
                  </Select>
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="status" label="状态">
                  <Select disabled={!canManage}>
                    <Select.Option value="active">正常</Select.Option>
                    <Select.Option value="inactive">停用</Select.Option>
                  </Select>
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Item name="org_id" label="所属组织" rules={[{ required: true, message: '请选择所属组织' }]}>
                  <Select showSearch optionFilterProp="label" placeholder="选择组织" disabled={!canManage}
                    options={orgs.map(o => ({ value: o.id, label: o.name + ' · ' + o.org_code }))} />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="party_join_date" label="入党时间">
                  <DatePicker style={{ width: '100%' }} />
                </Form.Item>
              </Col>
            </Row>
            <Form.Item name="remark" label="备注">
              <Input.TextArea rows={2} maxLength={200} showCount placeholder="可填写岗位、联系方式等" />
            </Form.Item>
          </Form>}
      </>}
    </Modal>

    {/* 确认调整组织：拖动组织卡片到另一个组织上 */}
    <Modal open={!!movingOrg} title="确认调整组织" okText="确认调整" cancelText="取消"
      confirmLoading={savingOrg}
      onCancel={() => { if (!savingOrg) setMovingOrg(undefined) }}
      onOk={async () => {
        if (!movingOrg || savingOrg) return
        setSavingOrg(true)
        try {
          await orgAPI.update(movingOrg.source.id, { parent_id: movingOrg.target.id })
          message.success('已将「' + movingOrg.source.name + '」调整到「' + movingOrg.target.name + '」之下')
          setMovingOrg(undefined)
          await reload()
        } catch (e) {
          message.error(e instanceof Error ? e.message : '调整失败')
        } finally { setSavingOrg(false) }
      }}>
      {movingOrg && <>
        <p>将「{movingOrg.source.name}」的上级组织由
          「{movingOrg.source.parent_id != null
            ? (orgs.find(o => o.id === movingOrg.source.parent_id)?.name || '原上级组织') : '无（顶级）'}」
          调整为「{movingOrg.target.name}」。</p>
        <p>组织下的成员和子组织会一起保留；支部书记的管理范围会随组织变更。</p>
      </>}
    </Modal>

    {/* 为组织创建支部书记账号：仅超管/管理员可见 */}
    <Modal open={!!creatingFor} title={creatingFor ? '为「' + creatingFor.name + '」创建书记账号' : '创建书记账号'}
      okText="创建账号" cancelText="取消" confirmLoading={savingSecretary}
      onCancel={() => { if (!savingSecretary) { setCreatingFor(undefined); secretaryForm.resetFields(); setDuplicates([]); setReuseExisting(true) } }}
      onOk={createSecretary}>
      {creatingFor && <>
        <p>账号角色为「支部书记」，所属组织为「{creatingFor.name}」；创建后可用该账号从管理后台的
          「支部书记入口」登录，管理范围限本组织（含下级）数据。</p>
        <Form form={secretaryForm} layout="vertical">
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="real_name" label="姓名" rules={[{ required: true, message: '请输入姓名' }]}>
                <Input maxLength={20} placeholder="例如：何尧军"
                  onBlur={e => { void findDuplicates(e.target.value) }} />
              </Form.Item>
            </Col>
            {!(duplicates.length > 0 && reuseExisting) && (
              <Col span={12}>
                <Form.Item name="username" label="登录账号" rules={[{ required: true, message: '请输入登录账号' }]}>
                  <Input maxLength={32} placeholder="例如：shuji_1" />
                </Form.Item>
              </Col>
            )}
          </Row>

          {duplicates.length > 0 && (
            <div className="secretary-dup">
              <div>
                该组织里已有同名成员：
                {duplicates.map(d => d.real_name + '（账号 ' + d.username + (d.phone ? '，手机 ' + d.phone : '') + '，' + (ROLE_MAP[d.role] || d.role) + '）').join('、')}
              </div>
              <Radio.Group value={reuseExisting} onChange={e => setReuseExisting(e.target.value)}>
                <Radio value={true}>复用原账号设为支部书记（推荐，不新建账号）</Radio>
                <Radio value={false}>仍然新建一个账号（会出现同名两个账号）</Radio>
              </Radio.Group>
              {reuseExisting && (
                <small>复用后：角色改为支部书记，保留微信端登录；管理后台用「手机号 + 下面的初始密码」登录。</small>
              )}
            </div>
          )}
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="password" label="初始密码" rules={[{ required: true, message: '请输入初始密码' }, { min: 6, message: '密码至少 6 位' }]}>
                <Input.Password maxLength={32} placeholder="至少 6 位，密码需自行修改" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="phone" label="手机号（可选）" rules={[{ pattern: /^1[3-9]\d{9}$/, message: '请输入有效的手机号' }]}>
                <Input maxLength={11} placeholder="可留空" />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </>}
    </Modal>

    {ctx && createPortal(
      <div
        className="ctx-menu"
        style={{
          left: `clamp(8px, ${ctx.x}px, 100vw - 176px)`,
          top: `clamp(8px, ${ctx.y}px, 100vh - 260px)`,
        }}
        onMouseDown={e => e.stopPropagation()}
        onContextMenu={e => e.preventDefault()}
      >
        {ctx.kind === 'org' ? (
          <>
            <button type="button" onClick={() => { toggleOrg(ctx.org); setCtx(undefined) }}>
              {opened.includes(ctx.org.id) ? '收起成员' : '展开成员'}
            </button>
            {canManage && (
              <>
                <button type="button" onClick={() => {
                  const o = ctx.org; setCtx(undefined)
                  secretaryForm.resetFields(); setDuplicates([]); setReuseExisting(true); setCreatingFor(o)
                }}>创建书记账号</button>
                {onCreateChild && (
                  <button type="button" onClick={() => { const o = ctx.org; setCtx(undefined); onCreateChild(o) }}>
                    新建下级组织
                  </button>
                )}
                {onEditOrg && (
                  <button type="button" onClick={() => { const o = ctx.org; setCtx(undefined); onEditOrg(o) }}>
                    编辑组织
                  </button>
                )}
                {onDeleteOrg && (
                  <button type="button" className="danger" onClick={() => { const o = ctx.org; setCtx(undefined); onDeleteOrg(o) }}>
                    删除组织
                  </button>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <button type="button" onClick={() => {
              const { org: o, member: m } = ctx; setCtx(undefined); void openProfile({ source: o, member: m })
            }}>查看 / 编辑档案</button>
            {canManage && (
              <>
                {ctx.member.role === 'member' && (
                  <button type="button" onClick={() => {
                    const m = ctx.member; setCtx(undefined); void setMemberSecretary(m)
                  }}>设为支部书记</button>
                )}
                {ctx.member.role !== 'super_admin' && (
                  <button type="button" onClick={() => {
                    const { org: o, member: m } = ctx; setCtx(undefined); choose({ source: o, member: m })
                  }}>调动到其他组织</button>
                )}
                {ctx.member.role !== 'super_admin' && (
                  <button type="button" onClick={() => {
                    const m = ctx.member; setCtx(undefined); void resetMemberPassword(m)
                  }}>重置密码</button>
                )}
                {ctx.member.role !== 'super_admin' && (
                  <button type="button" onClick={() => {
                    const m = ctx.member; setCtx(undefined); void toggleMemberStatus(m)
                  }}>{ctx.member.status === 'inactive' ? '启用账号' : '停用账号'}</button>
                )}
                {isSuperAdmin && ctx.member.role !== 'super_admin' && (
                  <button type="button" className="danger" onClick={() => {
                    const m = ctx.member; setCtx(undefined); removeMember(m)
                  }}>删除成员</button>
                )}
              </>
            )}
          </>
        )}
      </div>,
      document.body
    )}
  </>
}
