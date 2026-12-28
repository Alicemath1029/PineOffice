import * as T from 'three'
import { canvas, texture } from './shapes.js'
import type { ScenePerson } from './types.js'

const status = {
  idle: ['空闲', '#a4cab6'],
  running: ['工作中', '#7dffc7'],
  queued: ['排队中', '#ebe7b4'],
  waiting: ['等待审批', '#ffe095'],
  review: ['待验收', '#9ce5fa'],
  error: ['需处理', '#ff9a80'],
} as const

function fitText(g: CanvasRenderingContext2D, text: string, x: number, y: number, max: number) {
  const chars = Array.from(text)
  if (g.measureText(text).width > max) {
    while (chars.length && g.measureText(chars.join('') + '…').width > max) chars.pop()
    chars.push('…')
  }
  g.fillText(chars.join(''), x, y)
}

function paint(source: HTMLCanvasElement, person: ScenePerson, preview?: HTMLImageElement) {
  const g = source.getContext('2d')!
  const [label, hue] = status[person.status]
  g.textAlign = 'left'
  g.fillStyle = '#113733'
  g.fillRect(0, 0, 800, 416)
  g.fillStyle = '#275a50'
  g.fillRect(0, 0, 800, 68)
  g.fillStyle = '#f8efcc'
  g.font = 'bold 31px "PingFang SC", sans-serif'
  fitText(g, person.seatKey + '   /   ' + person.name + '  ·  ' + person.role, 29, 47, 545)
  g.fillStyle = hue
  g.textAlign = 'right'
  g.fillText(label, 765, 47)
  g.textAlign = 'left'
  if (person.operation && !preview) {
    g.fillStyle = '#f4ead4'
    g.font = 'bold 37px "PingFang SC", sans-serif'
    fitText(g, person.task || person.name + '的电脑', 29, 128, 742)
    g.fillStyle = '#719b89'
    g.fillRect(29, 155, 742, 2)
    g.font = '27px ui-monospace,"PingFang SC",monospace'
    const lines = person.lines?.length ? person.lines : [person.operation]
    lines.slice(-4).forEach((line, i) => {
      g.fillStyle = line.startsWith('+') ? '#85f4b7' : line.startsWith('-') ? '#ffbba0' : '#daeee7'
      fitText(g, Array.from(line).slice(0, 56).join(''), 30, 203 + 43 * i, 742)
    })
    g.fillStyle = '#214c43'
    g.fillRect(0, 356, 800, 60)
    g.font = 'bold 25px "PingFang SC",sans-serif'
    g.fillStyle = hue
    fitText(g, person.operation, 30, 395, 514)
    g.textAlign = 'right'
    g.fillStyle = '#f3ebd7'
    g.fillText('查看电脑  ↗', 767, 395)
    return
  }
  if (!preview && person.lines?.length) {
    g.font = 'bold 27px ui-monospace, monospace'
    person.lines.slice(-7).forEach((line, i) => {
      g.fillStyle = line.startsWith('+') ? '#98f8b6' : line.startsWith('-') ? '#f9b9a3' : '#e1f5ec'
      fitText(g, Array.from(line).slice(0, 56).join(''), 30, 115 + 43 * i, 742)
    })
    return
  }
  if (preview) {
    const w = preview.naturalWidth,
      h = preview.naturalHeight
    const ratio = Math.min(760 / w, 313 / h)
    g.drawImage(preview, (800 - w * ratio) / 2, 83 + (313 - h * ratio) / 2, w * ratio, h * ratio)
    return
  }
  // A still landscape fills the screen until there is real task content to display.
  const grad = g.createLinearGradient(0, 69, 0, 380)
  grad.addColorStop(0, '#316d67')
  grad.addColorStop(1, '#d3db9f')
  g.fillStyle = grad
  g.fillRect(0, 68, 800, 348)
  g.fillStyle = '#f9cf86'
  g.beginPath()
  g.arc(623, 208, 59, 0, Math.PI * 2)
  g.fill()
  for (let j = 0; j < 4; j++) {
    g.beginPath()
    g.moveTo(0, 416)
    g.fillStyle = ['#74af92', '#468976', '#295f53', '#193f3d'][j]
    for (let i = 0; i <= 800; i += 10)
      g.lineTo(i, 220 + j * 48 + Math.sin(i / 107 + j * 1.94) * 37 + Math.sin(i / 39 + j) * 14)
    g.lineTo(800, 416)
    g.fill()
  }
  if (person.task) {
    const t = Array.from(person.task.replace(/\s+/g, ' ').trim().slice(0, 100))
    g.fillStyle = '#10302dc9'
    g.fillRect(0, 68, 800, 348)
    g.fillStyle = hue
    g.fillRect(31, 114, 88, 8)
    g.fillStyle = '#fff9e5'
    g.font = 'bold 46px "PingFang SC", sans-serif'
    for (let row = 0; row < 3 && t.length; row++) {
      let line = ''
      while (t.length && g.measureText(line + t[0]).width <= 734) line += t.shift()
      fitText(g, line + (row === 2 && t.length ? '…' : ''), 30, 196 + row * 67, 734)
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
      person.status,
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
