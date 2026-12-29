import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { ensure } from './store/index.js'
import type { Grant } from './domain/offices.js'

export function projectPath(path: string) {
  let parent = resolve(path)
  const rest: string[] = []
  while (!existsSync(parent)) {
    ensure(
      parent !== dirname(parent) && !lstatSync(parent, { throwIfNoEntry: false }),
      '无法识别数据目录。',
    )
    rest.unshift(basename(parent))
    parent = dirname(parent)
  }
  return join(realpathSync(parent), ...rest)
}
function nested(a: string, b: string) {
  return a === b || a.startsWith(b + sep) || b.startsWith(a + sep)
}
export function preflight(data: string, grants: Grant[]) {
  const target = projectPath(data)
  ensure(target !== realpathSync(homedir()) && target !== sep, '请选择独立的数据目录。')
  for (const item of grants) {
    const root = realpathSync(item.path)
    ensure(root !== sep && !nested(root, target), '请在项目仓库以外选择独立的数据目录。')
  }
}
