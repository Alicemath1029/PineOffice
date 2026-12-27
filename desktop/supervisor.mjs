// The app keeps stdin open. If the native shell exits or crashes, the kernel
// closes its end of the pipe and the server runs its usual graceful shutdown.
process.stdin.once('end', () => process.kill(process.pid, 'SIGTERM'))
process.stdin.resume()
process.stdin.unref?.()
await import('./dist/apps/server/main.js')
