// Build after scripts/package-mac.mjs. All test launches use isolated data,
// a random loopback port and offline mode. Local builds never submit anything.
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nodeRuntime, runtimeVersion } from './desktop-runtime.mjs'
import { signer } from './desktop-release.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const desktop = join(project, 'desktop')
const output = join(project, 'output')
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const version = json(join(project, 'package.json')).version
if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
  throw Error('需要 Apple 芯片或 Intel Mac。')
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('桌面发行版需要三段数字版本号。')
if (!existsSync(join(output, 'PineOffice-Mac.zip'))) throw Error('请先运行 node scripts/package-mac.mjs。')
const release = process.env.PINE_RELEASE_BUILD === '1'
const signing = release
  ? signer(process.env.PINE_RELEASE_REPOSITORY, process.env.PINE_RELEASE_PRIVATE_KEY)
  : null
const identity = release ? process.env.PINE_SIGN_IDENTITY : '-'
const profile = process.env.PINE_NOTARY_PROFILE
if (release && (!/^Developer ID Application: /.test(identity || '') || !profile))
  throw Error('正式构建必须配置 Developer ID Application 身份和公证配置。')
const platform = process.arch === 'arm64' ? 'arm64' : 'x86_64'
const base = 'PineOffice-' + version + '-' + process.arch
const stage = mkdtempSync(join(tmpdir(), 'pine-desktop-'))
const volume = join(stage, 'volume')
const app = join(volume, '松屿工作室.app')
const contents = join(app, 'Contents')
const mac = join(contents, 'MacOS')
const resources = join(contents, 'Resources')
const root = join(resources, 'studio')
const executable = join(mac, 'PineOffice')
const node = join(mac, 'node')
const image = join(stage, base + '.dmg')
const manifest = 'PineOffice-' + process.arch + '.json'
const run = (file, args, options = {}) =>
  execFileSync(file, args, {
    env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      HOME: homedir(),
      TMPDIR: tmpdir(),
      LANG: 'en_US.UTF-8',
      COPYFILE_DISABLE: '1',
    },
    timeout: 300_000,
    ...options,
  })
