// Run after pnpm build. Build the package from local, resolved production
// modules only. No npm, pnpm, postinstall hooks or network access at release time.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { installed, licenseFile, roots, runtimeFile, runtimeLayout } from './runtime-deps.mjs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = fileURLToPath(new URL('../', import.meta.url))
const rootName = 'PineOffice-Mac'
const launch = '启动松屿工作室.command'
const output = join(project, 'output')
const archive = join(output, rootName + '.zip')
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const metadata = readJson(join(project, 'package.json'))
function save(target, bytes, executable = false) {
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, bytes, { flag: 'wx' })
  chmodSync(target, executable ? 0o755 : 0o644)
}

function copyFile(source, destination, executable = false) {
  if (!lstatSync(source).isFile()) throw Error('普通文件缺失或包含链接 · ' + source)
  save(destination, readFileSync(source), executable)
}

function copyTree(source, target, include, subpath = '') {
  const directory = join(source, subpath)
  if (!lstatSync(directory).isDirectory()) throw Error('发布目录包含链接 · ' + directory)
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    if (item.name.startsWith('.')) continue
    const path = join(subpath, item.name)
    if (!include(item, path)) continue
    if (item.isDirectory()) copyTree(source, target, include, path)
    else {
      const file = join(source, path)
      copyFile(file, join(target, path), Boolean(lstatSync(file).mode & 0o111))
    }
  }
}

function dependencies(root) {
  const layout = runtimeLayout(root)
  for (const [dest, source] of layout)
    copyTree(source, dest, (entry, path) => runtimeFile(source, entry, path))
  const manifest = Object.fromEntries(
    roots.map((name) => [name, readJson(join(root, 'node_modules', name, 'package.json')).version]),
  )
  save(
    join(root, 'package.json'),
    JSON.stringify(
      {
        name: metadata.name,
        version: metadata.version,
        private: true,
        type: 'module',
        engines: metadata.engines,
        scripts: { start: 'node dist/apps/server/main.js' },
        dependencies: manifest,
      },
      null,
      2,
    ) + '\n',
  )
  return layout
}

function notices(root, layout) {
  const runtime = [...layout.keys()]
    .map((folder) => {
      const pkg = readJson(join(folder, 'package.json'))
      return [pkg.name, pkg.version, pkg.license, relative(root, folder)].join('  ')
    })
    .sort()
  const notices = [
    'Pine Office · ' + metadata.version,
    'Runtime notices are included in each installed package.',
    'The storefront fonts are licensed under fixtures/storefront/OFL.txt.',
    '',
    ...runtime,
    '',
    'Bundled web licenses',
  ]
  const web = ['react', 'react-dom', '@phosphor-icons/react', 'three', 'zod', 'vite'].map((name) =>
    installed(project, name),
  )
  web.push(
    installed(installed(project, 'react-dom'), 'scheduler'),
    installed(installed(project, 'vite'), 'rolldown'),
  )
  for (const folder of web) {
    const pkg = readJson(join(folder, 'package.json'))
    const files = readdirSync(folder).filter((name) => licenseFile.test(name))
    if (!files.length) throw Error('缺少许可证 · ' + pkg.name)
    notices.push('', pkg.name + ' ' + pkg.version)
    for (const file of files) notices.push(readFileSync(join(folder, file), 'utf8'))
  }
  save(join(root, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n') + '\n')
}

function packageMac() {
  if (
    !existsSync(join(project, 'dist/apps/server/main.js')) ||
    !existsSync(join(project, 'dist/web/index.html'))
  )
    throw Error('请先执行 pnpm build。')
  mkdirSync(output, { recursive: true })
  const temp = mkdtempSync(join(tmpdir(), 'pine-release-'))
  const staging = mkdtempSync(join(output, '.package-'))
  const root = join(temp, rootName)
  const zip = join(staging, rootName + '.zip')
  try {
    copyFile(join(project, launch), join(root, launch), true)
    copyFile(join(project, 'README.md'), join(root, 'README.md'))
    // Only ship production outputs. Neither local data nor arbitrary files left
    // in the build directories belong in a distribution archive.
    for (const path of ['dist/apps/server', 'dist/packages/shared']) {
      copyTree(join(project, path), join(root, path), (item) =>
        item.isDirectory() ? item.name !== 'node_modules' : item.name.endsWith('.js'),
      )
    }
    copyTree(join(project, 'dist/web'), join(root, 'dist/web'), (item, path) => {
      if (item.isDirectory()) return path === 'assets' || path === 'portraits'
      return (
        path === 'index.html' ||
        path === 'mark.svg' ||
        /^assets\/(?:\w+\.es-[\w-]{8}\.js|[\w-]+\.webp)$/.test(path) ||
        /^(?:assets|portraits)\/[a-zA-Z0-9_-]+\.(?:js|css|svg|png|woff2)$/.test(path)
      )
    })
    for (const file of ['README.md', 'OFL.txt', 'index.html', 'style.css', 'trail.woff2', 'latin.woff2']) {
      const path = join('fixtures/storefront', file)
      copyFile(join(project, path), join(root, path))
    }
    const modules = dependencies(root)
    notices(root, modules)
    const options = {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: temp, LC_ALL: 'en_US.UTF-8' },
      timeout: 15000,
    }
    execFileSync('/bin/zsh', ['-n', launch], options)
    execFileSync(process.execPath, ['dist/apps/server/main.js', '--help'], options)
    execFileSync(process.execPath, ['node_modules/playwright/cli.js', '--version'], options)
    // bsdtar marks Unicode names as UTF-8 and preserves the executable bit.
    execFileSync(
      '/usr/bin/bsdtar',
      [
        '-acf',
        zip,
        '--no-mac-metadata',
        '--no-acls',
        '--no-fflags',
        '--no-xattrs',
        '--uid',
        '0',
        '--gid',
        '0',
        '--uname',
        '',
        '--gname',
        '',
        '--options',
        'zip:compression-level=8',
        rootName,
      ],
      { cwd: temp, env: { COPYFILE_DISABLE: '1', LC_ALL: 'en_US.UTF-8' } },
    )
    renameSync(zip, archive)
    console.log(
      relative(project, archive),
      (statSync(archive).size / 1048576).toFixed(2) + ' MiB',
      modules.size + ' 个运行依赖',
    )
  } finally {
    rmSync(temp, { recursive: true, force: true })
    rmSync(staging, { recursive: true, force: true })
  }
}

packageMac()
