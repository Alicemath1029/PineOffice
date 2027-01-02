// Controller-only packaging. No lifecycle hooks, subprocesses, candidate
// imports, archive extraction, mutable symlinks or shared inodes.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { roots, runtimeFile, runtimeLayout } from './runtime-deps.mjs'

const controller = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const MiB = 1024 * 1024
const sample = ['index.html', 'style.css', 'trail.woff2', 'latin.woff2', 'README.md', 'OFL.txt']
const source = /^dist\/(?:apps\/server|packages)\/(?:[\w-]+\/)*[\w-]+\.js$/
const web =
  /^dist\/web\/(?:index\.html|mark\.svg|assets\/(?:\w+\.es-[\w-]{8}\.js|[\w-]+\.webp)|(?:assets|portraits)\/[\w-]+\.(?:js|css|svg|png|woff2))$/
const moduleFile =
  /^node_modules\/.+\.(?:[cm]?js|json|txt|md|ico|html|png|ttf|svg|css|webmanifest|bnf|LICENSE)$|^node_modules\/.+\/(?:license|notice)$/i

function directory(path, mode) {
  const stat = lstatSync(path)
  assert.ok(stat.isDirectory() && realpathSync.native(path) === path, '目录不能使用链接')
  if (mode) assert.ok(stat.uid === process.getuid() && (stat.mode & 0o7777) === mode, '制品目录权限不符')
}

function read(path, sealed = false) {
  const before = lstatSync(path)
  assert.ok(
    before.isFile() && before.nlink === 1 && before.size <= 8 * MiB && realpathSync.native(path) === path,
    '只允许独立普通文件',
  )
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    assert.ok(
      stat.dev === before.dev && stat.ino === before.ino && stat.nlink === 1 && stat.size === before.size,
      '文件已替换',
    )
    if (sealed)
      assert.ok(stat.uid === process.getuid() && (stat.mode & 0o7777) === 0o400, '制品文件权限不符')
    const data = readFileSync(fd)
    assert.ok(data.length === stat.size && fstatSync(fd).ctimeMs === stat.ctimeMs, '文件读取期间已变化')
    return data
  } finally {
    closeSync(fd)
  }
}

// Include relative names, contents and the complete file set in the receipt.
// The sealed form has only two legal modes, and no empty directories.
function snapshot() {
  const files = new Map()
  let bytes = 0,
    entries = 0
  const add = (name, data) => {
    bytes += data.length
    assert.ok(!files.has(name) && bytes <= 64 * MiB, '制品重复文件或超出大小限制')
    files.set(name, data)
  }
  function visit(root, prefix, kind, path = '') {
    const dir = join(root, path)
    const before = files.size
    directory(dir, kind === 'sealed' ? 0o500 : undefined)
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      assert.ok(++entries <= 5000 && path.length <= 512, '制品文件数或路径超出限制')
      const local = join(path, entry.name)
      const name = join(prefix, local)
      if (kind === 'deps' && (entry.name.startsWith('.') || !runtimeFile(root, entry, local))) continue
      assert.ok(
        /^[a-zA-Z0-9_@+-][a-zA-Z0-9_@.+-]*$/.test(entry.name) && (entry.isFile() || entry.isDirectory()),
        '禁止链接、设备或非法文件名',
      )
      if (entry.isDirectory()) {
        // A nested dependency could shadow the controller-supplied version
        // when Node resolves imports from the compiled application.
        assert.ok(
          !name.startsWith('dist/') || entry.name.toLowerCase() !== 'node_modules',
          '构建目录不能内嵌运行依赖',
        )
        visit(root, prefix, kind, local)
        continue
      }
      if (kind === 'build' && name.endsWith('.map') && source.test(name.slice(0, -4))) continue
      if (kind === 'deps' && !moduleFile.test(name)) continue
      assert.ok(
        source.test(name) ||
          web.test(name) ||
          (kind !== 'build' && moduleFile.test(name)) ||
          (kind === 'sealed' &&
            (name === 'package.json' || sample.some((f) => name === 'fixtures/storefront/' + f))),
        '制品包含未授权文件',
      )
      add(name, read(join(root, local), kind === 'sealed'))
    }
    if (kind === 'sealed') assert.ok(files.size > before, '制品包含空目录')
  }
  const hash = () => {
    for (const path of [
      'package.json',
      'dist/apps/server/managed.js',
      'dist/packages/shared/index.js',
      'dist/web/index.html',
      ...roots.map((n) => 'node_modules/' + n + '/package.json'),
      ...sample.map((n) => 'fixtures/storefront/' + n),
    ])
      assert.ok(files.get(path)?.length, '制品缺少 ' + path)
    const records = [...files.keys()].sort().map((path) => [path, digest(files.get(path))])
    return digest(JSON.stringify(['pine-runtime/1', records]))
  }
  return { add, visit, hash, files }
}

function write(dest, files, expected) {
  const root = resolve(dest)
  directory(dirname(root), 0o700)
  // Reserve the entire namespace with a single exclusive mkdir. On failure,
  // leave partially written trees in place for inspection, never reuse them.
  mkdirSync(root, { mode: 0o700 })
  const dirs = new Set([root])
  function create(dir) {
    if (dirs.has(dir)) return
    assert.ok(dir.startsWith(root + '/'), '制品路径越界')
    create(dirname(dir))
    mkdirSync(dir, { mode: 0o700 })
    dirs.add(dir)
  }
  for (const [name, data] of files) {
    const path = join(root, name)
    create(dirname(path))
    writeFileSync(path, data, { flag: 'wx', mode: 0o400 })
  }
  for (const dir of [...dirs].reverse()) {
    directory(dir, 0o700)
    chmodSync(dir, 0o500)
  }
  return verifyArtifact(root, expected)
}

export function pack(build, dest) {
  const root = resolve(build)
  directory(root)
  const snap = snapshot()
  const fixed = (path) => {
    const data = read(join(root, path))
    assert.ok(data.equals(read(join(controller, path))), '构建输入与控制端不符 ' + path)
    return data
  }
  const { name, version, engines } = JSON.parse(fixed('package.json'))
  const lock = digest(fixed('pnpm-lock.yaml'))
  for (const file of sample) {
    const path = 'fixtures/storefront/' + file
    snap.add(path, fixed(path))
  }
  snap.visit(join(root, 'dist'), 'dist', 'build')
  // Resolve the trusted checkout's locked production dependencies only.
  // Even a locally supplied build's node_modules must not choose the runtime.
  const target = resolve(dest)
  for (const [location, installed] of runtimeLayout(target))
    snap.visit(installed, relative(target, location), 'deps')
  const dependencies = Object.fromEntries(
    roots.map((n) => [n, JSON.parse(snap.files.get('node_modules/' + n + '/package.json')).version]),
  )
  snap.add(
    'package.json',
    Buffer.from(
      JSON.stringify({ name, version, private: true, type: 'module', engines, dependencies, lock }) + '\n',
    ),
  )
  return write(target, snap.files, snap.hash())
}

function capture(dir, expected) {
  assert.ok(typeof expected === 'string' && /^[a-f0-9]{64}$/.test(expected), '制品摘要无效')
  const snap = snapshot()
  snap.visit(resolve(dir), '', 'sealed')
  assert.equal(snap.hash(), expected, '制品摘要不匹配')
  return snap.files
}

export function verifyArtifact(dir, expected) {
  capture(dir, expected)
  return expected
}

export function installArtifact(dir, dest, expected) {
  // Install the verified bytes themselves instead of opening source paths twice.
  return write(dest, capture(dir, expected), expected)
}
