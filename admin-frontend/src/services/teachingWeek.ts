import request from './request'

type Scope = {org_id?: number}
type Issue = { week_key:string; org_id:number | null; scope_name:string; as_of:string }
export type Priority = {
  focus:'learning' | 'tasks' | 'inactivity' | 'practice' | 'coverage' | 'empty'
  topic_id:string | null
  headline:string
  advice:string
  source:'local' | 'ai'
}
export type WeekSummary = Issue & Priority
type Counts = {done:number;total:number}
type StudyCounts = {participants:number;duration_seconds:number;completed:number}
type PracticeCounts = {participants:number;correct:number | null;attempts:number;limited:boolean}
type Named = {id:number; name:string}
export type WeekQuestion = {
  id:number; stem:string; version:string; wrong_option:string | null; wrong_count:number
  correct:number; attempts:number; difficulty:string; analysis:string | null
}
export type WeekTopic = PracticeCounts & {
  id:string; name:string; materials:{id:number;title:string}[]; questions:WeekQuestion[]
}
export type WeekReport = Issue & {
  priority:Priority; start:string; end:string; previous_start:string; previous_end:string
  members:number; organizations:Named[]
  learning:StudyCounts & {self_study:StudyCounts}
  tasks:Counts & {
    previous_done:number; previous_total:number; changed:boolean
    items:(Counts & {id:number;title:string;org_id:number|null;org_name:string;due_date:string|null})[]
  }
  inactivity:{
    since:string;eligible:number;count:number;items:(Named & {org_id:number|null;org_name:string})[]
  }
  practice:PracticeCounts & {topics:WeekTopic[]}
}

const url = '/admin/teaching-week'
export const weeklyOptionsPath = url + '/options'
export async function getWeeklyOrgs():Promise<Named[]> {
  const rows = await request.get<unknown,Named[]>(weeklyOptionsPath)
  if (!Array.isArray(rows) || !rows.every(row => Number.isInteger(row?.id) && typeof row.name === 'string'))
    throw Error('暂时无法核对授权组织')
  return rows
}

export async function getWeekSummary(params?:Scope, signal?:AbortSignal):Promise<WeekSummary> {
  const data = await request.get<unknown,WeekSummary>(url, {params,signal})
  if (!data?.week_key || typeof data.headline !== 'string' || (data.org_id ?? undefined) !== params?.org_id)
    throw Error('周报摘要不可用')
  return data
}

export async function getWeekDetail(org_id:number | undefined, interpret:boolean, signal:AbortSignal):Promise<WeekReport> {
  const config = {params:{org_id}, signal}
  const data:WeekReport = await (interpret
    ? request.post(url + '/interpret', null, config)
    : request.get(url + '/detail', config))
  if (!data?.week_key || !data.end || (data.org_id ?? undefined) !== org_id || !data.priority?.headline
      || !data.learning?.self_study || !Array.isArray(data.organizations) || !Array.isArray(data.tasks?.items)
      || !Array.isArray(data.inactivity?.items) || !Array.isArray(data.practice?.topics))
    throw Error('暂时无法核对周报范围或数据')
  return data
}
