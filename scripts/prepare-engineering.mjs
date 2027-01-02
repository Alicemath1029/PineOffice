// Run this controller-owned tool on an explicitly reviewed baseline, never on a proposed revision.
import { webPolicy } from '../packages/shared/web-checks.ts'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import {
  engineeringFiles,
  encodeFiles,
  engineeringProfile,
  digest,
  label,
} from '../apps/server/checkout/engineering-snapshot.ts'
import { withContainer, withDocker } from '../apps/server/checkout/engineering-docker.ts'

const install = String.raw`
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process')
const {files,manager}=JSON.parse(fs.readFileSync(0,'utf8'))
fs.mkdirSync('deps')
process.chdir('deps')
for(const [name,body] of files){
  fs.mkdirSync(path.dirname(name),{recursive:true})
  fs.writeFileSync(name, Buffer.from(body,'base64'),{flag:'wx'})
}
function run(program, args) {
  execFileSync(program,args,{stdio:['ignore','inherit','inherit'],env:{
    ...process.env, npm_config_cache:'/home/node/cache',npm_config_registry:'https://registry.npmjs.org/',
    npm_config_ignore_scripts:'true',npm_config_audit:'false', npm_config_fund:'false',
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD:'1',CI:'true'
  }})
}
if(manager==='npm')run('npm',['ci','--ignore-scripts','--no-audit','--no-fund'])
else {
  run('npm',['install','--prefix','/home/node/pm','--ignore-scripts','--no-audit','--no-fund',manager])
  run('/home/node/pm/node_modules/.bin/pnpm',['install','--frozen-lockfile','--ignore-scripts','--ignore-pnpmfile','--store-dir','/home/node/store','--package-import-method=copy'])
}
for(const dir of ['cache','store'])fs.rmSync('/home/node/'+dir,{recursive:true,force:true})
`

function publicPackages(files) {
  for (const [name, body] of encodeFiles(files, true)) {
    const text = Buffer.from(body, 'base64').toString('utf8')
    if (name.endsWith('.json')) {
      const parsed = JSON.parse(text)
      if (name.endsWith('package-lock.json')) {
        if (![2, 3].includes(parsed.lockfileVersion) || !parsed.packages)
          throw new Error('需要 npm v2 或 v3 锁文件。')
        for (const [path, entry] of Object.entries(parsed.packages)) {
          if (!path.includes('node_modules/')) continue
          if (entry.link && files.has(entry.resolved + '/package.json')) continue
          if (
            !/^https:\/\/registry\.npmjs\.org\/[a-zA-Z0-9._+\/@%-]+\.tgz$/.test(entry.resolved) ||
            !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity)
          )
            throw new Error('仅支持官方 npm 源中带 SHA512 校验的锁定依赖。')
        }
      } else
        for (const field of [
          'dependencies',
          'devDependencies',
          'peerDependencies',
          'optionalDependencies',
        ]) {
          for (const dependency of Object.values(parsed[field] ?? {}))
            if (!/^(?:workspace:|npm:)?[\w @/~+*.|^<>=-]+$/.test(dependency))
              throw new Error('不支持外部 URL 或本地文件依赖。')
        }
    } else if (
      /(?:https?:|git[+:]|\bfile:|tarball:|registry:|pnpmfile|authToken|tokenHelper)/i.test(text)
    ) {
      throw new Error('pnpm 准备仅支持官方 npm 源及本地 workspace。')
    }
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      web: { type: 'string' },
      checks: { type: 'string', default: 'build,test' },
      test: { type: 'string', multiple: true, default: [] },
      'include-new-tests': { type: 'boolean', default: false },
    },
  })
  if (positionals.length !== 1)
    throw new Error(
      '用法 node --import tsx scripts/prepare-engineering.mjs 受信源码目录 [--checks typecheck,build,test] [--test tests/指定.test.ts [--include-new-tests]] [--web 已审核的浏览器策略.json]',
    )
  const web = values.web ? webPolicy.parse(JSON.parse(await readFile(values.web, 'utf8'))) : undefined
  const files = await engineeringFiles(resolve(positionals[0]))
  const profile = engineeringProfile(
    files,
    values.checks.split(','),
    values.test,
    values['include-new-tests'],
  )
  publicPackages(files)
  const contract = JSON.stringify(profile)
  const packed = gzipSync(contract).toString('base64url')
  if (packed.length > 96000) throw new Error('工程保护清单过大。')
  const emptyLock =
    files.has('package-lock.json') &&
    Object.keys(JSON.parse(files.get('package-lock.json')).packages).length === 1
  const image = await withDocker((docker) =>
    withContainer(
      docker,
      [
        '--workdir=/home/node',
        '--memory=2048m',
        '--cpus=2',
        ...(emptyLock ? ['--network=none'] : []),
        profile.image,
        '-k',
        '1',
        '300',
        '/usr/local/bin/node',
        '--input-type=commonjs',
        '-e',
        install,
      ],
      async (name) => {
        const provision = await docker(['start', '-ai', name], {
          ms: 310000,
          input: JSON.stringify({ manager: profile.manager, files: encodeFiles(files, true) }),
        })
        if (provision.code !== 0) {
          const cause = (provision.err + '\n' + provision.out).match(
            /(?:ERR_[A-Z0-9_]+|E[A-Z_]{3,})\b/,
          )?.[0]
          throw new Error('冻结依赖安装失败，请核对镜像、受信锁文件和 npm 官方源。' + (cause ?? ''))
        }
        const result = await docker(['commit', '--change', 'LABEL ' + label + '=' + packed, name], {
          ms: 90000,
        })
        if (result.code !== 0 || !/^sha256:[a-f0-9]{64}$/.test(result.out.trim()))
          throw new Error('未能封存工程镜像。')
        return result.out.trim()
      },
    ),
  )
  console.log(
    JSON.stringify({
      image,
      ...(web ? { web } : {}),
      digest: digest(contract),
      checks: profile.checks,
      ...(profile.includeNewTests ? { includeNewTests: true } : {}),
    }),
  )
}
main().catch((error) => {
  console.error(error instanceof SyntaxError ? '依赖清单格式无效。' : error.message)
  process.exitCode = 1
})
