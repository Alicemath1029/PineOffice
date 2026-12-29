// All offsets are host-only UTF-16 indices into the exact validated text.
// A fragment boundary must never become editable source.
export type Excerpts = Map<string, { start: number; end: number }[]>
export type Focus = { limit: number; required: string[]; reviewNote?: string }
const size = (v: unknown) => JSON.stringify(v).replaceAll('@', '\\u0040').length + 1

export function sourceView(path: string, content: string, excerpts?: Excerpts) {
  const ranges = excerpts?.get(path)
  return ranges
    ? {
        path,
        excerpts: ranges.map(({ start, end }) => ({
          line: content.slice(0, start).split('\n').length,
          content: content.slice(start, end),
        })),
      }
    : { path, content }
}

function rangesFor(content: string, words: string[], limit: number, rows?: Set<number>) {
  const lines = content.split('\n')
  const matches: { score: number; offset: number }[] = []
  let offset = 0
  for (const [index, line] of lines.entries()) {
    const score = rows?.has(index + 1)
      ? Infinity
      : words.reduce((s, w) => s + (line.includes(w) ? Math.min(20, w.length) : 0), 0)
    if (score) matches.push({ score, offset })
    offset += line.length + 1
  }
  matches.sort((a, b) => b.score - a.score || a.offset - b.offset)
  const points = [0]
  for (const { offset } of matches) {
    if (points.every((p) => Math.abs(p - offset) > limit / 5)) points.push(offset)
    if (points.length === 4) break
  }
  const span = Math.floor(limit / points.length)
  const ranges: { start: number; end: number }[] = []
  for (const p of points.sort((a, b) => a - b)) {
    const start = Math.max(0, p - Math.floor(span / 3))
    const end = Math.min(content.length, start + span)
    const a = start ? content.indexOf('\n', start) + 1 : 0
    const b = end === content.length ? end : content.lastIndexOf('\n', end - 1) + 1
    if (a >= b || a < start) continue
    const last = ranges.at(-1)
    if (last && a <= last.end) last.end = Math.max(last.end, b)
    else ranges.push({ start: a, end: b })
  }
  return ranges
}

export function selectSources(candidates: Map<string, string>, prompt: string, focus: Focus) {
  const files = new Map<string, string>()
  const excerpts: Excerpts = new Map()
  // A verified file:line diagnostic can arrive after the repository summary.
  // It only ranks paths already present in the filtered text snapshot.
  const locations = new Map<string, Set<number>>()
  if (!focus.required.length) {
    for (const [, path, line] of prompt.matchAll(
      /([\p{L}\p{N}_@./-]{1,160}\.[cm]?[jt]sx?):(\d{1,8}):\d{1,8}\b/gu,
    )) {
      if (!candidates.has(path) || !Number(line)) continue
      const rows = locations.get(path) ?? new Set<number>()
      if (rows.size < 3) rows.add(Number(line))
      locations.set(path, rows)
      if (locations.size === 4) break
    }
  }
  const references = [...prompt.matchAll(/#([a-zA-Z_$][\w$-]{1,70})/g)].map((m) => m[1]).slice(0, 12)
  const request = prompt.split('仓库索引仅供定位', 1)[0]
  const tokens = prompt.match(/[a-zA-Z_$][\w$-]{3,70}|[\p{Script=Han}]{2,8}/gu) ?? []
  const terms = [...new Set([...references, ...tokens])].slice(0, 48)
  const sorted = [...candidates]
    .map(([path, content]) => {
      const named = locations.has(path) ? 0 : prompt.indexOf(path)
      const symbol = references.findIndex((name) => content.includes(name))
      return {
        path,
        content,
        priority: focus.required.includes(path)
          ? -1
          : named >= 0 && named < request.length
            ? named
            : symbol >= 0
              ? request.length + symbol
              : named >= 0
                ? named + references.length
                : Infinity,
      }
    })
    .sort(
      (a, b) =>
        a.priority - b.priority ||
        Number(locations.has(b.path)) - Number(locations.has(a.path)) ||
        Number(/\.[cm]?[jt]sx?$/.test(b.path)) - Number(/\.[cm]?[jt]sx?$/.test(a.path)),
    )
  let remaining = focus.limit
  let originalBytes = 0
  const explicit = sorted.filter((f) => f.priority >= 0 && f.priority < request.length).length
  const count = focus.required.length || (explicit ? Math.min(8, Math.max(3, explicit)) : 3)
  for (const { path, content, priority } of sorted) {
    if (files.size >= count || remaining < 32) break
    if (!Number.isFinite(priority) && files.size && content.length > 8000) continue
    const bytes = Buffer.byteLength(content)
    if (originalBytes + bytes > 1024 * 1024) continue
    let used = size({ path, content })
    if (
      used > remaining ||
      (priority !== -1 &&
        explicit > files.size + 1 &&
        used > remaining - 3000 * (explicit - files.size - 1))
    ) {
      if (!Number.isFinite(priority) || priority === -1 || remaining < 1200) continue
      const target = Math.min(21000, Math.floor(remaining * 0.68))
      const local = [...prompt.matchAll(/([\w./-]+)#([\w$-]+)/g)]
        .filter((m) => m[1] === path)
        .map((m) => m[2])
      const ranges = rangesFor(content, local.length ? local : terms, target, locations.get(path))
      if (!ranges.length) continue
      excerpts.set(path, ranges)
      used = size(sourceView(path, content, excerpts))
      if (used > remaining) {
        excerpts.delete(path)
        continue
      }
    }
    files.set(path, content)
    originalBytes += bytes
    remaining -= used
  }
  // A repair may restore a dependency to its original contents, removing
  // it from the diff. Only spend spare review space on explicitly cited,
  // already filtered files. A reference never displaces a required change.
  if (focus.reviewNote && focus.required.length && focus.required.every((path) => files.has(path))) {
    let added = 0
    for (const [path] of focus.reviewNote.matchAll(/[\w@./-]+\.[\w-]+/g)) {
      if (added === 2) break
      const content = candidates.get(path)
      if (!content || files.has(path)) continue
      const bytes = Buffer.byteLength(content)
      const used = size({ path, content })
      if (used > remaining || originalBytes + bytes > 1024 * 1024) continue
      files.set(path, content)
      added++
      remaining -= used
      originalBytes += bytes
    }
  }
  return { files, excerpts }
}
