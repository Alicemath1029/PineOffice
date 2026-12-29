# 松屿工作室桌面版

桌面和浏览器使用同一套 Web 工作台。Mac 版保留文件夹选择、系统通知、下载、更新和本机服务的生命周期管理。选择「窗口 → 在浏览器中打开本地工作室」可在默认浏览器操作同一服务，桌面窗口继续可用。该菜单只通过父子进程的私有管道索取一次性回环入口，每次打开都重新签发。

退出应用会停止该本地服务。若要离开电脑后仍能在手机跟进任务，使用[服务器部署](../deploy/host/README.md)的 HTTPS 地址。桌面不会将本机数据同步到服务器。

## 本机打包

在 Apple 芯片或 Intel Mac 上安装 Xcode 命令行工具、Node 24.14 以上版本、pnpm 11，再执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install --only-shell chromium
pnpm run build
node scripts/package-mac.mjs
node scripts/desktop-mac.mjs
```

输出在 `output/PineOffice-版本号-架构.dmg`。双击磁盘映像，将松屿工作室拖入 Applications。本机开发构建采用 ad-hoc 签名，没有 Apple 公证或在线更新。对外分发请用正式签名构建。首次构建从 [Node 官方发行目录](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) 下载独立运行时并校验预置 SHA-256。可通过 `PINE_NODE_ARCHIVE` 指定对应架构的官方 tar.gz 在离线环境中构建。Chromium 取自与锁文件匹配的 [Playwright 本地缓存](https://playwright.dev/docs/browsers)，保留浏览器与 Node 许可证。打包前需准备 LayerFS 2.0.1 和兼容测试所需的 Git，可通过绝对路径 `PINE_LAYERFS_BIN` 指定 LayerFS。压缩包检查会验证默认启动和重启后的示例项目基线。磁盘映像检查将应用复制到临时目录，用独立数据分别启动默认模式与 Git 模式，验证 Chromium、隐藏的 WKWebView 登录、示例项目读取和启动前后签名。

## 在 Mac 上使用

应用面向 macOS 13 及以上版本，使用内置 Node、Chromium 和系统 WebKit。本分支的下一版使用外部 LayerFS 2.0.1，使用旧库兼容或导入 Git 时才需要安装 Git。主窗口启动仅监听本机的独立服务，退出窗口会通知服务停止。本分支默认目录为 `~/.pine-office-v3`，与同版本终端共用。已发行的 Git 版本沿用 `~/.pine-office`，需要打开旧库时显式设置 `PINE_STORAGE=git`。两种模式应使用不同的数据目录。请勿同时启动两个实例。需要指定其他数据目录时，可在启动桌面可执行文件前设置绝对路径 `PINE_DATA`。设置 `PINE_OFFLINE=1` 可禁用模型调用。

菜单中的系统通知需要你主动开启。通知只显示任务状态，不含项目名称与正文。麦克风仅允许本机主窗口向系统申请权限，实际语音识别能力取决于 WebKit 和系统设置。下载交付文件时可选择保存路径，项目中心的仓库管理使用系统原生文件夹选择器。来自 Finder 的进程不一定继承终端环境变量。CLI 可以安装在 `/opt/homebrew/bin`、`/usr/local/bin` 或 `~/.local/bin`。Claude Code 与 Gemini CLI 只接收对应的专用 API 密钥，各自在独立临时目录运行。

## 签名与更新

正式包固定发行仓库和 Ed25519 公钥。默认关闭自动更新。手动点击“检查更新”会请求 GitHub 最新版本清单。应用使用 [CryptoKit](https://developer.apple.com/documentation/cryptokit/curve25519/signing/publickey) 验签，核对架构、版本递增、仓库及文件名。选择下载位置后再验证长度和 SHA-256。验证通过才会打开磁盘映像，由你退出旧应用并拖入新版。正式签名版可以从菜单中启用自动更新。启用后，启动时自动检查并下载通过验证的新版，退出时独立签名助手等待服务与应用都停止，再次验证磁盘映像、开发者团队、签名身份、公证、版本与公钥，原子交换应用目录并保留旧版。仅支持位于可写的 /Applications 或用户 Applications 目录中的应用。权限不足时保留原版本，下次启动提示手动安装。可通过“显示更新回滚副本”在 Finder 中找到原版本，退出后手动替换回去。升级应用前建议从数据管理保存快照，应用备份仅包含程序，旧版可能不支持新版数据库。旧版已嵌入的公钥需要保持不变，换钥须通过可信渠道重新安装。

默认 CI 只在手动触发或桌面相关拉取请求中验证双架构构建，不发布产物。要启用正式发布，请保护 `v*` 标签、限制可建标签的成员，并按 [Apple 公证要求](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) 与 [GitHub macOS 签名指引](https://docs.github.com/en/actions/how-tos/deploy/deploy-to-third-party-platforms/sign-xcode-applications) 配置仓库。

| 配置                                                  | 内容                                                   |
| ----------------------------------------------------- | ------------------------------------------------------ |
| Secrets `APPLE_P12`、`APPLE_P12_PASSWORD`             | Developer ID Application 的 p12 文件 Base64 和导出密码 |
| Secret `PINE_SIGN_IDENTITY`                           | 完整 Developer ID Application 签名标识                 |
| Secrets `APPLE_ID`、`APPLE_TEAM_ID`、`APPLE_PASSWORD` | Apple 公证账号、团队标识及 App 专用密码                |
| Secret `PINE_RELEASE_PRIVATE_KEY`                     | 单独保管的 Ed25519 PKCS#8 DER 私钥 Base64              |
| Variable `PINE_RELEASE`                               | 明确设置为 `enabled` 后启用版本标签发布                |

在可信离线环境生成更新密钥并备份。不要将密钥写入仓库或 CI 日志。仅在标签 `vX.Y.Z` 与 `package.json` 版本一致时，发布工作流才会使用临时钥匙串分别构建和公证两个架构。两份签名与验证都完成后统一建立 GitHub Release。自动检查需要公开可访问的发行文件。
