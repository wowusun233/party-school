/**
 * 登录身份入口配置
 *
 * 单一事实来源：登录页、路由、退出登录跳转都读这里。
 *
 *  入口只用于「界面分流 + 登录后校验」，不构成任何权限约束。
 *    真实角色由后端在 /auth/login 返回，前端拿它对入口做校验，
 *    不匹配则拒绝登录，保证入口标签始终可信。
 */

export type LoginEntryKey = 'admin' | 'secretary'

export interface LoginEntry {
  /** 路由片段，对应 /login/:key */
  key: LoginEntryKey
  /** 卡片标题 */
  title: string
  /** 卡片说明 */
  desc: string
  /** 允许通过该入口的角色（后端返回值） */
  roles: string[]
  /** 表单页标题 */
  formTitle: string
  /** 表单页说明 */
  formDesc: string
  /** 登录按钮文案 */
  buttonText: string
  /** 表单页底部提示 */
  footnote: string
  /** 入口被拒时的提示语 */
  deniedHint: string
}

export const LOGIN_ENTRIES: LoginEntry[] = [
  {
    key: 'admin',
    title: '管理员入口',
    desc: '适用于系统管理、组织维护、内容与题库管理的账号。',
    roles: ['super_admin', 'admin'],
    formTitle: '管理员登录',
    formDesc: '请使用管理员账号登录',
    buttonText: '登 录',
    footnote: '遇到账号问题请联系组织部信息科',
    deniedHint: '该账号不是管理员，请从「支部书记入口」登录。',
  },
  {
    key: 'secretary',
    title: '支部书记入口',
    desc: '适用于查看本支部学习进度、人员情况与考试结果的账号。',
    roles: ['branch_secretary'],
    formTitle: '支部书记登录',
    formDesc: '请使用支部书记账号登录',
    buttonText: '登 录',
    footnote: '只能查看本支部数据，如需更多权限请联系管理员',
    deniedHint: '该账号不是支部书记，请从「管理员入口」登录。',
  },
]

export const DEFAULT_LOGIN_ENTRY = LOGIN_ENTRIES[0]

export function findLoginEntry(key?: string): LoginEntry | undefined {
  return LOGIN_ENTRIES.find((e) => e.key === key)
}

/** 登录成功后，按真实角色决定回退到哪个入口 */
export function entryKeyForRole(role?: string): LoginEntryKey {
  const hit = LOGIN_ENTRIES.find((e) => role && e.roles.includes(role))
  return hit?.key ?? DEFAULT_LOGIN_ENTRY.key
}
