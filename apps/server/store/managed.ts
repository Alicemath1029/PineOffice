import { lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const unsafe = '受管演练只能使用独立的新目录或原有演练数据。'
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
export const managedSchema = 13

export function restorePending(data: string) {
  const maintenance = join(data, 'maintenance')
  const parent = stat(maintenance)
  return !!parent && (!parent.isDirectory() || !!stat(join(maintenance, 'pending.json')))
}

// Never create even the lock file in an unrelated user-supplied directory.
export function preflightManaged(data: string) {
  if (!stat(join(data, '.pine-managed.json')) && readdirSync(data).length) throw new Error(unsafe)
}

// Check and claim the data directory while holding the same instance lock as
// normal startup, offline backup and maintenance. Interrupted claims remain
// visible, so ordinary startup cannot take over an unverified data directory.
export function checkInstance(data: string, managed: boolean) {
  const marker = join(data, '.pine-managed.json')
  const file = stat(marker)
  if (!managed) {
    if (file) throw new Error('该目录由独立升级演练使用，禁止普通服务或维护任务接管。')
    return
  }
  if (realpathSync(data) !== data || restorePending(data)) throw new Error(unsafe)
  const expected = JSON.stringify({ format: 1, data })
  if (!file) {
    if (readdirSync(data).some((name) => name !== 'instance.sqlite' && name !== 'instance.sqlite-journal'))
      throw new Error(unsafe)
    writeFileSync(marker, expected, { flag: 'wx', mode: 0o600, flush: true })
  } else if (
    !file.isFile() ||
    file.nlink !== 1 ||
    file.mode & 0o077 ||
    (process.getuid && file.uid !== process.getuid()) ||
    file.size !== Buffer.byteLength(expected) ||
    readFileSync(marker, 'utf8') !== expected ||
    !stat(join(data, 'studio.sqlite'))?.isFile() ||
    !stat(join(data, 'layerfs'))?.isDirectory()
  )
    throw new Error(unsafe)
}
