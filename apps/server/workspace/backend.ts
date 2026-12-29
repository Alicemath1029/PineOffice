import { Problem, type Store } from '../store/index.js'

export class VersionConflict extends Problem {
  constructor() {
    super('正式版本已变化，请基于最新版本重新验证。')
  }
}
export type ImportSource = (origin: string, destination: string) => Promise<void>
export type Source = { identity: string; base: string; dirty: boolean; fingerprint: string }
export type Checkpoint = { project: string; branch: string; commit: string }
export type Proof = { file: string; digest: string; checkpoint?: Checkpoint }
export type Candidate = {
  digest: string
  files: string[]
  patch: string
  checkpoint?: Checkpoint
  verifiedDir?: string
}

// Workspaces have a single owner (the run). A review/preview reads a pinned version,
// never the writer's mutable tree. Only the release service may advance main.
export interface WorkspaceBackend {
  readonly kind: 'git' | 'layerfs'
  readonly parallelWrites: boolean
  acceptsVersion(id: string): boolean
  // Filesystem-backed repositories may need an extra metadata overlap check.
  readonly pathIdentity: boolean
  assertOwned?(cwd: string): Promise<void>
  init(sample: string): Promise<void>
  identify(
    root: string,
    source?: ImportSource,
    guard?: () => void,
    beforeImport?: (project: string, digest: string) => void,
  ): Promise<string>
  inspect(root: string): Promise<Source>
  open(
    root: string,
    cwd: string,
    base: string,
    write: boolean,
    previous?: Proof,
    guard?: () => void,
  ): Promise<Omit<Source, 'identity'>>
  materialize(root: string, cwd: string, base: string, proof?: Proof): Promise<void>
  sample(cwd: string, fix: boolean): Promise<void>
  digest(cwd: string, base: string): Promise<string>
  saveIntegration?(cwd: string, digest: string, guard?: () => void): Promise<Checkpoint>
  seal(cwd: string, base: string, artifacts: string, guard?: () => void): Promise<Candidate>
  forget?(cwd: string): void
  release(cwd: string, verifiedDir?: string): Promise<void>
  lock(root: string, base: string): Promise<{ digest: string; count: number }>
  versions?: VersionStore
}
export interface VersionStore {
  publish(ref: Checkpoint, base: string): Promise<string>
  export(ref: Checkpoint, destination: string): Promise<void>
  head(project: string): Promise<string>
  hasProject?(project: string): Promise<boolean>
  // A read-only observation, independent of permission to delete the branch.
  detachedBranch?(ref: Checkpoint): Promise<{ id: string; commit: string } | null>
  // Only an unchanged, unmounted run branch may be retired. null means absent.
  unusedBranch?(ref: Checkpoint): Promise<string | null>
  removeBranch?(ref: Checkpoint, branchId: string, guard?: () => void): Promise<void>
}
export function checkpoint(s: Store, id: string): Checkpoint | undefined {
  if (s.version < 11) return
  return s.one<Checkpoint>(
    'SELECT project,branch,commit_id AS "commit" FROM revision_checkpoints WHERE revision_id=?',
    id,
  )
}
