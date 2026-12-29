import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { inspectRepository } from '../../apps/server/checkout/repository.js'
import { repositorySummary } from '../../packages/shared/repository.js'

async function project(t: TestContext) {
  const parent = await mkdtemp(join(tmpdir(), 'pine-index-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const root = join(parent, 'sample')
  const put = async (path: string, text: string) => {
    const dest = join(root, path)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, text)
  }
  return { root, put }
}

test('仓库理解 · 从工作区识别技术栈、规范和跨包依赖', async (t) => {
  const { root, put } = await project(t)
  await put(
    'package.json',
    JSON.stringify({
      scripts: { test: 'node --test', typecheck: 'tsc', build: 'vite build' },
      devDependencies: { typescript: '6', vite: '8' },
    }),
  )
  await put('pnpm-workspace.yaml', 'packages:\n  - modules/*\n')
  await put('AGENTS.md', 'never relay this text')
  await put(
    'modules/view/package.json',
    JSON.stringify({ name: '@sample/view', dependencies: { react: '19' } }),
  )
  await put(
    'modules/common/package.json',
    JSON.stringify({ name: '@sample/common', exports: './src/index.ts' }),
  )
  await put('modules/common/src/index.ts', 'export const tax = 0.1')
  await put('modules/view/main.tsx', 'export {Receipt} from "./Receipt.js"')
  await put(
    'modules/view/Receipt.tsx',
    'import {tax} from "@sample/common"\nexport const Receipt=()=> <h1>发票金额</h1>',
  )
  await put('tests/total.test.ts', 'import {Receipt} from "../modules/view/Receipt.js"')
  const index = await inspectRepository(root, '显示发票金额并注明税率')
  assert.equal(index.manager, 'pnpm')
  assert.deepEqual(index.stack, ['Node.js', 'React', 'TypeScript', 'Vite'])
  assert.deepEqual(index.guides, ['AGENTS.md'])
  assert.deepEqual(index.packages, ['.', 'modules/common', 'modules/view'])
  assert.deepEqual(index.scripts, ['typecheck', 'build', 'test'])
  assert.equal(index.truncated, false)
  assert.deepEqual(index.impact[0], {
    path: 'modules/view/Receipt.tsx',
    imports: ['modules/common/src/index.ts'],
    dependents: ['modules/view/main.tsx', 'tests/total.test.ts'],
  })
  assert.deepEqual(index.tests, ['tests/total.test.ts'])
  assert.match(repositorySummary(index), /Receipt\.tsx/)
  assert.doesNotMatch(repositorySummary(index), /never relay|node --test|vite build/)
})

test('仓库理解 · 需求、内容与索引摘要绑定，顺序和导出目录不影响结果', async (t) => {
  const a = await project(t),
    b = await project(t)
  const files = {
    'package-lock.json': '{}',
    'store/Cart.ts': 'export default 1',
    'widgets/News.ts': 'export default 2',
    'tests/cart.spec.js': 'describe("cart")',
  }
  for (const [f, s] of Object.entries(files)) await a.put(f, s)
  for (const [f, s] of Object.entries(files).reverse()) await b.put(f, s)
  const q = 'Show Cart'
  const [first, second] = await Promise.all([inspectRepository(a.root, q), inspectRepository(b.root, q)])
  assert.equal(first.manager, 'npm')
  assert.equal(first.impact[0].path, 'store/Cart.ts')
  assert.deepEqual(first, second)
  const other = await inspectRepository(a.root, 'Show News')
  assert.equal(other.impact[0].path, 'widgets/News.ts')
  assert.notEqual(other.digest, first.digest)
  await a.put('store/Cart.ts', 'export default 3')
  assert.notEqual((await inspectRepository(a.root, q)).digest, first.digest)
  assert.deepEqual(await inspectRepository(b.root, q), second)
})

test('仓库理解 · 定位关联声明和引用时只返回受限标识符、路径和行号', async (t) => {
  const { root, put } = await project(t)
  await put(
    'src/math.ts',
    [
      'export const label = "private sample text"',
      'export const secretKey = "fixture"',
      'export function roundAmount(value:number){return Math.round(value)}',
      'export const rounded = roundAmount(42.9)',
    ].join('\n'),
  )
  await put(
    'src/bill.ts',
    '// roundAmount\nimport {roundAmount} from "./math.js"\nexport const bill = roundAmount(5)',
  )
  const index = await inspectRepository(root, 'src/math.ts#roundAmount')
  const symbol = index.symbols?.find((s) => s.name === 'roundAmount')
  assert.deepEqual(symbol, {
    path: 'src/math.ts',
    line: 3,
    name: 'roundAmount',
    references: [
      { path: 'src/bill.ts', line: 2 },
      { path: 'src/math.ts', line: 4 },
    ],
  })
  assert.match(repositorySummary(index), /math\.ts#roundAmount/)
  assert.doesNotMatch(JSON.stringify(index), /secretKey|private sample text|fixture/)
})

test('仓库理解 · 排除敏感路径、隐藏目录、依赖、链接与生成物', async (t) => {
  const { root, put } = await project(t)
  await put('src/public.ts', 'export const marker = 0')
  const before = await inspectRepository(root, 'marker')
  for (const path of [
    '.cache/data.ts',
    'credentials.ts',
    'secrets/a.ts',
    'private_key.js',
    'node_modules/lib/index.js',
    'dist/vendor.ts',
    '.env.js',
    'docs/token.ts',
    'output/app.js',
    '../outside/private.ts',
  ]) {
    await put(path, 'export const marker = "external"')
  }
  await symlink('../outside', join(root, 'outside'))
  await symlink('../outside/private.ts', join(root, 'pretend.ts'))
  await link(join(root, '../outside/private.ts'), join(root, 'alias.ts'))
  assert.deepEqual(await inspectRepository(root, 'marker'), before)
  await assert.rejects(inspectRepository(join(root, 'outside'), 'marker'), /符号链接/)
})

test('仓库理解 · 不执行项目和脚本，清单异常或包管理器冲突时显式降级', async (t) => {
  const { root, put } = await project(t)
  const flag = join(root, 'triggered')
  const payload = 'require("fs").writeFileSync(' + JSON.stringify(flag) + ',"x")'
  await put(
    'package.json',
    JSON.stringify({
      scripts: { postinstall: payload, 'malicious command': 'other', test: 'node main.js' },
      packageManager: 'yarn@4.0.0',
    }),
  )
  await put('main.js', payload)
  await put('pnpm-lock.yaml', '')
  await put('folder/package.json', '{not-json')
  const index = await inspectRepository(root, 'main')
  assert.equal(index.truncated, true)
  assert.equal(index.manager, 'unknown')
  assert.deepEqual(index.scripts, ['test'])
  assert.equal(existsSync(flag), false)
  assert.doesNotMatch(
    JSON.stringify(index) + repositorySummary(index),
    /postinstall|malicious|node main|writeFileSync|triggered/,
  )
})

test('仓库理解 · 大文件、过深目录、导入数量和模型摘要均有界', async (t) => {
  const { root, put } = await project(t)
  await put('oversized.ts', 'z'.repeat(256 * 1024 + 1))
  await put('sub/'.repeat(18) + 'deep.ts', 'export const thing=true')
  for (let i = 0; i < 12; i++) {
    await put(
      'src/' + i + '-thing.ts',
      Array.from({ length: 132 }, (_, j) => 'import "./' + j + '-thing.js"').join('\n'),
    )
    await put('test/thing' + i + '.spec.ts', 'console.log("thing")')
  }
  const index = await inspectRepository(root, 'thing')
  assert.equal(index.truncated, true)
  assert.equal(index.files, 24)
  assert.equal(index.impact.length, 6)
  assert.equal(index.tests.length, 5)
  for (const i of index.impact) {
    assert.equal(i.imports.length, 4)
    assert.equal(i.dependents.length, 4)
  }
  const summary = repositorySummary(index)
  assert.match(summary, /不完整/)
  assert.ok(summary.length <= 1500)
})
