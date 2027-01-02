import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { registerWeb } from '../../apps/server/http/web.js'

test('办公楼 WebP 仅从内置 assets 提供，规则外的图片不对外注册', async (t) => {
  const web = mkdtempSync(join(tmpdir(), 'pine-lodge-'))
  t.after(() => rmSync(web, { recursive: true, force: true }))
  for (const folder of ['assets', 'portraits']) mkdirSync(join(web, folder))
  for (const name of [
    'index.html',
    'mark.svg',
    'assets/lake-room-a45_p.webp',
    'portraits/other.webp',
    'assets/private.preview.webp',
  ]) {
    writeFileSync(join(web, name), name)
  }
  const api = Fastify()
  t.after(() => api.close())
  registerWeb(api, web)
  const response = await api.inject('/assets/lake-room-a45_p.webp')
  assert.equal(response.statusCode, 200)
  assert.equal(response.headers['content-type'], 'image/webp')
  assert.match(String(response.headers['cache-control']), /immutable/)
  assert.equal((await api.inject('/portraits/other.webp')).statusCode, 404)
  assert.equal((await api.inject('/assets/private.preview.webp')).statusCode, 404)
})
