import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fixedFile, MiB } from './io.js'

export class NpmCacheError extends Error {}

type Entry = Record<string, unknown>
const object = (item: unknown): item is Entry => !!item && typeof item === 'object' && !Array.isArray(item)
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const maxLock = 2 * MiB
const unsupported = () =>
  new NpmCacheError('请使用 npm v2 或 v3 锁文件，仅支持 npm 官方源中带 SHA-512 的固定版本包。')
const safeName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const safeVersion = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/

// Determine the entire allowlist before touching the cache. Repository paths,
// registry URLs and package names never participate in a local path lookup.
function tarballs(bytes: Buffer) {
  if (bytes.length > maxLock) throw unsupported()
  let lock: unknown
  try {
    lock = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw unsupported()
  }
  if (
    !object(lock) ||
    (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) ||
    !object(lock.packages) ||
    !object(lock.packages[''])
  )
    throw unsupported()
  const allowed = new Map<string, string>()
  for (const [location, item] of Object.entries(lock.packages)) {
    if (!location) continue
    if (
      !location.startsWith('node_modules/') ||
      location.length > 1024 ||
      !object(item) ||
      item.link ||
      item.inBundle
    )
      throw unsupported()
    const names = location.slice('node_modules/'.length).split('/node_modules/')
    if (!names.every((n) => n.length <= 214 && safeName.test(n))) throw unsupported()
    const name = names[names.length - 1]
    const version = item.version
    if (
      (item.name !== undefined && item.name !== name) ||
      typeof version !== 'string' ||
      version.length > 128 ||
      !safeVersion.test(version) ||
      item.resolved !==
        'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz' ||
      typeof item.integrity !== 'string' ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity)
    )
      throw unsupported()
    const hash = Buffer.from(item.integrity.slice(7), 'base64')
    if (hash.length !== 64 || 'sha512-' + hash.toString('base64') !== item.integrity) throw unsupported()
    allowed.set(hash.toString('hex'), name + '@' + version)
    if (allowed.size > 512) throw new NpmCacheError('缓存模式最多允许 512 个不同的依赖包。')
  }
  if (!allowed.size) throw new NpmCacheError('锁文件没有外部依赖，无需授权 npm 缓存。')
  return allowed
}

// Bind only the committed blob. No working-tree contents, user cache, npm
// configuration or repository-controlled command is consulted for consent.
export async function npmLock(root: string, base: string) {
  const { git, assertHash } = await import('./git-cli.js')
  assertHash(base)
  const bytes = await git(root, ['cat-file', 'blob', base + ':package-lock.json'], {}, maxLock).catch(
    () => {
      throw new NpmCacheError('请在根目录提交不超过 2 MiB 的 package-lock.json。')
    },
  )
  return lockInfo(bytes)
}
export function lockInfo(bytes: Buffer) {
  return { digest: digest(bytes), count: tarballs(bytes).size }
}

export async function readNpmCache(bytes: Buffer, pinned: string, cacheRoot = join(homedir(), '.npm')) {
  if (digest(bytes) !== pinned)
    throw new NpmCacheError('锁文件与授权版本不同，已停止读取本机缓存。请核对依赖并重新授权。')
  const allowed = tarballs(bytes)
  const payload: Array<[string, string]> = []
  let total = 0
  const deadline = Date.now() + 15_000
  for (const [hash, name] of allowed) {
    if (Date.now() > deadline) throw new NpmCacheError('读取 npm 缓存超时，请检查本机文件。')
    const file = join(
      cacheRoot,
      '_cacache',
      'content-v2',
      'sha512',
      hash.slice(0, 2),
      hash.slice(2, 4),
      hash.slice(4),
    )
    let data: Buffer
    try {
      if ((await realpath(file)) !== file) throw new Error()
      data = await fixedFile(file, 16 * MiB)
    } catch {
      throw new NpmCacheError(
        '无法读取 ' + name + '，请检查本机 npm 缓存是否完整。只接受无链接且不超过 16 MiB 的单包，未联网。',
      )
    }
    if (
      data[0] !== 0x1f ||
      data[1] !== 0x8b ||
      data[2] !== 8 ||
      createHash('sha512').update(data).digest('hex') !== hash
    )
      throw new NpmCacheError('缓存包 ' + name + ' 未通过格式或 SHA-512 完整性校验。')
    if ((total += data.length) > 32 * MiB)
      throw new NpmCacheError('缓存包合计超过 32 MiB，请缩小项目范围。')
    payload.push([hash, data.toString('base64')])
  }
  return payload
}
