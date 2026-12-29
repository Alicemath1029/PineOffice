// Never return Playwright logs: they include local paths and process arguments.
export function browserLaunchFailure(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  if (
    /bootstrap_check_in .*MachPortRendezvousServer.*Permission denied|spawn .*?(EPERM|EACCES)|No usable sandbox/i.test(
      message,
    )
  )
    return '运行环境拒绝启动隔离浏览器。请在允许 Chromium 沙箱运行的主机上重试。'
  if (/FATAL:.*sandbox_parameters_mac\.mm/.test(message))
    return 'Chromium 在初始化 macOS 沙箱时退出，请检查运行环境和系统权限。'
  if (/Executable doesn't exist/i.test(message))
    return '未找到浏览器，请运行 pnpm exec playwright install chromium。'
  return '无法启动隔离浏览器，请检查 Playwright Chromium 和系统依赖。'
}
