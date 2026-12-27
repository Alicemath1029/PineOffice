import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Official standalone Node releases. Homebrew's node binary dynamically links
// local libraries, so copying process.execPath would not produce a portable app.
// https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
export const runtimeVersion = '24.24.0'
const checksums = {
  arm64: 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14',
  x64: '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272',
}
export function nodeArchive() {
  const hash = checksums[process.arch]
  if (process.platform !== 'darwin' || !hash) throw Error('仅支持 Apple 芯片和 Intel Mac。')
  const file = 'node-v' + runtimeVersion + '-darwin-' + process.arch + '.tar.gz'
  const cache = join(homedir(), 'Library/Caches/PineOfficeBuild')
  const archive = process.env.PINE_NODE_ARCHIVE || join(cache, file)
  const verify = (path) => {
    if (!lstatSync(path).isFile() || createHash('sha256').update(readFileSync(path)).digest('hex') !== hash)
      throw Error('Node 运行时与固化的发行摘要不符。')
  }
  if (!existsSync(archive) && !process.env.PINE_NODE_ARCHIVE) {
    mkdirSync(cache, { recursive: true, mode: 0o700 })
    const tmp = join(cache, randomUUID() + '.partial')
    try {
      execFileSync('/usr/bin/curl', [
        '--disable',
        '--proto',
        '=https',
        '--fail',
        '--silent',
        '--show-error',
        '--retry',
        '2',
        '--max-time',
        '240',
        '--max-filesize',
        '90000000',
        '-o',
        tmp,
        'https://nodejs.org/dist/v' + runtimeVersion + '/' + file,
      ])
      verify(tmp)
      renameSync(tmp, archive)
    } finally {
      rmSync(tmp, { force: true })
    }
  }
  verify(archive)
  return { file, archive }
}
export function nodeRuntime(staging, binary, resources) {
  const { file, archive } = nodeArchive()
  const root = file.replace(/\.tar\.gz$/, '')
  execFileSync('/usr/bin/bsdtar', ['-xf', archive, '-C', staging, root + '/bin/node', root + '/LICENSE'])
  copyFileSync(join(staging, root, 'bin/node'), binary)
  chmodSync(binary, 0o755)
  copyFileSync(join(staging, root, 'LICENSE'), join(resources, 'NODE-LICENSE.txt'))
}
