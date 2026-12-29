import { createHash } from 'node:crypto'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, posix } from 'node:path'
import type { RepositoryIndex } from '../../../packages/shared/repository.js'
import { fixedFile, MiB, realDir } from './io.js'

const code = /\.(?:[cm]?[tj]sx?|vue|css|scss|html)$/i
const test = /(?:\.(?:test|spec)\.|(?:^|\/)(?:__tests__|tests?|spec|e2e)\/)/i
const guide = /^(?:AGENTS|CONTRIBUTING|README|STYLEGUIDE|DEVELOPMENT)\.md$/i
const ignore =
  /^(?:node_modules|dist|target|out|output|build|vendor|coverage|test-results|playwright-report|__MACOSX)$|\.min\.[jt]s$/i
const sensitive =
  /(?:^|[._-])(?:credentials?|secrets?|(?:(?:private|api)[_-]?)?keys?|id_(?:dsa|rsa|ecdsa|ed25519)|tokens?|passwords?|keystore|pem|pfx)(?:[._-]|$)/i
const controls = [
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'tsconfig.json',
]
const scripts = [
  'dev',
  'start',
  'typecheck',
  'lint',
  'build',
  'test',
  'test:unit',
  'test:browser',
  'test:e2e',
  'verify',
]
const frameworks = new Map(
  Object.entries({
    typescript: 'TypeScript',
    react: 'React',
    vue: 'Vue',
    vite: 'Vite',
    next: 'Next.js',
    fastify: 'Fastify',
    express: 'Express',
    playwright: 'Playwright',
    '@playwright/test': 'Playwright',
    vitest: 'Vitest',
    jest: 'Jest',
  }),
)
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

// This only inspects a private export, never a mutable authoring directory.
// Cap both directory work and source bytes, independently of import limits.
async function collect(cwd: string) {
  const root = await realDir(cwd)
  const files = new Map<string, string>()
  let entries = 0,
    bytes = 0,
    truncated = false
  async function walk(sub: string, depth: number) {
    const dir = join(root, sub)
    if ((await realpath(dir)) !== dir) throw new Error('仓库索引目录发生变化。')
    const list = await readdir(dir, { withFileTypes: true })
    for (const item of list.sort((a, b) => compare(a.name, b.name))) {
      if (++entries > 12000 || files.size >= 3000) {
        truncated = true
        return
      }
      const name = item.name
      if (name.startsWith('.') || ignore.test(name) || sensitive.test(name)) continue
      const path = sub ? sub + '/' + name : name
      if (path.length > 140 || !/^[\p{L}\p{M}\p{N}_@+()[\]~ .-]+$/u.test(name)) {
        truncated = true
        continue
      }
      if (item.isDirectory()) {
        if (depth < 16) await walk(path, depth + 1)
        else truncated = true
        continue
      }
      if (!item.isFile() || (!code.test(name) && !guide.test(name) && !controls.includes(name))) continue
      const filename = join(dir, name)
      const stat = await lstat(filename)
      if (!stat.isFile() || stat.nlink !== 1) continue
      if ((await realpath(filename)) !== filename) throw new Error('仓库索引文件发生变化。')
      // Lockfiles and contributor guides are identified by name only.
      let text = ''
      if (name === 'package.json' || code.test(name)) {
        if (stat.size > 256 * 1024 || bytes + stat.size > 12 * MiB) {
          truncated = true
          continue
        }
        const data = await fixedFile(filename, stat.size)
        bytes += data.length
        if (data.includes(0)) continue
        text = data.toString('utf8')
      }
      files.set(path, text)
    }
  }
  await walk('', 0)
  return { files, truncated }
}