function sign(file, entitlements) {
  run('/usr/bin/codesign', [
    '--force',
    '--sign',
    identity,
    release ? '--timestamp' : '--timestamp=none',
    ...(file.endsWith('.dmg') ? [] : ['--options', 'runtime']),
    ...(entitlements ? ['--entitlements', join(desktop, entitlements + '.entitlements')] : []),
    file,
  ])
}
function notarize(file, artifact) {
  if (!release) return
  run('/usr/bin/xcrun', ['notarytool', 'submit', file, '--keychain-profile', profile, '--wait'], {
    timeout: 1800000,
  })
  run('/usr/bin/xcrun', ['stapler', 'staple', artifact])
  run('/usr/bin/xcrun', ['stapler', 'validate', artifact])
}
function copyWeb() {
  run('/usr/bin/bsdtar', ['-xf', join(output, 'PineOffice-Mac.zip'), '-C', stage])
  const extracted = join(stage, 'PineOffice-Mac')
  const pkg = json(join(extracted, 'package.json'))
  if (pkg.version !== version) throw Error('压缩包版本已变，请重新生成 PineOffice-Mac.zip。')
  const entry = join('dist', 'apps', 'server', 'main.js')
  if (!readFileSync(join(extracted, entry)).equals(readFileSync(join(project, entry))))
    throw Error('服务构建已改变，请重新打包。')
  renameSync(extracted, root)
  rmSync(join(root, '启动松屿工作室.command'))
  copyFileSync(join(desktop, 'supervisor.mjs'), join(root, 'supervisor.mjs'))
  for (const file of readdirSync(root, { recursive: true })) {
    const stat = lstatSync(join(root, file))
    if (!stat.isFile() && !stat.isDirectory()) throw Error('运行依赖中存在链接或设备文件。')
  }
}
function copyBrowser() {
  const targets = json(join(root, 'node_modules/playwright-core/browsers.json')).browsers
  const revision = targets.find((entry) => entry.name === 'chromium-headless-shell').revision
  if (!/^\d+$/.test(revision)) throw Error('Playwright 浏览器版本无效。')
  const name = 'chromium_headless_shell-' + revision
  const cache = resolve(
    process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), 'Library/Caches/ms-playwright'),
  )
  const folder = 'chrome-headless-shell-mac-' + (process.arch === 'arm64' ? 'arm64' : 'x64')
  const source = join(cache, name, folder)
  if (!existsSync(join(source, 'chrome-headless-shell')))
    throw Error('缺少同版本 Chromium，请运行 pnpm exec playwright install --only-shell chromium。')
  const dest = join(resources, 'browsers', name, folder)
  mkdirSync(dest, { recursive: true })
  for (const file of readdirSync(source, { recursive: true })) {
    const stat = lstatSync(join(source, file))
    if (!stat.isFile() && !stat.isDirectory()) throw Error('浏览器运行时含链接或设备文件。')
    if (
      !file.includes('/') &&
      !/^(?:chrome-headless-shell|ABOUT|LICENSE\.headless_shell|PrivacySandboxAttestationsPreloaded|resources|[A-Za-z0-9_.-]+\.(?:pak|dat|bin|json|dylib))$/.test(
        file,
      )
    )
      throw Error('发现浏览器安装目录中不识别的文件，请使用干净的缓存。')
  }
  cpSync(source, dest, { recursive: true })
  if (!existsSync(join(dest, 'LICENSE.headless_shell'))) throw Error('浏览器许可证缺失。')
  for (const file of readdirSync(dest)) {
    if (file.endsWith('.dylib')) sign(join(dest, file))
  }
  sign(join(dest, 'chrome-headless-shell'), 'runtime')
  writeFileSync(join(dest, '..', 'INSTALLATION_COMPLETE'), '')
}
function icon() {
  const icons = join(stage, 'PineOffice.iconset')
  mkdirSync(icons)
  // Set SVG viewport before rasterization to preserve the source vector edges.
  const svg = readFileSync(join(root, 'dist/web/mark.svg'), 'utf8').replace(
    'viewBox=',
    'width="1024" height="1024" viewBox=',
  )
  const master = join(stage, 'icon.svg')
  writeFileSync(master, svg)
  for (const size of [16, 32, 128, 256, 512])
    for (const scale of [1, 2]) {
      const dest = join(icons, 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png')
      run('/usr/bin/sips', [
        '-s',
        'format',
        'png',
        '-z',
        String(size * scale),
        String(size * scale),
        master,
        '--out',
        dest,
      ])
    }
  run('/usr/bin/iconutil', ['-c', 'icns', icons, '-o', join(resources, 'PineOffice.icns')])
}
function bundle() {
  mkdirSync(mac, { recursive: true })
  mkdirSync(resources)
  copyWeb()
  const info = {
    CFBundleExecutable: 'PineOffice',
    CFBundlePackageType: 'APPL',
    CFBundleName: '松屿工作室',
    CFBundleDisplayName: '松屿工作室',
    CFBundleIconFile: 'PineOffice',
    CFBundleIdentifier: 'studio.pineoffice.mac',
    CFBundleDevelopmentRegion: 'zh_CN',
    CFBundleVersion: version,
    CFBundleShortVersionString: version,
    LSMinimumSystemVersion: '13.0',
    NSHighResolutionCapable: true,
    NSSupportsAutomaticGraphicsSwitching: true,
    NSPrincipalClass: 'NSApplication',
    LSMultipleInstancesProhibited: true,
    NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    NSMicrophoneUsageDescription: '你启用语音输入时，工作室需要通过麦克风接收你的口述。',
    NSSpeechRecognitionUsageDescription: '你主动使用语音输入时，工作室将口述转为任务文字。',
    PineReleaseKey: signing?.publicKey ?? '',
    PineReleaseRepository: signing?.repository ?? '',
    PineArchitecture: process.arch,
    PineTeam: release ? identity.match(/\(([A-Z0-9]{10})\)$/)?.[1] : '',
  }
  if (release && !info.PineTeam) throw Error('正式签名标识缺少 Apple 团队编号。')
  const file = join(contents, 'Info.plist')
  writeFileSync(file, JSON.stringify(info))
  run('/usr/bin/plutil', ['-convert', 'xml1', file])
  icon()
  run('/usr/bin/xcrun', [
    'swiftc',
    '-swift-version',
    '5',
    '-parse-as-library',
    '-O',
    '-target',
    platform + '-apple-macosx13.0',
    ...['Trust.swift', 'Updates.swift', 'Office.swift'].map((f) => join(desktop, f)),
    '-o',
    executable,
  ])
  const helper = join(mac, 'PineOfficeInstaller')
  run('/usr/bin/xcrun', [
    'swiftc',
    '-swift-version',
    '5',
    '-parse-as-library',
    '-O',
    '-target',
    platform + '-apple-macosx13.0',
    join(desktop, 'Trust.swift'),
    join(desktop, 'Installer.swift'),
    '-o',
    helper,
  ])
  sign(helper)
  nodeRuntime(stage, node, resources)
  sign(node, 'runtime')
  copyBrowser()
  // A first launch lets Playwright validate the host and create its
  // DEPENDENCIES_VALIDATED marker. Seal the bundle only after this step.
  smokeBrowser(app, true)
  sign(app, 'office')
  checkSignature(app)
  if (release) {
    const zip = join(stage, 'PineOffice.zip')
    run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip])
    notarize(zip, app)
  }
}

