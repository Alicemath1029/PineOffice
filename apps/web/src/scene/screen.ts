import * as T from 'three'
import { canvas, texture } from './shapes.js'
import type { ScenePerson } from './types.js'

const status = {
  idle: ['空闲', '#c7d0db'],
  running: ['工作中', '#76e2bc'],
  queued: ['排队中', '#ead4ac'],
  waiting: ['等待审批', '#ffcf86'],
  review: ['待验收', '#94d8ff'],
  error: ['需处理', '#ffa598'],
} as const

function fitText(g: CanvasRenderingContext2D, text: string, x: number, y: number, max: number) {
  const chars = Array.from(text.slice(0, 128))
  if (text.length > 128 || g.measureText(text).width > max) {
    while (chars.length && g.measureText(chars.join('') + '…').width > max) chars.pop()
    chars.push('…')
  }
  g.fillText(chars.join(''), x, y)
}

// Idle workstations show quiet wallpaper, never synthetic activity or code.
function wallpaper(g: CanvasRenderingContext2D, seatKey: string) {
  const slot = (Number(seatKey) || 1) % 3
  const light = ['#98b0df', '#91dacf', '#86cadb'][slot]
  const base = ['#384c7f', '#24554f', '#225472'][slot]
  const shadow = ['#181e3d', '#102a35', '#10223c'][slot]
  const sky = g.createLinearGradient(0, 72, 800, 320)
  sky.addColorStop(0, shadow)
  sky.addColorStop(1, base)
  g.fillStyle = sky
  g.fillRect(0, 72, 800, 344)
  for (let i = 0; i < 4; i++) {
    const y = 110 + i * 78
    const grad = g.createLinearGradient(0, y + 79, 800, y)
    grad.addColorStop(0, shadow)
    grad.addColorStop(0.3, base)
    grad.addColorStop(0.66 - i * 0.042, light)
    grad.addColorStop(0.92, base)
    grad.addColorStop(1, shadow)
    g.fillStyle = grad
    g.beginPath()
    g.moveTo(0, y + 94 - i * 30)
    g.bezierCurveTo(237, y + 178 - i * 17, 394, y - 115 + i * 46, 800, y + 48)
    g.lineTo(800, 416)
    g.lineTo(0, 416)
    g.fill()
  }
}

function paint(source: HTMLCanvasElement, person: ScenePerson, preview?: HTMLImageElement) {
  const g = source.getContext('2d')!
  const [fallback, hue] = status[person.status]
  const label = person.label ?? fallback
  const font = '"PingFang SC",system-ui,sans-serif'
  g.textAlign = 'left'
  g.fillStyle = '#111c27'
  g.fillRect(0, 0, 800, 416)
  if (person.vacancy) {
    wallpaper(g, person.seatKey)
    return
  }
  g.fillStyle = '#222f3d'
  g.fillRect(0, 0, 800, 72)
  g.fillStyle = '#f6f8fa'
  g.font = '600 33px ' + font
  const width = g.measureText(label).width
  fitText(g, person.seatKey + '   /   ' + person.name + '  ·  ' + person.role, 30, 49, 670 - width)
  g.fillStyle = hue
  g.textAlign = 'right'
  g.fillText(label, 767, 49)
  g.beginPath()
  g.arc(744 - width, 36, 8, 0, Math.PI * 2)
  g.fill()
  g.textAlign = 'left'
  if (preview) {
    const w = preview.naturalWidth,
      h = preview.naturalHeight
    const height = person.operation ? 252 : 313
    const ratio = Math.min(760 / w, height / h)
    g.drawImage(preview, (800 - w * ratio) / 2, 86 + (height - h * ratio) / 2, w * ratio, h * ratio)
    if (!person.operation) return
  }
  if (person.operation || person.lines?.length) {
    if (person.operation) {
      if (!preview) {
        g.fillStyle = '#f5f7fa'
        g.font = '600 37px ' + font
        fitText(g, person.task || person.name + '的电脑', 30, 131, 740)
        g.fillStyle = '#354758'
        g.fillRect(30, 155, 740, 2)
      }
      g.fillStyle = '#1d2b38'
      g.fillRect(0, 356, 800, 60)
      g.font = '500 27px ' + font
      g.fillStyle = hue
      fitText(g, person.operation, 30, 395, 525)
      g.textAlign = 'right'
      g.fillStyle = '#cdd8e2'
      g.fillText('查看电脑  ↗', 767, 395)
      g.textAlign = 'left'
      if (preview) return
    }
    g.font = '28px ui-monospace,"PingFang SC",monospace'
    const lines = person.lines ?? []
    lines.slice(person.operation ? -4 : -7).forEach((line, i) => {
      g.fillStyle = line.startsWith('+') ? '#98efbf' : line.startsWith('-') ? '#ffb399' : '#d9e6f3'
      fitText(g, Array.from(line).slice(0, 56).join(''), 30, (person.operation ? 203 : 117) + 43 * i, 740)
    })
    return
  }
  wallpaper(g, person.seatKey)
  if (person.task) {
    const t = Array.from(person.task.replace(/\s+/g, ' ').trim().slice(0, 100))
    g.fillStyle = '#09151ebf'
    g.fillRect(0, 72, 800, 344)
    g.fillStyle = hue
    g.font = '500 28px ' + font
    g.fillText(person.historical ? '上次工单' : '关联工单', 32, 137)
    g.fillStyle = '#ffffff'
    g.font = '600 48px ' + font
    for (let row = 0; row < 3 && t.length; row++) {
      let line = ''
      while (t.length && g.measureText(line + t[0]).width <= 734) line += t.shift()
      fitText(g, line + (row === 2 && t.length ? '…' : ''), 30, 212 + row * 67, 734)
    }
  }
}

export function screen(group: T.Group, refresh: () => void) {
  const source = canvas(800, 416)
  const panel = texture(group, source, 0, 1.206, -0.826, 1.1, 0.572)
  const map = panel.material.map!
  let content = '',
    image: HTMLImageElement | undefined
  function render(person: ScenePerson, preview?: HTMLImageElement) {
    paint(source, person, preview)
    map.needsUpdate = true
    refresh()
  }
  function dispose() {
    if (image) {
      image.onload = null
      image.onerror = null
      image.removeAttribute('src')
      image = undefined
    }
  }
  function update(person: ScenePerson) {
    const next = JSON.stringify([
      person.id,
      person.name,
      person.role,
      person.seatKey,
      person.task,
      person.taskId,
      person.runId,
      person.status,
      person.label,
      person.historical,
      person.operation,
      person.image,
      person.lines,
    ])
    if (content === next) return
    dispose()
    content = next
    render(person)
    if (person.image) {
      let url: URL
      try {
        url = new URL(person.image, location.href)
      } catch {
        return
      }
      if (url.origin !== location.origin || !['https:', 'http:'].includes(url.protocol)) return
      const loaded = new Image()
      image = loaded
      loaded.decoding = 'async'
      loaded.onload = () => {
        if (loaded === image && loaded.naturalWidth > 0 && loaded.naturalHeight > 0) render(person, loaded)
      }
      loaded.onerror = () => {
        if (loaded === image) dispose()
      }
      loaded.src = url.toString()
    }
  }
  return { panel, update, dispose }
}