function manifest(text: string) {
  try {
    const value: unknown = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch {
    /* malformed package, no commands or dependencies inferred */
  }
}
function managerOf(files: Map<string, string>): RepositoryIndex['manager'] {
  const declared = manifest(files.get('package.json') ?? '')?.packageManager
  const options = new Set<RepositoryIndex['manager']>()
  for (const [name, lock] of [
    ['npm', 'package-lock.json'],
    ['yarn', 'yarn.lock'],
    ['pnpm', 'pnpm-lock.yaml'],
  ] as const) {
    if (files.has(lock) || (typeof declared === 'string' && declared.startsWith(name + '@')))
      options.add(name)
  }
  if (files.has('pnpm-workspace.yaml')) options.add('pnpm')
  return options.size === 1 ? [...options][0] : 'unknown'
}

const extensions = ['', '.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.vue', '.css']
// Resolve only against the in-memory list. Never call require.resolve,
// consult node_modules or open a path obtained from project text.
function resolveImport(
  source: string,
  spec: string,
  files: Map<string, string>,
  packages: Map<string, string>,
) {
  let path = packages.get(spec)
  if (spec.startsWith('./') || spec.startsWith('../')) path = posix.join(posix.dirname(source), spec)
  if (!path) return
  const base = path.replace(/\.[cm]?jsx?$/, '')
  for (const prefix of [base, base + '/index']) {
    for (const ext of extensions) {
      const target = prefix + ext
      if (code.test(target) && files.has(target)) return target
    }
  }
}

function graph(files: Map<string, string>, packages: Map<string, string>) {
  const imports = new Map<string, Set<string>>(),
    dependents = new Map<string, Set<string>>()
  let limited = false
  for (const [file, text] of files) {
    if (!code.test(file)) continue
    const edges = new Set<string>()
    imports.set(file, edges)
    let count = 0
    for (const match of text.matchAll(
      /\b(?:from|require|import)\s*(?:\(\s*)?['"]([^'"\n\r]{1,180})['"]/g,
    )) {
      if (++count > 128) {
        limited = true
        break
      }
      const target = resolveImport(file, match[1], files, packages)
      if (!target || file === target) continue
      edges.add(target)
      if (!dependents.has(target)) dependents.set(target, new Set())
      dependents.get(target)!.add(file)
    }
  }
  return { imports, dependents, limited }
}

function keywords(request: string) {
  const words = new Map<string, number>()
  const add = (word: string) => words.set(word, words.has(word) ? 2 : 1)
  for (const token of request
    .slice(0, 1600)
    .toLowerCase()
    .replace(/(?:添加|增加|新增|功能|现有|实现|补充|修改|回归测试|测试|[和与的])/g, ' ')
    .match(/\p{Script=Han}+|[a-z][a-z0-9]+/gu) ?? []) {
    if (/^[a-z]/.test(token)) {
      if (!/^(the|and|by|of|an|is|to|for|this|with|add|use|in|on|or|as|it|tests?)$/.test(token)) add(token)
    } else
      for (let i = 0; i < token.length - 1; i++) {
        add(token.slice(i, i + 2))
        if (i + 4 <= token.length) add(token.slice(i, i + 4))
      }
  }
  return [...words].slice(0, 64)
}

// Rank rare words and contiguous phrases above common UI labels. The local
// import graph gives tests a second signal even for a different language.
function rank(files: Map<string, string>, sources: Map<string, Set<string>>, request: string) {
  const terms = keywords(request)
  const frequency = terms.map(() => 0)
  const hits = new Map<string, number[]>()
  for (const file of sources.keys()) {
    const text = file.toLowerCase() + '\n' + files.get(file)!.toLowerCase()
    const matched: number[] = []
    terms.forEach(([term], i) => {
      if (text.includes(term)) {
        frequency[i]++
        matched.push(i)
      }
    })
    hits.set(file, matched)
  }
  const scores = new Map<string, number>()
  for (const [file, matched] of hits) {
    const name = posix.basename(file).toLowerCase()
    let score = 0
    for (const i of matched) {
      const [term, weight] = terms[i]
      const bonus = name.includes(term) ? 1 : 0
      score += weight * Math.min(term.length, 6) * (bonus + 1 / Math.sqrt(frequency[i]))
    }
    scores.set(file, score)
  }
  return scores
}

// Bounded lexical hints over the selected graph. Only return identifiers and
// line numbers, never the underlying declarations, comments or literals.
function locateSymbols(files: Map<string, string>, impact: RepositoryIndex['impact'], request: string) {
  const result: NonNullable<RepositoryIndex['symbols']> = []
  const names = new Set(request.match(/[a-zA-Z_$][\w$]*/g))
  for (const { path, dependents } of impact) {
    if (!/\.[cm]?[jt]sx?$/.test(path)) continue
    const candidates: { name: string; line: number; rank: number }[] = []
    const lines = files.get(path)!.split('\n')
    for (const [i, line] of lines.entries()) {
      const m = line.match(
        /^\s*(export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(function|class|interface|type|enum|const|let|var)\s+([A-Za-z_][A-Za-z_0-9]{1,59})\b/,
      )
      if (
        !m ||
        /secret|credential|password|token|key|auth|cookie|^gh[pousr]_|^github_pat_|^AKIA|^AIza|^eyJ/i.test(
          m[3],
        )
      )
        continue
      candidates.push({
        name: m[3],
        line: i + 1,
        rank: names.has(m[3]) ? 3 : m[1] ? 2 : m[2] === 'function' || m[2] === 'class' ? 1 : 0,
      })
      if (candidates.length >= 256) break
    }
    for (const { name, line } of candidates.sort((a, b) => b.rank - a.rank).slice(0, 2)) {
      const references: { path: string; line: number }[] = []
      const token = new RegExp('(?:^|[^\\w$])' + name + '(?![\\w$])')
      for (const file of [...dependents, path]) {
        const other = file === path ? lines : files.get(file)!.split('\n')
        const at = other.findIndex(
          (text, i) =>
            (file !== path || i + 1 !== line) && !/^\s*(?:\/\/|\/\*|\*)/.test(text) && token.test(text),
        )
        if (at >= 0) references.push({ path: file, line: at + 1 })
        if (references.length === 3) break
      }
      result.push({ path, name, line, references })
      if (result.length === 8) return result
    }
  }
  return result
}

export async function inspectRepository(cwd: string, request: string): Promise<RepositoryIndex> {
  const { files, truncated } = await collect(cwd)
  const digest = createHash('sha256').update(JSON.stringify(['repository/1', request]))
  const stack = new Set<string>(),
    dirs: string[] = [],
    guides: string[] = []
  const names = new Map<string, string>()
  let incomplete = truncated
  let rootScripts: string[] = []
  for (const [path, text] of files) {
    digest.update(JSON.stringify([path, text]))
    const name = posix.basename(path)
    if (guide.test(name)) guides.push(path)
    if (/\.[cm]?jsx?$/i.test(name)) stack.add('JavaScript')
    if (/\.[cm]?tsx?$|^tsconfig\.json$/i.test(name)) stack.add('TypeScript')
    if (/^vite\.config\./.test(name)) stack.add('Vite')
    if (name !== 'package.json') continue
    const p = manifest(text)
    if (!p) {
      incomplete = true
      continue
    }
    const dir = posix.dirname(path)
    dirs.push(dir)
    stack.add('Node.js')
    if (path === 'package.json' && p.scripts && typeof p.scripts === 'object') {
      const declared = p.scripts as Record<string, unknown>
      rootScripts = scripts.filter((key) => typeof declared[key] === 'string')
    }
    for (const deps of [p.dependencies, p.devDependencies, p.peerDependencies]) {
      if (!deps || typeof deps !== 'object') continue
      for (const [key, label] of frameworks) if (Object.hasOwn(deps, key)) stack.add(label)
    }
    if (typeof p.name === 'string' && p.name.length <= 160) {
      const entry = [p.exports, p.module, p.main].find((v) => typeof v === 'string') ?? 'index'
      if (typeof entry === 'string' && !entry.includes('..') && entry.length <= 140)
        names.set(p.name, posix.join(dir, entry))
    }
  }
  const { imports, dependents, limited } = graph(files, names)
  const scores = rank(files, imports, request)
  const order = (a: string, b: string) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0) || compare(a, b)
  const source = [...imports.keys()].filter((file) => !test.test(file)).sort(order)
  const matched = source.filter((file) => scores.get(file)! > 0)
  const paths = (
    matched.length ? matched : source.filter((file) => /^(?:index|main|app)\./i.test(posix.basename(file)))
  ).slice(0, 6)
  const impact = paths.map((path) => ({
    path,
    imports: [...(imports.get(path) ?? [])].sort(order).slice(0, 4),
    dependents: [...(dependents.get(path) ?? [])].sort(order).slice(0, 4),
  }))
  const tests = [...imports.keys()].filter((file) => test.test(file))
  for (const file of tests) {
    if (paths.some((path) => imports.get(file)!.has(path))) scores.set(file, scores.get(file)! + 4)
  }
  const result = {
    manager: managerOf(files),
    stack: [...stack].sort(),
    packages: dirs.sort().slice(0, 16),
    scripts: rootScripts,
    guides: guides.sort().slice(0, 10),
    files: files.size,
    truncated: incomplete || limited || dirs.length > 16 || guides.length > 10,
    impact,
    symbols: locateSymbols(files, impact, request),
    tests: tests
      .filter((file) => scores.get(file)! > 0)
      .sort(order)
      .slice(0, 5),
  }
  return { ...result, digest: digest.update(JSON.stringify(result)).digest('hex') }
}
