import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, dirname } from 'node:path'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { identifier } from '../../../packages/shared/index.js'
import {
  cleanBranch,
  closeWorkspace,
  closeImport,
  decideRelease,
  newProject,
  publishVersion,
  preserveExport,
} from '../../../packages/shared/versions.js'
import { confirmMissingImport, pendingImports } from '../domain/project-import.js'
import { Releases } from '../domain/releases.js'
import { WorkspaceRecovery } from '../domain/workspace-recovery.js'
import type { Offices } from '../domain/offices.js'
import type { Scheduler } from '../domain/scheduler.js'

const path = '/api/workspaces/:workspaceId/versions'
const scope = z.object({ workspaceId: identifier })
const item = scope.extend({ id: z.uuid() })
export function registerVersions(api: FastifyInstance, offices: Offices, queue: Scheduler, remote = false) {
  if (!offices.backend.versions || offices.store.version < 11) return
  const releases = new Releases(offices, queue.vault, offices.backend.versions)
  api.get(path, async (q) => {
    const { workspaceId } = scope.parse(q.params)
    const state = releases.list(workspaceId)
    if (remote) delete state.recovered
    else if (offices.store.version >= 12) {
      const imports = pendingImports(offices.store.db, workspaceId)
      if (imports.length) state.imports = imports
      const copies = queue.exports.list(workspaceId)
      if (copies.pending.length || copies.closed.length) state.exports = copies
    }
    return state
  })
  api.post(path + '/create', async (q) =>
    offices.newProject(scope.parse(q.params).workspaceId, newProject.parse(q.body)),
  )
  api.post(path + '/publish', async (q) =>
    releases.publish(scope.parse(q.params).workspaceId, publishVersion.parse(q.body)),
  )
  api.post(path + '/:id/reconcile', async (q) => {
    const { workspaceId, id } = item.parse(q.params)
    return releases.reconcile(workspaceId, id)
  })
  if (offices.store.version >= 12) {
    api.post(path + '/workspaces/imports/close', async (q) =>
      confirmMissingImport(offices, scope.parse(q.params).workspaceId, closeImport.parse(q.body)),
    )
    const grantWrite = newProject
      .omit({ name: true })
      .extend({ rootId: identifier, confirmed: z.literal(true) })
    api.post(path + '/workspaces/grant-write', async (q) =>
      offices.grantWrite(scope.parse(q.params).workspaceId, grantWrite.parse(q.body)),
    )
    api.post(path + '/workspaces/exports/:id/preview', async (q) => {
      const { workspaceId, id } = item.parse(q.params)
      z.strictObject({}).parse(q.body)
      return queue.exports.preview(workspaceId, id)
    })
    api.post(path + '/workspaces/exports/preserve', async (q) =>
      queue.exports.preserve(scope.parse(q.params).workspaceId, preserveExport.parse(q.body)),
    )
    const recovery = new WorkspaceRecovery(offices, offices.backend.versions)
    api.post(path + '/workspaces/:id/preview', async (q) => {
      const { workspaceId, id } = item.parse(q.params)
      z.strictObject({}).parse(q.body)
      return recovery.preview(workspaceId, id)
    })
    api.post(path + '/workspaces/close', async (q) =>
      recovery.close(scope.parse(q.params).workspaceId, closeWorkspace.parse(q.body)),
    )
    api.post(path + '/:id/decision-preview', async (q) => {
      const { workspaceId, id } = item.parse(q.params)
      z.strictObject({}).parse(q.body)
      return releases.previewDecision(workspaceId, id)
    })
    api.post(path + '/decide', async (q) =>
      releases.decide(scope.parse(q.params).workspaceId, decideRelease.parse(q.body)),
    )
    api.post(path + '/branches/:id/preview', async (q) => {
      const { workspaceId, id } = item.parse(q.params)
      z.strictObject({}).parse(q.body)
      return releases.branches.preview(workspaceId, id)
    })
    api.post(path + '/branches/clean', async (q) =>
      releases.branches.clean(scope.parse(q.params).workspaceId, cleanBranch.parse(q.body)),
    )
    api.post(path + '/branches/:id/reconcile', async (q) => {
      const { workspaceId, id } = item.parse(q.params)
      z.strictObject({ settled: z.literal(true) }).parse(q.body)
      return releases.branches.reconcile(workspaceId, id)
    })
  }
  api.get(path + '/:id/download', async (q, res) => {
    const { workspaceId, id } = item.parse(q.params)
    await releases.download(workspaceId, id, async (cwd) => {
      const file = join(dirname(cwd), 'source.tar.gz')
      await promisify(execFile)('/usr/bin/tar', ['-czf', file, '-C', cwd, '.'], {
        cwd: dirname(cwd),
        env: { PATH: '/usr/bin:/bin', COPYFILE_DISABLE: '1' },
        timeout: 120000,
        maxBuffer: 32768,
      })
      res.hijack()
      res.raw.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Disposition': 'attachment; filename="pine-' + id + '.tar.gz"',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      })
      await pipeline(createReadStream(file), res.raw)
    })
  })
}
