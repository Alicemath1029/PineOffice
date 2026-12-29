import { join } from 'node:path'
import { chmod, lstat, mkdir, readdir, realpath } from 'node:fs/promises'
import { ensure, sha } from '../store/index.js'
import { fileDigest, fixedFile, freshFile, MiB, patchLimit, validateName } from '../checkout/io.js'

type Entry = { hash: string; size: number; mode: number }
const excluded =
  /^(?:\.git|\.DS_Store|\.svn|\.hg|node_modules|\.pnpm-store|dist|coverage|\.cache|\.venv|__pycache__|\.next|\.turbo|\.pine-office|\.layerfs|\.env(?:\..*)?|\.npmrc|\.yarnrc.*|\.ssh|\.aws|\.docker|\.kube|\.gnupg|\.codex|\.config|\.netrc|\.pypirc|credentials.*|secrets?(?:\..*)?|id_(?:dsa|ecdsa|rsa|ed25519)|.+\.(?:pem|key|pfx|p12|sqlite|sqlite3|db)(?:-wal|-shm)?)$/i

// LayerFS imports an entire folder, including ignored files. Give it only a
// private staged tree. Never let a source link redirect an import or an export.
export function scan(root: string, stage?: string, committed = false) {
  return inspectTree(root, stage, committed, false)
}

// Quarantine must include unexpected files and exact permission bits. Its
// digest cannot serve as a deliverable or an admission check for an import.
export function scanPreserved(root: string) {
  return inspectTree(root, undefined, false, true)
}

async function inspectTree(root: string, stage: string | undefined, committed: boolean, preserve: boolean) {
  const entries = new Map<string, Entry>()
  const origin = !stage ? await lstat(root) : undefined
  let size = 0
  async function visit(sub: string) {
    const dir = join(root, sub)
    ensure((await realpath(dir)) === dir, '项目目录包含链接。')
    const names = await readdir(dir)
    for (const part of names.sort()) {
      if (stage && /^\.git$/i.test(part))
        ensure(
          committed && !sub,
          '目录内有 Git 仓库。请通过 --import-git 导入已提交版本，或选择只包含需导入文件的独立目录。',
        )
      if (stage && excluded.test(part)) continue
      ensure(preserve || !excluded.test(part), '候选版本含受限文件或构建缓存，请先移除。')
      const key = sub ? sub + '/' + part : part
      validateName(key)
      ensure(entries.size < 30000 && key.split('/').length <= 100, '项目超出文件数量或深度限制。')
      const path = join(root, key),
        st = await lstat(path)
      if (origin)
        ensure(
          st.dev === origin.dev && (!preserve || (st.uid === origin.uid && !(st.mode & 0o6000))),
          '副本中存在挂载、特殊权限或非本机文件。',
        )
      if (st.isDirectory()) {
        entries.set(key, { mode: preserve ? st.mode : 0, hash: '', size: 0 })
        if (stage) await mkdir(join(stage, key), { mode: 0o700 })
        await visit(key)
        continue
      }
      ensure(st.isFile() && st.nlink === 1 && !(st.mode & 0o7000), '项目含有链接、特殊文件或特殊权限。')
      size += st.size
      ensure(size <= 256 * MiB, '项目展开后超过 256 MiB 上限。')
      let hash: string
      if (stage) {
        const bytes = await fixedFile(path, st.size)
        const dest = join(stage, key)
        await freshFile(dest, bytes)
        if (st.mode & 0o111) await chmod(dest, 0o700)
        hash = sha(bytes)
      } else hash = (await fileDigest(path, st.size)).toString('hex')
      entries.set(key, { hash, size: st.size, mode: preserve ? st.mode : st.mode & 0o111 ? 755 : 644 })
    }
  }
  await visit('')
  return { entries, digest: sha(JSON.stringify([...entries])) }
}

async function text(root: string, key: string, item: Entry | undefined) {
  if (!item?.mode) return ''
  if (item.size > patchLimit) return null
  const bytes = await fixedFile(join(root, key), patchLimit)
  ensure(sha(bytes) === item.hash, '生成变更记录时文件发生变化。')
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder('utf8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}
// Human-readable review evidence only. Restoration never parses this file.
export async function changes(before: string, after: string, ref: string) {
  const left = await scan(before),
    right = await scan(after)
  const files: string[] = []
  const lines = ['LayerFS ' + ref, 'base ' + left.digest, 'tree ' + right.digest]
  let length = 0
  function add(line: string) {
    length += Buffer.byteLength(line) + 1
    ensure(length < patchLimit - 512, '变更记录超过 8 MiB，请拆分任务。')
    lines.push(line)
  }
  for (const key of [...new Set([...left.entries.keys(), ...right.entries.keys()])].sort()) {
    const a = left.entries.get(key),
      b = right.entries.get(key)
    if (a?.hash === b?.hash && a?.mode === b?.mode) continue
    ensure(files.length < 1000, '单次变更不能超过 1000 个文件。')
    files.push(key)
    add('--- ' + (a ? 'a/' + key : '(absent)') + ' ' + (a?.mode ?? '') + ' ' + (a?.hash ?? ''))
    add('+++ ' + (b ? 'b/' + key : '(absent)') + ' ' + (b?.mode ?? '') + ' ' + (b?.hash ?? ''))
    if (a?.hash === b?.hash) continue
    const old = await text(before, key, a),
      next = await text(after, key, b)
    if (old === null || next === null) {
      add('Binary files differ (or too large for text view)')
      continue
    }
    if (old.split('\n', 100001).length > 100000 || next.split('\n', 100001).length > 100000) {
      add('Binary files differ (or too many lines for text view)')
      continue
    }
    const x = old.split('\n'),
      y = next.split('\n')
    let start = 0,
      end = 0
    while (start < Math.min(x.length, y.length) && x[start] === y[start]) start++
    while (end < Math.min(x.length, y.length) - start && x[x.length - 1 - end] === y[y.length - 1 - end])
      end++
    add('@@ line ' + (start + 1) + ' @@')
    for (let i = start; i < x.length - end; i++) add('-' + x[i])
    for (let i = start; i < y.length - end; i++) add('+' + y[i])
  }
  ensure(files.length, '本轮未产生可交付的文件变更。')
  return { digest: right.digest, files, body: lines.join('\n') + '\n' }
}
