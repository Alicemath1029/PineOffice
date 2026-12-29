// Run as a Node preload. This covers eager imports as well as optional paths
// being accidentally loaded by a default office, even on hosts with Git.
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/(?:^|\/)(?:git|git-cli|git-backend)\.[tj]s$/.test(specifier))
      throw new Error('Git adapter is disabled for this test')
    return nextResolve(specifier, context)
  },
})
