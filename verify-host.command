#!/bin/zsh
# Run from the source checkout on a macOS test host. No installs or privilege changes.
set -eu
umask 077
cd -- "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
local_cli="$PWD/.tools/layerfs-v2.0.1/bin/layerfs"
if [[ -z "${PINE_LAYERFS_BIN:-}" && -x "$local_cli" ]]; then
  export PINE_LAYERFS_BIN="$local_cli"
fi
mkdir -p test-results
report=$(mktemp -d "$PWD/test-results/host.XXXXXX")
export CLANG_MODULE_CACHE_PATH="${CLANG_MODULE_CACHE_PATH:-$report/clang}"
export PINE_REQUIRE_LOOPBACK=1
unset PINE_LAYERFS_LIVE
print "宿主验证日志 $report"
failed=0
native_browser() {
  node_modules/.bin/vite build apps/web --outDir "$report/web" || return $?
  env PINE_LAYERFS_LIVE=1 PINE_LAYERFS_TEST_WEB="$report/web" \
    NODE_OPTIONS="${NODE_OPTIONS:-} --import ./tests/workspace/without-git.mjs" \
    node_modules/.bin/playwright test -c tests/browser/playwright.config.ts \
    layerfs.spec.ts goals.spec.ts learning.spec.ts --project=desktop --output="$report/browser" --reporter=list
}
check_suite() {
  local name=$1 log="$report/$1.log" result=0
  shift
  print "正在执行 $name"
  "$@" >"$log" 2>&1 || result=$?
  if (( result == 0 )); then
    case "$name" in
      真实存储|真实挂载)
        # An empty --test-name-pattern match can count the test file itself as a pass.
        awk -v group="$name" '
          BEGIN { minimum=(group == "真实存储" ? 6 : 14) }
          $0 ~ "^ok [0-9]+ - LayerFS · " group { ran++ }
          /^ok [0-9]+ - LayerFS · 真实挂载 · 版本化目标并行交付/ { goals++ }
          /^ok [0-9]+ - LayerFS · 真实挂载 · 策略试用保留完整检查/ { learning++ }
          /^# pass / { passed=$3 }
          /^# skipped / { skipped=$3 }
          END { exit !(ran >= minimum && ran == passed && skipped == 0 && (group == "真实存储" || (goals && learning))) }
        ' "$log" || result=1 ;;
      浏览器)
        grep -Eq '(^|[^0-9])([4-9]|[1-9][0-9]+) passed' "$log" &&
          grep -Fq 'LayerFS · 研发目标重新规划、授权、自动返工与人工复核' "$log" &&
          grep -Fq 'LayerFS · 策略改进离线评测、人工试用与撤回' "$log" || result=1 ;;
      *)
        grep -Eq '^# pass [1-9][0-9]*$' "$log" || result=1 ;;
    esac
    if (( result != 0 )); then
      print '未确认预期用例已执行通过，请检查日志。' >>"$log"
    fi
  fi
  if (( result != 0 )); then
    failed=1
    grep -A 12 '^not ok ' "$log" || tail -n 20 "$log"
  fi
  print "$name exit=$result" | tee -a "$report/summary.log"
  grep -E '^# (tests|pass|fail|cancelled|skipped) |[0-9]+ passed' "$log" | tee -a "$report/summary.log" || true
}
live_suite() {
  check_suite "$1" env PINE_LAYERFS_LIVE=1 node --import tsx \
    --import ./tests/workspace/without-git.mjs --test --test-reporter=tap \
    --test-name-pattern="$1" tests/workspace/layer.test.ts tests/workspace/backup.test.ts "${@:2}"
}
live_suite 真实存储 tests/workspace/lifecycle.test.ts
live_suite 真实挂载 tests/workspace/interrupt.test.ts tests/workspace/integration.test.ts tests/workspace/goals.test.ts tests/workspace/learning.test.ts
check_suite 浏览器 native_browser
check_suite 严格回归 node --import tsx --test --test-reporter=tap \
  bridge.test.mjs docs/contracts/schema.test.mjs tests/*/*.test.ts
print "汇总 $report/summary.log"
exit "$failed"
