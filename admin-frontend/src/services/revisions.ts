import request from './request'

export interface Draft {
  stem: string
  options: { key: string; text: string }[]
  answer: string
  analysis: string
}
export interface Quiz {
  stem: string
  answer: '正确' | '错误'
  analysis: string
}
export interface Change {
  old_label: string
  new_label: string
  old_text: string
  new_text: string
  kind: string
  score: number
  diff?: { old: string; new: string }[]
}
export type Decision = 'approve' | 'pause' | 'reject' | 'resume' | 'dismiss'
export interface RelatedPaper {
  id: number
  title: string
  status: 'draft' | 'published' | 'archived'
  exams: {
    id: number
    title: string
    status: 'draft' | 'published' | 'ended'
    frozen: boolean
  }[]
}
export interface Review {
  id: number
  question_id: number
  change_index: number
  revision: number
  status: 'pending' | 'paused' | 'rejected' | 'approved' | 'active' | 'conflict' | 'dismissed'
  reason: string
  note: string
  question_type: string
  before: Draft
  proposal: Draft
  group: Quiz[]
  delayed: Quiz | null
  approved_by: number | null
  approved_at: string | null
  active_question_id: number | null
  published: boolean
  stats: {
    assigned: number; completed: number; passed: number; retested: number
    retained: number; paraphrase: number; condition: number
  }
  papers: RelatedPaper[]
  paper_count: number
  answer_count: number
  history: { action: string; actor: string; at: string; note: string }[]
}
export interface RevisionInput {
  title: string
  source: string
  effective_date: string
  content_id?: number | null
  old_text: string
  new_text: string
}
export interface RevisionSummary extends Omit<RevisionInput, 'old_text' | 'new_text'> {
  id: number
  confirmed: boolean
  created_at: string
  change_count: number
  review_count: number
  pending_count: number
}
export interface Revision extends RevisionSummary {
  old_text: string
  new_text: string
  method: string
  changes: Change[]
  reviews: Review[]
}
export type Proposal = Pick<Review, 'proposal' | 'group' | 'delayed'>
export type Audience = 'affected' | 'all'

const base = '/policy-revisions'
const reviewPath = (id: number, item: Review) => `${base}/${id}/reviews/${item.id}`
export const revisions = {
  list: (): Promise<RevisionSummary[]> => request.get(base + '/'),
  detail: (id: number): Promise<Revision> => request.get(`${base}/${id}`),
  preview: (data: RevisionInput): Promise<Revision> => request.post(base + '/', data, { timeout: 120000 }),
  confirm: (id: number): Promise<Revision> => request.post(`${base}/${id}/confirm`, { confirmed: true }),
  associate: (id: number, question_id: number, change_index: number): Promise<Revision> =>
    request.post(`${base}/${id}/reviews`, { question_id, change_index }),
  save: (id: number, item: Review, draft: Proposal): Promise<Revision> =>
    request.put(reviewPath(id, item), { ...draft, revision: item.revision }),
  decide: (id: number, item: Review, action: Decision, note: string): Promise<Revision> =>
    request.post(reviewPath(id, item) + '/decision', { revision: item.revision, action, note, confirmed: true }),
  publish: (id: number, item: Review, audience: Audience): Promise<Revision> =>
    request.post(reviewPath(id, item) + '/publish', { revision: item.revision, audience, confirmed: true }),
}
