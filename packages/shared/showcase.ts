import type { TaskStatus } from './index.js'

// A version identifies one recorded run, including repeated checks of the
// same revision. File contents are only served by the existing evidence APIs.
export interface ShowcaseItem {
  id: string
  kind: 'preview' | 'code' | 'checks' | 'report' | 'answer'
  taskId: string
  title: string
  status: TaskStatus
  employeeId: string
  author: string
  createdAt: number
  revisionId: string | null
  runId: string
  artifactId: string | null
  thumbnailId: string | null
  generalDigest: string | null
  version: string
  current: boolean
  baseline: boolean
}

export interface ShowcaseSummary {
  count: number
  review: number
  version: number
  pinned: boolean
  display: ShowcaseItem | null
}

export interface ShowcasePage {
  summary: ShowcaseSummary
  groups: ShowcaseItem[][]
  offset: number
  pageSize: number
  nextOffset: number | null
}
