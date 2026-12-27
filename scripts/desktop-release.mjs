import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { basename } from 'node:path'

export function signer(repository, privateKey) {
  if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/.test(repository || ''))
    throw Error('请设置发行仓库 PINE_RELEASE_REPOSITORY。')
  if (!privateKey) throw Error('缺少 Ed25519 发行签名密钥。')
  const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), type: 'pkcs8', format: 'der' })
  if (key.asymmetricKeyType !== 'ed25519') throw Error('发行密钥必须是 Ed25519。')
  const publicKey = Buffer.from(createPublicKey(key).export({ format: 'jwk' }).x, 'base64url').toString(
    'base64',
  )
  return {
    publicKey,
    repository,
    async manifest(file, version, arch) {
      if (
        !/^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/.test(version) ||
        !['arm64', 'x64'].includes(arch) ||
        basename(file) !== 'PineOffice-' + version + '-' + arch + '.dmg'
      )
        throw Error('发行文件名或版本格式无效。')
      let bytes = 0
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(file)) {
        bytes += chunk.length
        hash.update(chunk)
      }
      if (!bytes || bytes > 512 * 1024 * 1024) throw Error('发行文件大小无效。')
      const url =
        'https://github.com/' + repository + '/releases/download/v' + version + '/' + basename(file)
      const payload = Buffer.from(JSON.stringify({ version, arch, url, bytes, hash: hash.digest('hex') }))
      return (
        JSON.stringify({
          payload: payload.toString('base64'),
          signature: sign(null, payload, key).toString('base64'),
        }) + '\n'
      )
    },
  }
}
