import { createHash } from 'node:crypto'
import { readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import {
  engineeringConfig,
  projectNodeImage,
  type EngineeringConfig,
} from '../../../packages/shared/project.js'
import { fixedFile, MiB, realDir, validateName } from './io.js'

export const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
export const label = 'io.pineoffice.engineering'
export const version = 'pine-engineering/1'
// A v1-only verifier must reject this image instead of silently skipping candidate tests.
export const newTestsVersion = 'pine-engineering/2'
type Check = EngineeringConfig['checks'][number]
export type Files = Map<string, Buffer>

// Installation never sees application code, environment, registry settings or project hooks.
const excluded =
  /^(?:\.git|\.env(?:\..*)?|\.npmrc|\.yarnrc.*|\.pnpmfile\..*|node_modules|\.ssh|\.aws|\.docker|\.kube|\.gnupg|\.config|\.netrc|\.pypirc|credentials.*|secrets?\..*|id_(?:dsa|ecdsa|rsa|ed25519)|.+\.(?:pem|key|pfx|p12|sqlite|sqlite3|db))$/i
const manifest = /(^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/i
const control =
  /(^|\/)(?:scripts\/|(?:tsconfig|jsconfig)(?:\..+)?\.json$|[^/]*\.config\.[^/]+$|\.eslintrc[^/]*$|npm-shrinkwrap\.json$|yarn\.lock$|turbo\.json$)/i
const testPath = /(^|\/)(?:tests?\/|__tests__\/|[^/]+\.(?:test|spec)\.[^/]+$)/i

export function permittedEngineeringPath(
  name: string,
  scope?: 'source' | 'tests',
  baselinePresent = false,
) {
  if (manifest.test(name) || control.test(name) || (baselinePresent && testPath.test(name))) return false
  if (scope === 'tests') return testPath.test(name)
  if (scope === 'source') return !testPath.test(name)
  return true
}

export async function engineeringFiles(cwd: string, signal?: AbortSignal) {
  const root = await realDir(cwd)
  const files: Files = new Map()
  let bytes = 0,
    count = 0
  async function walk(dir: string, prefix: string, depth: number) {
    if (depth > 32 || (await realpath(dir)) !== dir) throw new Error('目录层数或路径无效。')
    for (const item of await readdir(dir, { withFileTypes: true })) {
      signal?.throwIfAborted()
      if (++count > 30000) throw new Error('工程文件过多。')
      if (excluded.test(item.name)) continue
      const name = prefix + item.name,
        file = join(dir, item.name)
      validateName(name)
      if (item.isDirectory()) await walk(file, name + '/', depth + 1)
      else {
        if (!item.isFile() || (await realpath(file)) !== file) throw new Error('工程含链接或特殊文件。')
        const data = await fixedFile(file, 8 * MiB)
        if ((bytes += data.length) > 64 * MiB) throw new Error('工程文件总量超过 64 MiB。')
        files.set(name, data)
      }
    }
  }
  await walk(root, '', 0)
  return files
}

export function encodeFiles(files: Files, dependenciesOnly: boolean) {
  return Array.from(files)
    .filter(([name]) => dependenciesOnly === manifest.test(name))
    .map(([name, bytes]) => [name, bytes.toString('base64')])
}

export function engineeringProfile(
  files: Files,
  checks: Check[],
  tests: string[],
  includeNewTests = false,
) {
  if (!engineeringConfig.shape.checks.safeParse(checks).success)
    throw new Error('工程验收至少需要 build 和 test，不允许重复或未知检查。')
  if (includeNewTests && !tests.length)
    throw new Error('--include-new-tests 需要至少一个 --test 固定基线测试。')
  const pkg = files.get('package.json')
  if (!pkg) throw new Error('缺少根目录 package.json。')
  const { scripts, packageManager } = JSON.parse(pkg.toString())
  const pnpm = files.has('pnpm-lock.yaml')
  if (pnpm === files.has('package-lock.json') || files.has('npm-shrinkwrap.json') || files.has('yarn.lock'))
    throw new Error('请仅保留一个 pnpm-lock.yaml 或 package-lock.json。')
  if (pnpm && !/^pnpm@\d+\.\d+\.\d+$/.test(packageManager))
    throw new Error('请在 packageManager 指定 pnpm 的精确版本。')
  for (const check of checks) {
    if (check === 'test' && tests.length) continue
    if (typeof scripts?.[check] !== 'string' || !scripts[check].trim())
      throw new Error('根目录未配置 ' + check + ' 脚本。')
  }
  if (tests.length > 80 || new Set(tests).size !== tests.length) throw new Error('测试文件过多或重复。')
  for (const test of tests) {
    validateName(test)
    if (!literalTestPath(test) || !testPath.test(test) || !files.has(test) || !/\.[cm]?[jt]s$/.test(test))
      throw new Error('请指定基线中已有的 JS 或 TS 测试文件。')
  }
  const policies: Record<string, string> = Object.create(null),
    baseline: Record<string, string> = Object.create(null)
  for (const name of Array.from(files.keys()).sort()) {
    if (manifest.test(name) || control.test(name)) policies[name] = digest(files.get(name)!)
    else if (testPath.test(name)) baseline[name] = digest(files.get(name)!)
  }
  return {
    version: includeNewTests ? newTestsVersion : version,
    ...(includeNewTests ? { includeNewTests: true } : {}),
    image: projectNodeImage,
    checks,
    tests,
    manager: pnpm ? (packageManager as string) : 'npm',
    policies,
    baseline,
  }
}
export type EngineeringProfile = ReturnType<typeof engineeringProfile>

export function addedTestFile(profile: EngineeringProfile, name: string) {
  return (
    testPath.test(name) && !Object.hasOwn(profile.baseline, name) && !Object.hasOwn(profile.policies, name)
  )
}

// Only explicit Node entry points are executable. Browser suites have a separate runner.
const browserTest = /(?:^|\/)(?:browser|playwright|e2e)\/|\.(?:playwright|e2e)\.test\./i
const browserModules = new Set(['@playwright/test', 'playwright', 'playwright/test'])

// Test fixtures often contain entire example programs. Skip comments and
// quoted text, and inspect only literals in an import/require position.
function browserEntry(content: Buffer) {
  if (!content.includes('playwright')) return false
  const text = content.toString('utf8')
  const tokens = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|[\w$]+|\S/g
  let prior = '',
    last = '',
    browser = false
  for (let match; (match = tokens.exec(text));) {
    const word = match[0]
    if (word.startsWith('//') || word.startsWith('/*')) continue
    if (word === "'" || word === '"' || word === '`') {
      const start = tokens.lastIndex
      let end = start
      while (end < text.length && text[end] !== word) end += text[end] === '\\' ? 2 : 1
      tokens.lastIndex = end + 1
      if (
        last === 'from' ||
        last === 'import' ||
        (last === '(' && (prior === 'require' || prior === 'import'))
      ) {
        const name = text.slice(start, end)
        // A Node suite may also import browser types or shared helpers.
        if (name === 'node:test') return false
        if (browserModules.has(name)) browser = true
      }
    }
    prior = last
    last = word
  }
  return browser
}

export function newNodeTests(files: Files, profile: EngineeringProfile) {
  if (!profile.includeNewTests) return []
  const tests: string[] = []
  for (const [name, content] of files) {
    if (
      addedTestFile(profile, name) &&
      /\.test\.[jt]s$/.test(name) &&
      !browserTest.test(name) &&
      !browserEntry(content)
    )
      tests.push(name)
  }
  return tests.sort()
}

// The Node test runner accepts glob expressions as well as literal paths.
export function literalTestPath(name: string) {
  return !name.startsWith('-') && !/[?*{}[\]()!]/.test(name)
}

// A candidate may add tests but cannot alter the authorized check set or remove existing coverage.
export function checkEngineeringFiles(files: Files, profile: EngineeringProfile) {
  const preserved = (entries: Record<string, string>) =>
    Object.entries(entries).every(([name, hash]) => {
      const file = files.get(name)
      return file && digest(file) === hash
    })
  return (
    preserved(profile.policies) &&
    preserved(profile.baseline) &&
    Array.from(files.keys()).every(
      (name) => !(manifest.test(name) || control.test(name)) || Object.hasOwn(profile.policies, name),
    )
  )
}
