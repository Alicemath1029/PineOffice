import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test(
  '桌面更新 · Node 签发与原生验签互通，拒绝改包、过期版本、其他平台和发行者',
  { skip: process.platform !== 'darwin', timeout: 120000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pine-notary-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const binary = join(dir, 'verify')
    execFileSync('/usr/bin/xcrun', [
      'swiftc',
      '-swift-version',
      '5',
      '-parse-as-library',
      'desktop/Trust.swift',
      'tests/desktop/Verify.swift',
      '-o',
      binary,
    ])
    execFileSync('/usr/bin/xcrun', [
      'swiftc',
      '-swift-version',
      '5',
      '-parse-as-library',
      '-typecheck',
      'desktop/Trust.swift',
      'desktop/Updates.swift',
      'desktop/Office.swift',
    ])
    execFileSync('/usr/bin/xcrun', [
      'swiftc',
      '-swift-version',
      '5',
      '-parse-as-library',
      '-typecheck',
      'desktop/Trust.swift',
      'desktop/Installer.swift',
    ])
    const { signer } = await import(new URL('../../scripts/desktop-release.mjs', import.meta.url).href)
    const create = () =>
      signer(
        'example/studio',
        generateKeyPairSync('ed25519')
          .privateKey.export({ format: 'der', type: 'pkcs8' })
          .toString('base64'),
      )
    const release = create()
    const dmg = join(dir, 'PineOffice-2.11.0-arm64.dmg')
    const intel = join(dir, 'PineOffice-2.11.0-x64.dmg')
    const metadata = join(dir, 'update.json')
    writeFileSync(dmg, 'demo')
    writeFileSync(intel, 'demo')
    const manifest = await release.manifest(dmg, '2.11.0', 'arm64')
    function verify(data: string, current = '2.9.9', key = release.publicKey) {
      writeFileSync(metadata, data)
      return spawnSync(binary, [key, current, metadata, dmg], { timeout: 10000 }).status
    }
    assert.equal(verify(manifest), 0)
    assert.equal(verify(manifest, '2.11.0'), 1)
    assert.equal(verify(manifest, '3.0.0'), 1)
    assert.equal(verify(manifest, '2.9.0', create().publicKey), 1)
    assert.equal(verify(await release.manifest(intel, '2.11.0', 'x64')), 1)
    const change = JSON.parse(manifest)
    change.payload = Buffer.from(
      Buffer.from(change.payload, 'base64').toString().replace('example/studio', 'example/another'),
    ).toString('base64')
    assert.equal(verify(JSON.stringify(change)), 1)
    writeFileSync(dmg, 'fake')
    assert.equal(verify(manifest), 1)
    await assert.rejects(release.manifest(dmg, '2.11.0-beta', 'arm64'))
  },
)
