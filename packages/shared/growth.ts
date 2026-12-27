import type { TaskStatus } from './index.js'

export const ranks = [
  { min: 0, name: '新成员' },
  { min: 1, name: '独立贡献者' },
  { min: 3, name: '可靠搭档' },
  { min: 8, name: '项目骨干' },
  { min: 20, name: '团队导师' },
] as const
export const honors = {
  maker: '首次交付',
  quality: '质量守护',
  delivery: '交付把关',
  versatile: '多面手',
  veteran: '十项里程碑',
} as const
export type Honor = keyof typeof honors
export interface Contributor {
  id: string
  name: string
  seatKey: string
  role: string
  retired: boolean
  count: number
  implementation: number
  tests: number
  reports: number
  honors: Honor[]
  rank: number
}
export interface Exhibit {
  id: string
  title: string
  owner: string
  sample: boolean
  acceptedAt: number
  revisionId: string
  patch: string | null
  report: string | null
  screenshots: { id: string; kind: string }[]
  passed: number
  files: number
}
export interface DigestItem {
  id: string | null
  title: string
  name: string
  status: TaskStatus | 'scheduled' | 'pending' | 'unknown'
  time: number
  priority: number
}
export interface Growth {
  today: number
  yesterday: DigestItem[]
  plan: DigestItem[]
  todo: DigestItem[]
  accepted: number
  samples: number
  members: Contributor[]
  exhibits: Exhibit[]
  total: number
  offset: number
}
export const exhibitLimit = 12
export const honorDetails: Record<Honor, string> = {
  maker: '实现一份通过验收的补丁',
  quality: '验证一份通过验收的补丁',
  delivery: '为一项已验收交付编写报告',
  versatile: '参与过实现、测试、报告三个环节',
  veteran: '参与十项已验收交付',
}
