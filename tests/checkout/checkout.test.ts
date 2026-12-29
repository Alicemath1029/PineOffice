import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import {
  appendFile,
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import {
  applySample,
  baselineDigest,
  checkout,
  cleanup,
  createSample,
  freeze,
  inspectRepo,
  restore,
  verify,
} from '../../apps/server/checkout/index.js'
import { git } from '../../apps/server/checkout/git-cli.js'

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'pine-proof-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, '松林 商店')
  const run = join(dir, 'copies', '01')
  const artifacts = join(dir, 'artifacts')
  await createSample(root)
  return { dir, root, run, artifacts }
}

test('固定商品页 → 失败证据 → 返工 → 由独立副本验证正式补丁', async (t) => {
  const { dir, root, run, artifacts } = await fixture(t)
  const { base } = await checkout(root, run)
  const initial = await baselineDigest(run, base)
  const baseline = await verify(run, join(artifacts, 'baseline'))
  assert.deepEqual(
    baseline.map((r) => r.status),
    ['passed', 'failed'],
    JSON.stringify(baseline),
  )
  assert.equal(baseline[0].metrics!.lines, 1)
  assert.ok(baseline[1].metrics!.overflowX > 0)
  await applySample(run, false)
  const partial = await freeze(run, base, join(artifacts, 'partial'))
  const first = await verify(partial.verifiedDir, join(artifacts, 'first'))
  assert.deepEqual(
    first.map((r) => r.status),
    ['passed', 'failed'],
  )
  assert.ok(first[1].metrics!.overflowX < baseline[1].metrics!.overflowX)
  const retry = join(dir, 'copies', '02')
  await checkout(root, retry, base)
  await restore(retry, base, partial.patch, partial.digest)
  await applySample(retry, true)
  const fixed = await freeze(retry, base, join(artifacts, 'fixed'))
  assert.deepEqual(fixed.files, ['style.css'])
  assert.notEqual(partial.digest, fixed.digest)
  assert.notEqual(initial, fixed.digest)
  assert.deepEqual(await readFile(fixed.patch), await readFile(new URL('fix-title.patch', import.meta.url)))
  // Verification must be independent even if the implementation changes again.
  await writeFile(join(retry, 'style.css'), 'body {display:none}')
  const results = await verify(fixed.verifiedDir, join(artifacts, 'final'))
  assert.deepEqual(
    results.map((r) => r.status),
    ['passed', 'passed'],
    JSON.stringify(results),
  )
  assert.deepEqual(
    results.map((r) => r.metrics!.lines),
    [1, 2],
  )
  for (const result of results) {
    const m = result.metrics!
    assert.equal(m.text, '松林周末徒步路线指南')
    assert.ok(m.button!.top > m.title!.bottom)
    assert.equal(m.overflowX + m.overflowY + m.pageOverflow, 0)
    const png = await readFile(result.screenshot!)
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a')
    assert.deepEqual(
      [png.readUInt32BE(16), png.readUInt32BE(20)],
      result.name === 'desktop' ? [1440, 900] : [390, 844],
    )
  }
  const preserved = await readFile(results[1].screenshot!)
  const duplicate = await verify(partial.verifiedDir, join(artifacts, 'final'))
  assert.ok(duplicate.every((result) => result.status === 'error'))
  assert.deepEqual(await readFile(results[1].screenshot!), preserved)
  assert.equal((await inspectRepo(root)).dirty, false)
  await cleanup(root, run)
  assert.equal(existsSync(run), false)
  assert.equal(existsSync(run + '.pine'), false)
  assert.ok(existsSync(fixed.patch))
})

test('副本跳过未提交文件和工作树钩子，保持用户分支、缓存区与历史', async (t) => {
  const { dir, root, run } = await fixture(t)
  await appendFile(join(root, 'README.md'), '\nstaged\n')
  await git(root, ['add', 'README.md'])
  await appendFile(join(root, 'README.md'), '\nnot staged\n')
  const note = join(root, '本地 笔记.txt')
  await writeFile(note, '第一版')
  const identity = await inspectRepo(root)
  assert.ok(identity.dirty)
  await writeFile(note, '第二版')
  const before = await inspectRepo(root)
  assert.notEqual(before.fingerprint, identity.fingerprint)
  const hook = join(root, '.git', 'hooks', 'post-checkout')
  await mkdir(join(root, '.git', 'hooks'), { recursive: true })
  await writeFile(hook, '#!/bin/sh\nexit 1\n')
  await chmod(hook, 0o700)
  const rawIndex = await readFile(join(root, '.git', 'index'))
  const { base, dirty, fingerprint } = await checkout(root, run, before.base)
  assert.deepEqual(
    { base, dirty, fingerprint },
    { base: before.base, dirty: true, fingerprint: before.fingerprint },
  )
  assert.equal(existsSync(join(run, '本地 笔记.txt')), false)
  assert.doesNotMatch(await readFile(join(run, 'README.md'), 'utf8'), /staged/)
  const metadata = (await readFile(join(run, '.git'), 'utf8')).trim().slice('gitdir: '.length)
  assert.ok(metadata.startsWith(await realpath(run + '.pine')))
  assert.equal(existsSync(join(root, '.git', 'worktrees')), false)
  assert.equal(existsSync(join(run + '.pine', 'objects.git', 'objects', 'info', 'alternates')), false)
  assert.equal((await git(run, ['remote'])).length, 0)
  assert.deepEqual(await readFile(join(root, '.git', 'index')), rawIndex)
  assert.deepEqual(await inspectRepo(root), before)
  await assert.rejects(checkout(root, join(dir, 'wrong'), 'f'.repeat(40)), /基线提交/)
  await createSample(root)
  assert.deepEqual(await inspectRepo(root), before)
})

