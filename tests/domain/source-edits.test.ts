import assert from 'node:assert/strict'
import { readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { contextFor, parseProposal, writeApproved } from '../../apps/server/providers/cli-files.js'
import { sourceView } from '../../apps/server/providers/source-context.js'

const alive = () => {}
async function checkout(t: TestContext, files: Record<string, string>) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'pine-edits-')))
  t.after(() => rm(cwd, { force: true, recursive: true }))
  const put = (path: string, text: string) => writeFile(join(cwd, path), text)
  const read = (path: string) => readFile(join(cwd, path), 'utf8')
  for (const [file, text] of Object.entries(files)) await put(file, text)
  const view = (prompt: string, limit = 62000, required: string[] = [], reviewNote?: string) =>
    contextFor(cwd, prompt, true, alive, async (path) => assert.equal(path, cwd), {
      limit,
      required,
      reviewNote,
    })
  return { cwd, put, read, view }
}
const edit = (before: string, after: string, path = 'a.ts') => ({ path, before, after })
const summary = '处理提议'

test('代码替换 · 同一原文多处修改与整文件提议混用，保留原始换行和特殊字符', async (t) => {
  const a = 'const n = 1\r\nconst a = "测试"\r\n'
  const { view, read } = await checkout(t, { 'a.ts': a, 'b.ts': 'export const sum=1' })
  const ctx = await view('a.ts b.ts')
  const proposal = {
    summary,
    edits: [edit('测试', '💡$&'), edit('n = 1', 'n = 2'), edit('sum=1', 'sum=2', 'b.ts')],
    files: [{ path: 'c.ts', content: 'export {}' }],
  }
  let serialized = ''
  const plan = parseProposal(proposal, ctx, (raw) => (serialized = raw))
  assert.deepEqual(parseProposal(serialized, ctx), plan)
  assert.equal(await read('a.ts'), a)
  await writeApproved(ctx, plan, alive)
  assert.equal(await read('a.ts'), 'const n = 2\r\nconst a = "💡$&"\r\n')
  assert.equal(await read('b.ts'), 'export const sum=2')
  assert.equal(await read('c.ts'), 'export {}')
})

test('代码替换 · 整批拒绝歧义、重叠、不在快照内、敏感拼接和权限冲突', async (t) => {
  const a = 'const aaa = true\nconst flag = 1\n'
  const { view, read, cwd } = await checkout(t, { 'a.ts': a })
  const ctx = await view('a.ts')
  const change = edit('true', 'false')
  for (const bad of [
    { edits: [edit('aa', 'z')] },
    { edits: [edit(' ', '')] },
    { edits: [edit('missing', 'z')] },
    { edits: [change, edit('aaa = true', 'z')] },
    { edits: [change, edit('foo', 'z', '../file.ts')] },
    { edits: [change, edit('flag', 'password')] },
    { edits: [change], files: [{ path: 'a.ts', content: 'other' }] },
    {
      edits: [change],
      files: [
        { path: 'x.ts', content: '1' },
        { path: 'x.ts/file.ts', content: '2' },
      ],
    },
    {
      edits: [change],
      files: Array.from({ length: 8 }, (_, i) => ({ path: i + '.ts', content: 'export {}' })),
    },
    { edits: [change], extra: 1 },
  ])
    assert.throws(() => parseProposal({ summary, ...bad }, ctx))
  assert.throws(() => parseProposal({ summary, edits: [change] }, { ...ctx, write: false }), /只读/)
  assert.equal(await read('a.ts'), a)
  assert.deepEqual(await readdir(cwd), ['a.ts'])
})

test('代码替换 · 审批期间任一旧文件变化时拒绝全部已提议的新旧文件', async (t) => {
  const { view, read, put, cwd } = await checkout(t, { 'a.ts': 'one', 'b.ts': 'two' })
  const ctx = await view('a.ts b.ts')
  const plan = parseProposal(
    {
      summary,
      edits: [edit('one', 'two'), edit('two', 'one', 'b.ts')],
      files: [{ path: 'added.ts', content: 'new' }],
    },
    ctx,
  )
  await put('b.ts', 'changed')
  await assert.rejects(writeApproved(ctx, plan, alive), /已改变/)
  assert.equal(await read('a.ts'), 'one')
  assert.equal(await read('b.ts'), 'changed')
  assert.deepEqual((await readdir(cwd)).sort(), ['a.ts', 'b.ts'])
})

