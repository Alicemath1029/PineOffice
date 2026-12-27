#!/bin/zsh
set -eu
umask 077
cd -- "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>24||(a===24&&b>=14)?0:1)"; then
  print '请安装 Node.js 26 后重新打开松屿工作室。'
  exit 1
fi
if ! /usr/bin/git --version >/dev/null; then
  print '请先安装 macOS 命令行开发工具，以便创建独立 Git 副本。'
  exit 1
fi
if [[ ! -f dist/apps/server/main.js || ! -f dist/web/index.html || ! -f node_modules/playwright/cli.js ]]; then
  if [[ ! -f pnpm-lock.yaml ]]; then
    print '运行文件不完整，请重新解压完整的 PineOffice-Mac.zip。'
    exit 1
  fi
  print '首次启动源码版，正在安装已锁定的依赖并构建网页。'
  if command -v pnpm >/dev/null; then
    PineBuilder=(pnpm)
  else
    PineBuilder=(npx --yes pnpm@11.25.0)
  fi
  "${PineBuilder[@]}" install --frozen-lockfile
  "${PineBuilder[@]}" run build
fi
if ! node --input-type=module -e "import {chromium} from 'playwright'; const b=await chromium.launch({chromiumSandbox:true}); await b.close()" 2>/dev/null; then
  print '正在准备页面验收所用的 Chromium。'
  node node_modules/playwright/cli.js install --only-shell chromium
fi
exec node dist/apps/server/main.js --port 0 --open "$@"