function checkSignature(application) {
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', application])
}
function smokeBrowser(application, preflight = false) {
  const appNode = join(application, 'Contents/MacOS/node')
  const appResources = join(application, 'Contents/Resources')
  const env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: stage,
    TMPDIR: stage,
    LANG: 'en_US.UTF-8',
    PINE_OFFLINE: '1',
    PINE_DATA: join(stage, preflight ? 'unused' : 'installed-smoke'),
    PLAYWRIGHT_BROWSERS_PATH: join(appResources, 'browsers'),
  }
  if (run(appNode, ['--version'], { env }).toString().trim() !== 'v' + runtimeVersion)
    throw Error('安装包 Node 版本不匹配。')
  run(
    appNode,
    [
      '--input-type=module',
      '--eval',
      `
    import {chromium} from 'playwright'
    const browser = await chromium.launch({headless:true,chromiumSandbox:true})
    try {
      const page=await browser.newPage()
      await page.setContent('<h1>松屿</h1>')
      if(await page.locator('h1').textContent()!=='松屿')throw Error('浏览器检查失败')
    }finally{await browser.close()}
  `,
    ],
    { cwd: join(appResources, 'studio'), env, timeout: 40000 },
  )

  if (preflight) return
  for (const storage of ['layerfs', 'git']) {
    const data = join(stage, 'installed-smoke-' + storage)
    const testEnv = { ...env, PINE_DATA: data }
    if (storage === 'git') testEnv.PINE_STORAGE = 'git'
    else if (process.env.PINE_LAYERFS_BIN) testEnv.PINE_LAYERFS_BIN = process.env.PINE_LAYERFS_BIN
    const response = run(join(application, 'Contents/MacOS/PineOffice'), ['--verify'], {
      cwd: stage,
      env: testEnv,
      timeout: 60000,
    })
    if (!response.toString().includes('verification passed'))
      throw Error(storage + ' 原生窗口登录检查失败。')
    if (!statSync(join(data, 'studio.sqlite')).size) throw Error('原生应用未使用独立测试数据目录。')
    console.log(storage + ' · 原生应用登录并读取内置项目基线通过')
  }
}
function verifyImage() {
  // Mount separately from the recursively cleaned staging directory. A failed
  // detach must never turn a cleanup into a walk over a still-mounted image.
  const mount = mkdtempSync(join(tmpdir(), 'pine-image-'))
  const installed = join(stage, '独立安装校验', '松屿工作室.app')
  let attached = false
  try {
    run('/usr/bin/hdiutil', [
      'attach',
      image,
      '-readonly',
      '-nobrowse',
      '-noautoopen',
      '-mountpoint',
      mount,
    ])
    attached = true
    if (readlinkSync(join(mount, 'Applications')) !== '/Applications')
      throw Error('应用程序快捷方式不正确。')
    const source = join(mount, '松屿工作室.app')
    checkSignature(source)
    run('/usr/bin/ditto', [source, installed])
  } finally {
    if (attached) run('/usr/bin/hdiutil', ['detach', mount])
    if (existsSync(mount)) rmdirSync(mount)
  }
  checkSignature(installed)
  const expected = join(project, 'dist/web')
  const actual = join(installed, 'Contents/Resources/studio/dist/web')
  const files = (dir) =>
    readdirSync(dir, { recursive: true })
      .filter((file) => lstatSync(join(dir, file)).isFile())
      .sort()
  const web = files(expected)
  if (
    JSON.stringify(web) !== JSON.stringify(files(actual)) ||
    web.some((path) => !readFileSync(join(expected, path)).equals(readFileSync(join(actual, path))))
  )
    throw Error('已安装应用与 dist/web 的静态资源不一致。')
  smokeBrowser(installed)
  checkSignature(installed)
  console.log(
    '已挂载并独立安装到临时目录。' +
      web.length +
      ' 个静态资源、Chromium、WKWebView 离线登录和启动前后签名验证通过。',
  )
}
try {
  bundle()
  symlinkSync('/Applications', join(volume, 'Applications'))
  run('/usr/bin/hdiutil', [
    'create',
    '-volname',
    '松屿工作室',
    '-srcfolder',
    volume,
    '-format',
    'UDZO',
    '-fs',
    'HFS+',
    image,
  ])
  if (release) {
    sign(image)
    notarize(image, image)
  }
  run('/usr/bin/hdiutil', ['verify', image])
  verifyImage()
  if (signing) {
    writeFileSync(join(stage, manifest), await signing.manifest(image, version, process.arch))
    renameSync(join(stage, manifest), join(output, manifest))
  }
  const dest = join(output, base + '.dmg')
  renameSync(image, dest)
  console.log(
    relative(project, dest),
    (statSync(dest).size / 1048576).toFixed(2) + ' MiB',
    release ? '正式签名与公证' : '本机 ad-hoc 签名',
  )
} finally {
  rmSync(stage, { recursive: true, force: true })
}
