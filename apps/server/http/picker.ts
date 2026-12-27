import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Problem } from '../store/index.js'

// Path and access are picked locally. Web clients cannot submit a path, process,
// AppleScript source, label or dialog prompt. Cancel and timeout do not grant access.
const choose = `on run argv
  try
    set scopeLabel to item 1 of argv
    set theFolder to choose folder with prompt ("选择已提交的 Git 仓库 · " & scopeLabel)
    set pickedPath to POSIX path of theFolder
    display dialog (pickedPath & return & return & scopeLabel & return & "本次启动期间生效。真实派单会向模型提供代码，Git 写入还需确认。") with title "松屿工作室 · 核对仓库" buttons {"取消", "允许"} default button "取消" cancel button "取消"
    return pickedPath
  on error number -128
    return ""
  end try
end run`
export async function pickOnMac(write: boolean) {
  try {
    const { stdout } = await promisify(execFile)(
      '/usr/bin/osascript',
      ['-e', choose, '--', write ? '允许修改副本及经确认的 Git 操作' : '只读访问'],
      { timeout: 110_000, maxBuffer: 16384, encoding: 'utf8' },
    )
    const path = stdout.replace(/\n$/, '')
    if (!path) return null
    if (!path.startsWith('/') || /[\x00-\x1f]/.test(path)) throw new Error()
    return path
  } catch {
    throw new Problem('文件夹选择超时或系统未授权，请重试或通过启动参数登记。')
  }
}
