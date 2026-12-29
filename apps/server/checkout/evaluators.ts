import { projectRequirements, type ProjectConfig } from '../../../packages/shared/project.js'
import type { Evaluator } from '../domain/evaluation.js'
import { verifyProject } from './project.js'
import { verify } from './verify.js'

export const projectEvaluator: Evaluator<ProjectConfig> = {
  requirements: projectRequirements,
  run: ({ cwd, output, isolation, progress, signal, mobileFirst }, policy) =>
    verifyProject(cwd, output, policy, isolation, progress, signal, mobileFirst),
}
export const sampleEvaluator: Evaluator<undefined> = {
  requirements: () => ['desktop', 'mobile'],
  run: ({ cwd, output, progress, signal, mobileFirst }) =>
    verify(cwd, output, progress, signal, mobileFirst),
}
