import type { Employee, Lobby } from './index.js'
import type { Room } from './room.js'
import type { Appearance } from './staff.js'

export type LodgeActivity =
  | 'idle'
  | 'coding'
  | 'thinking'
  | 'testing'
  | 'reporting'
  | 'meeting'
  | 'queued'
  | 'waiting'
  | 'review'
  | 'error'
  | 'done'

/** Visible facts about a seat. No tool arguments, output or approval details. */
export interface LodgePerson extends Employee {
  appearance?: Appearance
  status: 'idle' | 'running' | 'waiting' | 'review' | 'error' | 'queued'
  activity: LodgeActivity
  label: string
  task: string
  taskId?: string
  runId?: string
  stopped?: boolean
  bug: boolean
  action?: 'change' | 'check' | 'read'
  actionAt?: number
}

export type LodgeRoom = Lobby['workspaces'][number] & {
  space?: import('./space.js').ProjectSpace
  room: Room
  meeting: string[]
  people: LodgePerson[]
}

export interface LodgeFeed {
  rooms: LodgeRoom[]
  now: number
}
