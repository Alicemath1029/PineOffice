import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, rmdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { freshFile, inside } from '../apps/server/checkout/io.js'
import { lockInstance } from '../apps/server/store/database.js'
import { ensure } from '../apps/server/store/index.js'
import { inspect, secureRestore, reviewArchivedExports } from './offline-check.js'
import { folder, guard, privateFile, reserve, syncFolder, tree, vacant } from './offline-files.js'

const usage = `node --import tsx scripts/offline-backup.ts
  keygen  <key>
  create  <data> <backup> <key>
  verify  <backup> <key>
  restore <data> <backup> <key>`
const invalid = '备份签名、目录或文件摘要不匹配。'
const hex = z.string().regex(/^[a-f0-9]{64}$/)
const manifest = z.strictObject({
  format: z.literal(1),
  origin: z.string(),
  created: z.int().positive(),
  version: z.int().min(11),
  projects: z.int().positive(),
  versions: z.int().nonnegative(),
  evidence: z.int().nonnegative(),
  files: z.int().positive(),
  bytes: z.int().positive(),
  digest: hex,
})
const sign = (key: Buffer, body: string) =>
  createHmac('sha256', key)
    .update('pine-office-offline-v1\n' + body)
    .digest()
const isolated = (data: string, archive: string, key: string) => {
  ensure(
    !inside(data, archive) && !inside(archive, data) && !inside(data, key) && !inside(archive, key),
    '工作室、备份和密钥必须分开存放。',
  )
}

async function create(data: string, archive: string, key: Buffer) {
  folder(data)
  ensure(
    data !== homedir() &&
      dirname(data) !== data &&
      lstatSync(join(data, 'studio.sqlite'), { throwIfNoEntry: false })?.isFile(),
    '请指定已有的独立工作室数据目录。',
  )
  vacant(archive)
  const lock = lockInstance(data)
  try {
    tree(data, data, 'preflight')
    const { evidence, reviewed, ...info } = await inspect(data)
    mkdirSync(archive, { mode: 0o700 })
    const payload = join(archive, 'payload')
    reserve(payload)
    const { hashes, ...record } = tree(data, data, 'studio', payload, reviewed)
    await reviewArchivedExports(data, payload)
    for (const item of evidence)
      ensure(hashes.get(item.path) === item.digest, '交付证据或预览截图缺失或已改变。')
    ensure(
      tree(data, data, 'studio', undefined, reviewed).digest === record.digest &&
        tree(payload, data, 'archive').digest === record.digest,
      invalid,
    )
    const body = JSON.stringify(
      manifest.parse({
        format: 1,
        origin: data,
        created: Date.now(),
        ...info,
        ...record,
        evidence: evidence.length,
      }),
    )
    // Write the sole completion record last. A killed process cannot leave
    // a partial archive with an authenticated manifest.
    await freshFile(
      join(archive, 'manifest.json'),
      JSON.stringify({ body, tag: sign(key, body).toString('hex') }),
    )
    syncFolder(archive)
    syncFolder(dirname(archive))
    return JSON.parse(body)
  } finally {
    lock.close()
  }
}

async function verify(archive: string, key: Buffer) {
  folder(archive)
  ensure(readdirSync(archive).sort().join('/') === 'manifest.json/payload', invalid)
  const bytes = await privateFile(join(archive, 'manifest.json'), 8192)
  const { body, tag } = z.strictObject({ body: z.string(), tag: hex }).parse(JSON.parse(bytes.toString()))
  ensure(timingSafeEqual(Buffer.from(tag, 'hex'), sign(key, body)), invalid)
  const info = manifest.parse(JSON.parse(body))
  const actual = tree(join(archive, 'payload'), info.origin, 'archive')
  ensure(
    actual.digest === info.digest && actual.files === info.files && actual.bytes === info.bytes,
    invalid,
  )
  return info
}

async function main([action, ...args]: string[]) {
  ensure(args.every(Boolean), usage)
  const paths = args.map((path) => resolve(path))
  if (action === 'keygen' && args.length === 1) {
    const [key] = paths
    vacant(key)
    await freshFile(key, randomBytes(32))
    syncFolder(dirname(key))
    return { action }
  }
  ensure(
    (action === 'verify' && args.length === 2) ||
      (['create', 'restore'].includes(action) && args.length === 3),
    usage,
  )
  const [archive, keyPath] = paths.slice(-2)
  const data = paths[0]
  if (action !== 'verify') isolated(data, archive, keyPath)
  ensure(!inside(archive, keyPath), '请将密钥保存在备份目录之外。')
  const key = await privateFile(keyPath, 32)
  ensure(key.length === 32, '需要独立的 32 字节密钥。')
  if (action === 'create') return { action, ...(await create(data, archive, key)) }
  const info = await verify(archive, key)
  isolated(info.origin, archive, keyPath)
  if (action === 'verify') return { action, ...info }
  ensure(data === info.origin, '工作室只能恢复到原绝对路径。')
  vacant(data)
  reserve(data)
  const copy = tree(join(archive, 'payload'), data, 'archive', data)
  ensure(copy.digest === info.digest && tree(data, data, 'restoring').digest === info.digest, invalid)
  const check = await inspect(data)
  ensure(
    check.version === info.version &&
      check.projects === info.projects &&
      check.versions === info.versions &&
      check.evidence.length === info.evidence,
    invalid,
  )
  const restoredVersion = secureRestore(data)
  syncFolder(data)
  rmdirSync(join(data, guard))
  syncFolder(data)
  return {
    action,
    ...info,
    restoredVersion,
    emergencyStopped: true,
    notice: '已启用紧急停止。请先核对备份后的预算用量、研发目标、改进策略与外部操作，再由所有者解除。',
  }
}

try {
  console.log(JSON.stringify(await main(process.argv.slice(2))))
} catch (error) {
  console.error(error instanceof Error ? error.message : invalid)
  process.exitCode = 1
}
