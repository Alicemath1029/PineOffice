// Resolve only the controller's offline production installation. Never import
// code from the candidate to discover its dependencies.
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const nodeModules = join(project, 'node_modules')
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
export const roots = ['fastify', 'playwright', 'zod']
const skipDirectory = new Set([
  'docs',
  'test',
  'tests',
  'integration',
  'fixtures',
  'example',
  'examples',
  'spec',
  'benchmark',
  'benchmarks',
  'coverage',
  'scripts',
])
const excludedFile =
  /^(?:eslint\.config\.js|tsconfig\.json|bench\.js|benchmark\.js|test\.js|example\.js|inc-version\.sh|CNAME)$|\.(?:d\.[cm]?ts|ts|map|pem|key|log|sqlite|db|zip|node)$/i
export const licenseFile = /^(?:licen[cs]e|copying|notice|thirdpartynotices)(?:\.|$)|\.LICENSE$/i
const contains = (base, file) => file.startsWith(base + sep)

// Keep package.json exactly as shipped, including exports and type declarations
// for nested CJS/ESM namespaces, but omit the TS sources and test suites.
export function runtimeFile(source, entry, path) {
  if (entry.isDirectory()) return entry.name !== 'node_modules' && !skipDirectory.has(path)
  if (
    licenseFile.test(entry.name) ||
    (/^readme(?:\.|$)/i.test(entry.name) && basename(source) === 'abstract-logging')
  )
    return true
  return !excludedFile.test(entry.name) && !/\.md$/i.test(entry.name)
}

function modulePaths(base, name) {
  if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) throw Error('无效的依赖名 · ' + name)
  return createRequire(join(base, 'package.json'))
    .resolve.paths(name)
    .map((p) => join(p, name))
}

// Use exactly the package a Node consumer would see in the local installation,
// even when package.json is not exported. Never follow a link outside the install.
export function installed(base, name) {
  const entry = modulePaths(base, name).find(
    (p) => contains(nodeModules, p) && existsSync(join(p, 'package.json')),
  )
  if (!entry) throw Error('缺少本地依赖，请先运行 pnpm install --frozen-lockfile · ' + name)
  const real = realpathSync(entry)
  if (!contains(nodeModules, real) || !lstatSync(join(real, 'package.json')).isFile())
    throw Error('依赖超出本地安装目录 · ' + name)
  return real
}

export function runtimeLayout(root) {
  if (realpathSync(nodeModules) !== nodeModules) throw Error('运行依赖目录不能使用链接。')
  const layout = new Map(),
    edges = []
  const queue = [{ source: project, dest: root, names: roots }]
  for (const parent of queue) {
    for (const name of parent.names) {
      const source = installed(parent.source, name)
      const slots = modulePaths(parent.dest, name).filter((p) => contains(root, p))
      const nearest = slots.find((p) => layout.has(p))
      edges.push({ name, source, slots })
      if (nearest && layout.get(nearest) === source) continue
      // Hoist the first resolved version. Conflicts stay beside their consumer.
      const dest = nearest ? slots[0] : join(root, 'node_modules', name)
      if (layout.has(dest)) throw Error('依赖版本冲突 · ' + name)
      layout.set(dest, source)
      const pkg = readJson(join(source, 'package.json'))
      const peers = Object.keys(pkg.peerDependencies ?? {}).filter(
        (p) => !pkg.peerDependenciesMeta?.[p]?.optional,
      )
      // Playwright's optional fsevents native watcher is only used by watch mode.
      // Keep the portable runtime independent of Mac CPU architecture.
      const names = [...new Set([...Object.keys(pkg.dependencies ?? {}), ...peers])]
      queue.push({ source, dest, names })
    }
  }
  for (const { name, source, slots } of edges) {
    const nearest = slots.find((p) => layout.has(p))
    if (layout.get(nearest) !== source) throw Error('依赖将解析到错误版本 · ' + name)
  }
  return layout
}
