import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blankPage, defaultProject } from '../../packages/shared/project.js'
import { verifyProject } from '../../apps/server/checkout/project.js'

test('动态页面须开启脚本。离线支持延迟加载的本地模块，禁止访问网络，脚本错误不得通过验收', async (t) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'pine-render-')))
  t.after(() => rm(home, { recursive: true, force: true }))
  const src = join(home, 'src')
  await mkdir(src)
  let hits = 0
  const fixture = createServer((_, res) => {
    hits++
    res.end('network')
  })
  fixture.listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  t.after(() => fixture.close())
  const address = fixture.address()
  assert.ok(address && typeof address !== 'string')
  await writeFile(
    join(src, 'index.html'),
    '<meta charset="UTF-8"><meta name="viewport" content="width=device-width"><div id="app"></div><script type="module" src="./app.js"></script>',
  )
  await writeFile(
    join(src, 'app.js'),
    `import {mount} from './main.mjs'
 let blocked=false
 try{await fetch('http://127.0.0.1:${address.port}/private')}catch{blocked=true}
 if(blocked) setTimeout(mount,160)`,
  )
  await writeFile(
    join(src, 'main.mjs'),
    "export function mount(){document.querySelector('#app').innerHTML='<h1>页面已就绪</h1>'}",
  )
  const config = {
    ...defaultProject(),
    enabled: true,
    pages: [{ ...blankPage(), selector: 'h1', text: '页面已就绪' }],
  }
  async function run(name: string, renderScripts?: boolean) {
    const results = await verifyProject(src, join(home, name), { ...config, renderScripts })
    assert.equal(results.length, 2)
    assert.ok(
      results.every((r) => r.screenshot),
      JSON.stringify(results),
    )
    return results
  }
  assert.ok((await run('static')).every((r) => r.status === 'failed'))
  const dynamic = await run('dynamic', true)
  assert.ok(
    dynamic.every((r) => r.status === 'passed'),
    JSON.stringify(dynamic),
  )
  await writeFile(
    join(src, 'app.js'),
    "document.body.innerHTML='<h1>页面已就绪</h1>';throw new Error('private')",
  )
  assert.ok(
    (await run('broken', true)).every(
      (r) => r.status === 'failed' && r.message.includes('脚本运行出错') && !r.message.includes('private'),
    ),
  )
  assert.equal(hits, 0)
})