test('补丁包含新增、修改、删除和二进制内容。拒绝空补丁、改动后的副本和错误摘要', async (t) => {
  const { dir, root, run, artifacts } = await fixture(t)
  const { base } = await checkout(root, run)
  await assert.rejects(freeze(run, base, artifacts), /未产生/)
  await writeFile(join(run, '封面.bin'), Buffer.from([0, 17, 234, 0, 204, 45]))
  await appendFile(join(run, 'style.css'), '\nh1 {color: black;}\n')
  await unlink(join(run, 'README.md'))
  const result = await freeze(run, base, artifacts)
  assert.deepEqual(result.files.sort(), ['README.md', 'style.css', '封面.bin'].sort())
  assert.equal(existsSync(join(result.verifiedDir, 'README.md')), false)
  assert.deepEqual(
    await readFile(join(run, '封面.bin')),
    await readFile(join(result.verifiedDir, '封面.bin')),
  )
  await assert.rejects(freeze(run, base, artifacts), { code: 'EEXIST' })
  await assert.rejects(restore(run, base, result.patch, result.digest), /干净/)
  const other = join(dir, 'copies', '02')
  await checkout(root, other)
  await assert.rejects(restore(other, base, result.patch, '0'.repeat(64)), /摘要/)
  assert.ok(existsSync(other))
})

test('拒绝目标重叠、符号链接、硬链接、敏感文件和伪造的清理请求', async (t) => {
  const { dir, root, run, artifacts } = await fixture(t)
  await assert.rejects(checkout(root, join(root, 'nested', 'copy')), /重叠/)
  assert.ok(!existsSync(join(root, 'nested')))
  await symlink(root, join(dir, 'alias'))
  await assert.rejects(checkout(root, join(dir, 'alias', 'copy')))
  assert.ok(!existsSync(join(root, 'copy')))
  await assert.rejects(createSample(dir), /已有|其他文件/)
  const { base } = await checkout(root, run)
  await symlink(join(root, 'style.css'), join(run, 'link'))
  await assert.rejects(freeze(run, base, artifacts), /链接/)
  await unlink(join(run, 'link'))
  await link(join(root, 'style.css'), join(run, 'linked-style'))
  await assert.rejects(freeze(run, base, artifacts), /链接/)
  await unlink(join(run, 'linked-style'))
  await writeFile(join(run, '.env.local'), 'EXAMPLE=value')
  await assert.rejects(freeze(run, base, artifacts), /密钥/)
  await unlink(join(run, '.env.local'))
  await writeFile(join(run, 'update.txt'), 'safe')
  await assert.rejects(freeze(run, base, join(root, 'proof')), /重叠/)
  assert.ok(!existsSync(join(root, 'proof')))
  await assert.rejects(cleanup(dir, run), /其他仓库/)
  await writeFile(join(run, '.git'), 'untrusted marker')
  await assert.rejects(cleanup(root, run), /身份/)
  await assert.rejects(freeze(run, base, artifacts), /身份/)
  assert.ok(existsSync(run) && existsSync(root))
})

test('验证可区分资源异常和页面缺陷，禁用页面自带脚本', async (t) => {
  const { root, run, artifacts } = await fixture(t)
  await checkout(root, run)
  await applySample(run, true)
  const page = join(run, 'index.html')
  await appendFile(page, '\n<script>document.querySelector("h1").remove()</script>')
  const result = await verify(run, join(artifacts, 'safe'))
  assert.ok(
    result.every((x) => x.status === 'passed'),
    JSON.stringify(result),
  )
  await appendFile(join(run, 'style.css'), '\nh1 {visibility:hidden;}')
  const hidden = await verify(run, join(artifacts, 'hidden'))
  assert.ok(hidden.every((x) => x.status === 'failed'))
  await unlink(page)
  await symlink(join(root, 'index.html'), page)
  const invalid = await verify(run, join(artifacts, 'link'))
  assert.ok(invalid.every((x) => x.status === 'error' && !x.screenshot))
})

test('包含已提交链接的仓库在检出前被拒绝，原链接和目标保持原状', async (t) => {
  const { dir, root, run } = await fixture(t)
  const outside = join(dir, 'original')
  await writeFile(outside, 'do not touch')
  await symlink(outside, join(root, 'alias'))
  await git(root, ['add', 'alias'])
  await git(root, [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@pine.invalid',
    'commit',
    '-q',
    '-m',
    'Unsupported link',
  ])
  await assert.rejects(checkout(root, run), /链接/)
  assert.ok(!existsSync(run))
  assert.equal(await readFile(outside, 'utf8'), 'do not touch')
  assert.equal(await realpath(join(root, 'alias')), await realpath(outside))
})
