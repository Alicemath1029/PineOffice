import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { directoryStamp, fixedFile, validateName } from '../apps/server/checkout/io.js'
import { ensure, sha } from '../apps/server/store/index.js'

const unsafe = '路径、权限、链接或挂载状态不安全，请核对后再试。'
const changed = '文件在备份期间发生变化。请停止写入后再试。'
const owned = (uid: number) => !process.getuid || uid === process.getuid()
const buffer = Buffer.alloc(256 * 1024)

export function folder(path: string, privateMode = true) {
  const info = lstatSync(path)
  ensure(
    info.isDirectory() &&
      owned(info.uid) &&
      !(info.mode & (privateMode ? 0o077 : 0o022)) &&
      realpathSync.native(path) === path,
    unsafe,
  )
  return info
}

export function vacant(path: string) {
  folder(dirname(path), false)
  ensure(!lstatSync(path, { throwIfNoEntry: false }), '目标已经存在，请保留现场并使用空缺路径。')
}

export async function privateFile(path: string, limit: number) {
  const info = lstatSync(path)
  ensure(
    info.isFile() &&
      owned(info.uid) &&
      !(info.mode & 0o7077) &&
      info.nlink === 1 &&
      realpathSync.native(path) === path,
    unsafe,
  )
  return fixedFile(path, limit)
}

export function syncFolder(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

// lockInstance requires a regular file. An interrupted or unverified copy must
// never become a usable studio, even if a later process tries to open it.
export const guard = 'instance.sqlite'
export function reserve(path: string) {
  mkdirSync(path, { mode: 0o700 })
  mkdirSync(join(path, guard), { mode: 0o700 })
  syncFolder(path)
  syncFolder(dirname(path))
}

function hashFile(path: string, target: string | undefined, mode: number) {
  const source = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let out: number | undefined
  try {
    const before = fstatSync(source, { bigint: true })
    ensure(before.isFile() && before.nlink === 1n && owned(Number(before.uid)), unsafe)
    if (target) out = openSync(target, 'wx', 0o600)
    const hash = createHash('sha256')
    let position = 0
    while (position < before.size) {
      const count = readSync(source, buffer, 0, buffer.length, position)
      ensure(count > 0, changed)
      const chunk = buffer.subarray(0, count)
      hash.update(chunk)
      if (out !== undefined) writeFileSync(out, chunk)
      position += count
    }
    const after = fstatSync(source, { bigint: true })
    ensure(BigInt(position) === before.size && before.ctimeNs === after.ctimeNs, changed)
    if (out !== undefined) {
      fchmodSync(out, mode)
      fsyncSync(out)
    }
    return hash.digest('hex')
  } finally {
    closeSync(source)
    if (out !== undefined) closeSync(out)
  }
}

// LayerFS 2.0.1 leaves one internal absolute link after a normal host unmount.
// Encode it as a regular text file. Never follow or reproduce an arbitrary link.
const workspaceLink =
  /^layerfs\/home\/machine\/(macos|linux)-host\/run\/layerfs-[a-f0-9]{16}-host\/workspaces$/
// Short LayerFS homes can host the worker's Unix sockets. These endpoints
// hold no data. Never connect to them, copy them, or accept them in archives.
const workerSocket = /^layerfs\/home\/machine\/(macos|linux)-host\/(worker\.ctl|worker\.sock|writes\.sock)$/
type Source = 'preflight' | 'studio' | 'archive' | 'restoring'
export function tree(
  root: string,
  origin: string,
  source: Source,
  target?: string,
  reviewed?: ReadonlyMap<string, string>,
) {
  const { dev } = folder(root)
  const lock = join(root, guard)
  if (source === 'studio' || source === 'preflight') {
    const info = lstatSync(lock)
    ensure(info.isFile() && info.nlink === 1 && realpathSync.native(lock) === lock, unsafe)
  } else {
    folder(lock)
    ensure(!readdirSync(lock).length, unsafe)
  }
  const digest = createHash('sha256')
  const hashes = new Map<string, string>()
  let bytes = 0
  const destination = join(origin, 'layerfs/home/sandbox/host/workspaces')
  function walk(sub: string, mode = 0o700) {
    const dir = join(root, sub)
    const names = readdirSync(dir).sort()
    // Never descend into an abandoned worktree or a potential mount point.
    const copies = /^copies\/[^/]+$/.test(sub)
    if (
      (copies && source !== 'preflight' && source !== 'studio') ||
      sub === 'layerfs/home/sandbox/host/workspaces'
    )
      ensure(!names.length, '仍有工作区或未保存的文件，请先核对挂载。')
    for (const name of names) {
      const key = join(sub, name)
      validateName(key)
      const path = join(root, key)
      const info = lstatSync(path)
      ensure(info.dev === dev && owned(info.uid), unsafe)
      // Closing a plain fd on the SQLite lock file could release our lock.
      if (key === guard) continue
      const out = target ? join(target, key) : undefined
      if (workspaceLink.test(key) && source !== 'archive') {
        ensure(info.isSymbolicLink() && info.nlink === 1 && readlinkSync(path) === destination, unsafe)
        if (out) writeFileSync(out, destination, { flag: 'wx', mode: 0o600, flush: true })
        digest.update(JSON.stringify([key, 'link', destination]))
        continue
      }
      ensure(!info.isSymbolicLink() && realpathSync.native(path) === path, unsafe)
      if (copies) {
        // A lost unmount acknowledgement can leave an empty host directory.
        // Only omit the exact empty directory covered by a closure receipt.
        // Preflight checks the filesystem before we may open the database.
        ensure(info.isDirectory() && !readdirSync(path).length, '仍有工作区或未保存的文件，请先核对挂载。')
        if (source !== 'preflight')
          ensure(
            reviewed?.get(key) === directoryStamp(lstatSync(path, { bigint: true })),
            '工作区未经核对或目录已变化。',
          )
        continue
      }
      if (workerSocket.test(key)) {
        ensure(
          (source === 'studio' || source === 'preflight') &&
            info.isSocket() &&
            info.nlink === 1 &&
            !(info.mode & 0o7077),
          unsafe,
        )
        continue
      }
      if (info.isDirectory()) {
        ensure(!workspaceLink.test(key) && !(info.mode & 0o6000), unsafe)
        const permissions = info.mode & 0o1777
        digest.update(JSON.stringify([key, 'dir', permissions]))
        if (out) mkdirSync(out, { mode: 0o700 })
        walk(key, permissions)
        continue
      }
      ensure(info.isFile() && info.nlink === 1 && !(info.mode & 0o7000), unsafe)
      if (source === 'preflight') continue
      if (workspaceLink.test(key)) {
        ensure((info.mode & 0o777) === 0o600 && hashFile(path, undefined, 0) === sha(destination), unsafe)
        if (out) symlinkSync(destination, out)
        digest.update(JSON.stringify([key, 'link', destination]))
        continue
      }
      const permissions = info.mode & 0o777
      const hash = hashFile(path, out, permissions)
      hashes.set(key, hash)
      bytes += info.size
      digest.update(JSON.stringify([key, permissions, info.size, hash]))
    }
    if (target) {
      // The host runtime specifically requires 0755 and sticky 1777 directories.
      chmodSync(join(target, sub), mode)
      syncFolder(join(target, sub))
    }
  }
  walk('')
  return { digest: digest.digest('hex'), files: hashes.size, bytes, hashes }
}
