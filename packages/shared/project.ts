import { z } from 'zod'
import { webPolicy } from './web-checks.js'

export const projectNodeImage =
  'node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f'
const safePart = (part: string) =>
  !!part &&
  !part.startsWith('.') &&
  !part.endsWith('.') &&
  part.trim() === part &&
  !/^(node_modules|__macosx)$/i.test(part) &&
  /^[\p{L}\p{M}\p{N}_@+(), ~-]+(?:\.[\p{L}\p{M}\p{N}_@+(), ~-]+)*$/u.test(part)
const local = (path: string) => path.split('/').every(safePart)
const directory = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .refine((s) => s === '.' || local(s), '使用相对目录，不允许隐藏文件、空路径或上级目录。')
const route = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(
    (s) => s === '/' || (s.startsWith('/') && local(s.slice(1).replace(/\/$/, ''))),
    '从 / 开始填写站内路径，例如 / 或 /shop/index.html。',
  )
const field = z
  .string()
  .trim()
  .max(180)
  .refine((s) => !/[\u0000-\u001f\u007f]/u.test(s))
export const projectPage = z.strictObject({
  route,
  selector: field.min(1, '请填写用于验收的元素选择器，例如 h1 或 #app。'),
  text: field,
  noOverflow: z.boolean(),
})
// Prepared by the local operator. Neither HTTP nor the agent can supply a
// command, local path, mutable image tag or dependency installation options.
export const engineeringConfig = z.strictObject({
  image: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  checks: z
    .array(z.enum(['typecheck', 'lint', 'build', 'test']))
    .min(2)
    .max(4)
    .refine(
      (xs) => new Set(xs).size === xs.length && xs.includes('test') && xs.includes('build'),
      '工程验收必须包含构建与测试，各项不能重复。',
    ),
  includeNewTests: z.literal(true).optional(),
  web: webPolicy.optional(),
})
export type EngineeringConfig = z.infer<typeof engineeringConfig>
export const projectSchema = z
  .strictObject({
    version: z.int().nonnegative(),
    enabled: z.boolean(),
    renderScripts: z.boolean().optional(),
    directory,
    build: z.boolean(),
    test: z.boolean(),
    npmLockDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    pages: z.array(projectPage).max(4),
    engineering: engineeringConfig.optional(),
  })
  .superRefine((x, ctx) => {
    if (x.engineering) {
      if (
        !x.enabled ||
        x.directory !== '.' ||
        x.npmLockDigest ||
        x.pages.length ||
        x.build ||
        x.test ||
        x.renderScripts
      )
        ctx.addIssue({ code: 'custom', message: '工程验收独立执行，不可混入预览脚本或页面。' })
      return
    }
    if (x.npmLockDigest && !x.build && !x.test)
      ctx.addIssue({ code: 'custom', message: '仅在构建或测试时可以使用 npm 离线缓存。' })
    if (x.enabled && !x.build && !x.test && !x.pages.length)
      ctx.addIssue({ code: 'custom', message: '至少添加一个页面或一项构建测试。' })
  })
export type ProjectConfig = z.infer<typeof projectSchema>
export type ProjectPage = z.infer<typeof projectPage>
export const blankPage = (): ProjectPage => ({ route: '/', selector: 'body', text: '', noOverflow: true })
export const defaultProject = (): ProjectConfig => ({
  version: 0,
  enabled: false,
  directory: '.',
  build: false,
  test: false,
  pages: [blankPage()],
})
export const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const
export function pageCase(index: number, device: (typeof viewports)[number]['name']) {
  return (index ? 'page' + (index + 1) + '.' : '') + device
}
export const webCases = viewports.map((v) => 'engineering.web.' + v.name)
export function projectRequirements(c: ProjectConfig): string[] {
  if (!c.enabled) return []
  if (c.engineering)
    return [
      ...c.engineering.checks.map((check) => 'engineering.' + check),
      ...(c.engineering.web ? webCases : []),
    ]
  return [
    ...(c.build ? ['build'] : []),
    ...(c.test ? ['test'] : []),
    ...c.pages.flatMap((_, i) => viewports.map((v) => pageCase(i, v.name))),
  ]
}
export function projectCaseLabel(id: string) {
  if (id === 'engineering.web.desktop') return '真实浏览器 · 桌面端 1440 × 900'
  if (id === 'engineering.web.mobile') return '真实浏览器 · 手机端 390 × 844'
  if (id === 'engineering.build') return '工程构建'
  if (id === 'engineering.typecheck') return '类型检查'
  if (id === 'engineering.lint') return '代码规范'
  if (id === 'engineering.test') return '工程测试'
  if (id === 'build') return 'npm 构建'
  if (id === 'test') return 'npm 测试'
  if (id === 'snapshot') return '版本完整性'
  if (id === 'rebuild') return '补丁重建'
  const match = /^(?:page([2-4])\.)?(desktop|mobile)$/.exec(id)
  if (!match) return id
  return (
    (match[1] ? '页面 ' + match[1] + ' · ' : '') +
    (match[2] === 'desktop' ? '桌面端 · 1440 × 900' : '手机端 · 390 × 844')
  )
}
export type PreviewResult = {
  name: string
  status: 'passed' | 'failed' | 'error'
  message: string
  screenshot?: boolean
}
export type PreviewRun = {
  id: string
  workspaceId: string
  rootId: string
  base: string
  config: ProjectConfig
  status: 'running' | 'completed' | 'failed'
  createdAt: number
  results: PreviewResult[]
  message: string
}
