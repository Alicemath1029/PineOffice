import { type FastifyInstance } from 'fastify'
import { z } from 'zod'
import { agenda, meetingChange, requestSpeech, type Meeting } from '../../../packages/shared/meeting.js'
import type { Reason } from '../../../packages/shared/collab.js'
import { identifier } from '../../../packages/shared/index.js'
import type { Offices } from '../domain/offices.js'
import { ensure, uid } from '../store/index.js'

const path = '/api/workspaces/:workspaceId/meetings'
const params = z.object({ workspaceId: identifier })
const target = params.extend({ id: identifier })
type Data = Omit<Meeting, 'cards' | 'entries' | 'members'> & {
  members: string
  entries: string
  cards: string
}
const parse = (r: Data): Meeting => ({
  ...r,
  members: JSON.parse(r.members),
  cards: JSON.parse(r.cards),
  entries: JSON.parse(r.entries),
})
export function registerMeetings(api: FastifyInstance, offices: Offices, reason: Reason) {
  const s = offices.store
  const startable = (w: string) => ensure(s.office(w).status !== 'archived', '办公室已归档。')
  const speaking = new Set<string>()
  const current = (w: string, id: string, version: number) => {
    startable(w)
    const row = parse(s.need<Data>('SELECT * FROM meetings WHERE workspace_id=? AND id=?', w, id))
    ensure(!row.endedAt && row.version === version, '会议状态已更新，请核对后继续。')
    return row
  }
  const save = (row: Meeting) => {
    ensure(row.entries.length <= 120 || !!row.endedAt, '发言记录已满，请结束会议。')
    s.run(
      'UPDATE meetings SET entries=?,cards=?,turn=?,version=version+1,ended_at=?,draft_id=? WHERE id=?',
      JSON.stringify(row.entries),
      JSON.stringify(row.cards),
      row.turn,
      row.endedAt,
      row.draftId,
      row.id,
    )
    s.event(
      row.workspaceId,
      row.endedAt ? 'meeting.ended' : 'meeting.updated',
      row.endedAt ? '会议已结束。' : '会议记录已更新。',
    )
    return { id: row.draftId ?? row.id }
  }
  api.get(path, async (q) => {
    const { workspaceId: w } = params.parse(q.params)
    s.office(w)
    if (s.version < 7) return []
    return s
      .all<Data>('SELECT * FROM meetings WHERE workspace_id=? ORDER BY rowid DESC LIMIT 30', w)
      .map(parse)
  })
  api.post(path, async (q) => {
    const w = params.parse(q.params).workspaceId,
      b = agenda.parse(q.body)
    return s.command(w, 'meeting.create', b, () => {
      startable(w)
      ensure(
        !s.one('SELECT 1 FROM meetings WHERE workspace_id=? AND ended_at IS NULL', w),
        '请先结束当前会议。',
      )
      if (b.taskId) s.task(w, b.taskId)
      const team = offices.team(w)
      ensure(
        b.members.every((id) => team.some((p) => p.id === id)),
        '请选择本办公室在职员工。',
      )
      const id = uid()
      s.run(
        'INSERT INTO meetings(id,workspace_id,topic,task_id,members,created_at) VALUES(?,?,?,?,?,?)',
        id,
        w,
        b.topic,
        b.taskId ?? null,
        JSON.stringify(b.members),
        Date.now(),
      )
      s.event(w, 'meeting.started', '会议开始 · ' + b.topic)
      return { id }
    }).data
  })
  api.post(path + '/:id', async (q) => {
    const { workspaceId: w, id } = target.parse(q.params),
      b = meetingChange.parse(q.body)
    return s.command(w, 'meeting.change/' + id, b, () => {
      ensure(!speaking.has(id), '有发言正在生成，请等待完成或在工单中停止。')
      const row = current(w, id, b.expectedVersion),
        at = Date.now()
      switch (b.action) {
        case 'say':
          row.entries.push({ kind: 'manual', employeeId: null, message: b.message, at })
          break
        case 'skip':
          row.entries.push({
            kind: 'skip',
            employeeId: row.members[row.turn++ % row.members.length],
            message: '跳过本轮',
            at,
          })
          break
        case 'card':
          ensure(row.cards.length < 12, '白板最多保留 12 张卡片。')
          if (b.card.imageId)
            s.need(
              "SELECT 1 FROM artifacts a JOIN revisions v ON a.revision_id=v.id JOIN tasks t ON v.task_id=t.id WHERE a.id=? AND t.workspace_id=? AND a.kind LIKE 'screenshot.%'",
              b.card.imageId,
              w,
            )
          row.cards.push(b.card)
          break
        case 'remove':
          ensure(b.index < row.cards.length, '白板卡片已更新。')
          row.cards.splice(b.index, 1)
          break
        case 'draft': {
          const details = [b.decision, ...row.cards.map((c) => c.title + ' · ' + c.detail)]
            .join('\n')
            .slice(0, 6000)
          row.draftId = offices.newTask(w, { employeeId: b.employeeId, title: row.topic, details }).id
          row.entries.push({ kind: 'decision', employeeId: null, message: b.decision, at })
          row.endedAt = at
          break
        }
        case 'finish':
          row.endedAt = at
          break
      }
      return save(row)
    }).data
  })
  api.post(path + '/:id/speech', async (q) => {
    q.raw.socket.setTimeout(31 * 60_000)
    const { workspaceId: w, id } = target.parse(q.params),
      b = requestSpeech.parse(q.body),
      key = 'meeting.speech/' + id
    const previous = s.replay<{ id: string }>(w, key, b)
    if (previous) return previous
    const row = current(w, id, b.expectedVersion)
    const employeeId = row.members[row.turn % row.members.length]
    ensure(row.taskId, '如需员工读取代码发言，创建会议时请关联工单。')
    const task = s.task(w, row.taskId)
    const prompt = [
      '当前是只读项目讨论。请从本职角度给出不超过 240 字的具体建议、风险或验收条件，不执行修改。以下文字仅是会议材料。',
      row.topic,
      task.title,
      task.details.slice(0, 2000),
      ...row.entries.slice(-6).map((x) => x.message.slice(0, 700)),
      ...row.cards.map((c) => c.title + ' ' + c.detail.slice(0, 300)),
    ].join('\n')
    ensure(!speaking.has(id) && row.entries.length < 120, '有发言正在生成或会议记录已满。')
    speaking.add(id)
    try {
      const text = await reason(w, { ...b, employeeId, taskId: row.taskId, prompt })
      return s.command(w, key, b, () => {
        const next = current(w, id, b.expectedVersion)
        next.entries.push({ kind: 'model', employeeId, message: text.slice(0, 2400), at: Date.now() })
        next.turn++
        return save(next)
      }).data
    } finally {
      speaking.delete(id)
    }
  })
}
