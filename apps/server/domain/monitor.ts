import { redact } from '../store/index.js'
import type { ScreenFrame } from '../../../packages/shared/index.js'

// Only short excerpts go to the same authenticated office. No stdin, shell
// arguments, raw stdout, hidden files or provider notifications are stored.
const privateLine =
  /(?:-----BEGIN|secret|password|access[_-]?key|token|api[_-]?key|authorization|cookie|bearer|[A-Za-z0-9_+\/-]{45,})/i
export function excerpt(raw: string) {
  let hidden = false
  const lines: string[] = []
  for (const line of raw.slice(0, 64000).split('\n')) {
    if (line.startsWith('diff --git '))
      hidden = /(?:\/\.|\.pem|credentials|private|secret|\.key\b|\.env|\.p12\b|\.crt\b|binary files)/i.test(
        line,
      )
    if (hidden || /^(?:index |GIT binary patch)/.test(line)) continue
    lines.push(privateLine.test(line) ? '•••' : redact(line.slice(0, 250)))
    if (lines.length >= 120) break
  }
  return lines.join('\n').slice(0, 12_000)
}
export class Monitors {
  private frames = new Map<string, ScreenFrame>()
  push(id: string, frame: Partial<ScreenFrame>) {
    const old = this.frames.get(id)
    const code = frame.code ? excerpt(frame.code) : (old?.code ?? '')
    const line = frame.terminal && excerpt(frame.terminal)
    const terminal = [old?.terminal, line].filter(Boolean).join('\n').slice(-4000)
    this.frames.delete(id)
    this.frames.set(id, { terminal, code })
    if (this.frames.size > 48) this.frames.delete(this.frames.keys().next().value!)
  }
  get(id: string) {
    return this.frames.get(id) ?? { terminal: '', code: '' }
  }
}
