import { z } from 'zod'

export const isolationPolicy = z
  .strictObject({
    version: z.int().nonnegative(),
    ai: z.enum(['local', 'container']),
    requireContainer: z.boolean(),
    memoryMB: z.int().min(384).max(4096),
    cpus: z.int().min(1).max(4),
    timeoutSec: z.int().min(15).max(300),
    workMB: z.int().min(64).max(2048),
  })
  .refine((p) => !p.requireContainer || p.ai === 'container', '强制隔离需要启用容器处理模型任务。')
  .refine((p) => p.workMB <= p.memoryMB - 256, '请为运行时和临时目录预留至少 256 MiB 内存。')
export type IsolationPolicy = z.infer<typeof isolationPolicy>
export const defaultIsolation = (): IsolationPolicy => ({
  version: 0,
  ai: 'local',
  requireContainer: false,
  memoryMB: 768,
  cpus: 1,
  timeoutSec: 105,
  workMB: 384,
})
export const configureIsolation = z.strictObject({ commandId: z.uuid(), policy: isolationPolicy })