test('代码替换 · 最后一个暂存文件丢失时撤回已写入的其他文件', async (t) => {
  const { view, read, cwd } = await checkout(t, { 'a.ts': 'one', 'b.ts': 'two' })
  const ctx = await view('a.ts b.ts')
  const plan = parseProposal(
    {
      summary,
      edits: [edit('one', 'first'), edit('two', 'last', 'b.ts')],
      files: [{ path: 'nested/new.ts', content: 'new' }],
    },
    ctx,
  )
  await assert.rejects(
    writeApproved(ctx, plan, () => {
      for (const file of readdirSync(cwd)) {
        if (file.startsWith('.pine-') && readFileSync(join(cwd, file), 'utf8') === 'last')
          unlinkSync(join(cwd, file))
      }
    }),
    { code: 'ENOENT' },
  )
  assert.equal(await read('a.ts'), 'one')
  assert.equal(await read('b.ts'), 'two')
  assert.deepEqual((await readdir(cwd)).sort(), ['a.ts', 'b.ts'])
})

test('工程上下文 · 按符号截取大文件，只允许局部修改已见原文，保留未展示的上下文', async (t) => {
  const prefix = '// repeated note\n'.repeat(2600)
  const text = prefix + 'const untouched = 42\n' + prefix + 'export const renderAmount = 40\n'
  const { view, read } = await checkout(t, {
    'a.ts': text,
    'hidden.ts': text + '\nconst password = "not shown"',
  })
  const ctx = await view('a.ts#renderAmount', 12000)
  const visible = JSON.stringify(sourceView('a.ts', text, ctx.excerpts))
  assert.ok(visible.length < 12000)
  assert.match(visible, /renderAmount/)
  assert.doesNotMatch(visible, /untouched/)
  assert.ok(!ctx.files.has('hidden.ts'))
  assert.throws(
    () => parseProposal({ summary, files: [{ path: 'a.ts', content: 'replace all' }] }, ctx),
    /局部替换/,
  )
  assert.throws(() => parseProposal({ summary, edits: [edit('untouched', 'invalid')] }, ctx), /可见片段/)
  const plan = parseProposal({ summary, edits: [edit('renderAmount = 40', 'renderAmount = 100')] }, ctx)
  await writeApproved(ctx, plan, alive)
  assert.equal(await read('a.ts'), text.replace('= 40', '= 100'))
})

test('工程上下文 · 优先保留点名文件，固定输入必须完整且不过度补充无关内容', async (t) => {
  const files = Object.fromEntries(
    Array.from({ length: 10 }, (_, i) => ['page' + i + '.tsx', '// padding\n'.repeat(3000)]),
  )
  const { view } = await checkout(t, files)
  const requested = ['page8.tsx', 'page9.tsx']
  const ordinary = await view(requested.join(' '))
  assert.deepEqual([...ordinary.files.keys()], requested)
  assert.ok(ordinary.excerpts?.has(requested[1]))
  const fixed = await view('page1.tsx', 125000, requested)
  assert.deepEqual([...fixed.files.keys()], requested)
  assert.equal(fixed.excerpts?.size, 0)
  const short = await view('page1.tsx', 62000, requested)
  assert.ok(requested.some((p) => !short.files.has(p)))
  assert.ok(requested.every((p) => !short.excerpts?.has(p)))
})

test('工程上下文 · 返工诊断优先定位深处的失败行，不改变独立审查范围', async (t) => {
  const padding = '// padding\n'.repeat(4500)
  const code = padding + 'const badCall = 1\n' + padding
  const { view } = await checkout(t, { 'first.ts': padding, 'second.ts': code })
  const prompt = 'first.ts 仓库索引仅供定位。TS2554 second.ts:4501:8'
  const ctx = await view(prompt, 12000)
  assert.equal([...ctx.files.keys()][0], 'second.ts')
  const excerpt = JSON.stringify(sourceView('second.ts', code, ctx.excerpts))
  assert.ok(excerpt.length < 12000)
  assert.match(excerpt, /badCall/)
  const fixed = await view(prompt, 125000, ['first.ts'])
  assert.deepEqual([...fixed.files.keys()], ['first.ts'])
})

test('工程上下文 · 返工复核可附带已恢复的依赖，优先保留全部变更且过滤敏感文件', async (t) => {
  const { view } = await checkout(t, {
    'feature.ts': 'export const feature=1',
    'client.ts': '// unchanged\n'.repeat(1000),
    'hidden.ts': 'const password = "redacted"',
    'other.ts': 'export const other = 2',
  })
  const note = '请核对 client.ts 和 hidden.ts'
  const full = await view('other.ts', 30000, ['feature.ts'], note)
  assert.deepEqual([...full.files.keys()], ['feature.ts', 'client.ts'])
  const small = await view('other.ts', 4000, ['feature.ts'], note)
  assert.deepEqual([...small.files.keys()], ['feature.ts'])
  const noNote = await view('client.ts', 30000, ['feature.ts'])
  assert.deepEqual([...noNote.files.keys()], ['feature.ts'])
})
