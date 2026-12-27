import { createAdapter } from './adapter.js'
import { runtime } from './session.js'
export type { CodexOptions, CodexRun, CodexResult } from './adapter.js'
export type { ApprovalRequest } from './approvals.js'

export const { startCodex, inspectTurn } = createAdapter(runtime)
