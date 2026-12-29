import * as git from '../checkout/index.js'
import { npmLock } from '../checkout/project-npm.js'
import type { WorkspaceBackend } from './backend.js'
import { managed } from '../checkout/git.js'

// Explicit compatibility adapter for 2.x installations and Git integrations.
export const gitBackend: WorkspaceBackend = {
  kind: 'git',
  parallelWrites: false,
  pathIdentity: true,
  acceptsVersion: (id) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id),
  init: git.createSample,
  async identify(root) {
    return (await git.inspectRepo(root)).identity
  },
  inspect: git.inspectRepo,
  async open(root, cwd, base, _write, previous) {
    const info = await git.checkout(root, cwd, base)
    if (previous) await git.restore(cwd, base, previous.file, previous.digest)
    return info
  },
  async materialize(root, cwd, base, proof) {
    await this.open(root, cwd, base, false, proof)
  },
  sample: git.applySample,
  digest: git.baselineDigest,
  seal: git.freeze,
  async release(cwd, verifiedDir) {
    if (verifiedDir) await git.cleanup((await managed(cwd)).root, verifiedDir)
  },
  lock: npmLock,
}
