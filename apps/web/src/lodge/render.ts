import { approach, type Elevation } from './geometry.js'

type Point = [number, number, number?]
type Surface = string | CanvasGradient
export interface Finishes {
  shore: HTMLImageElement
  wing: number
}

// The plants are deterministic and each bed lies at a single depth. Keep just
// these transparent strips with the current layout, never a room or its people.
type Garden = { image: HTMLCanvasElement; nextSeed: number }
const gardens = new WeakMap<Elevation, Map<string, Garden>>()
let previousLayout: WeakRef<Elevation> | undefined

// A transparent architectural layer in front of the live WebGL viewports.
// Only resize, building changes and camera travel repaint this layer.
export function drawLodge(
  canvas: HTMLCanvasElement,
  frame: Elevation,
  imgs: Finishes,
  selection = 0,
  travel = 0,
) {
  const { w, h, x: X, y: Y, half: B, pitch: H, front: L, mobile: m, count: n } = frame
  const context = canvas.getContext('2d')
  if (!context) return
  let g: CanvasRenderingContext2D = context
  const unit = canvas.width / w,
    base = n * H
  const { rim, inner, target, cx, cy, move, magnification } = approach(frame, selection, travel)
  const d = B / 260,
    roofY = -B * 0.218 - 9
  let seed = 5749
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
  const pick = <T>(a: T[]) => a[Math.floor(random() * a.length)]
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t
  const sat = (a: number) => Math.min(1, Math.max(0, a))
  const distance = 1720,
    depth = m ? 82 : 193
  const mag = (z: number) => 1 / Math.max(0.02, 1 / magnification + z / distance)
  const eyeX = lerp(-B - (m ? 240 : 455), 0, move),
    eyeY = lerp(-190, target, move)
  const P = (a: number, b: number, z = 0): [number, number] => [
    cx + (a + (eyeX * z) / distance) * mag(z),
    cy + (b - target + ((eyeY - target) * z) / distance) * mag(z),
  ]
  const color = (a: number, b: number, c: number, e: number, colors: string[]) => {
    const grad = g.createLinearGradient(a, b, c, e)
    colors.forEach((v, i) => grad.addColorStop(i / (colors.length - 1), v))
    return grad
  }
  const vert = (y: number, k: number, ...colors: string[]) => color(0, y, 0, y + k, colors)
  const horiz = (x: number, k: number, ...colors: string[]) => color(x, 0, x + k, 0, colors)
  const rect = (x: number, y: number, w: number, h: number, c: Surface) => {
    g.fillStyle = c
    g.fillRect(x, y, w, h)
  }
  function line(x: number, y: number, X: number, Y: number, c: Surface, t = 1) {
    g.beginPath()
    g.moveTo(x, y)
    g.lineTo(X, Y)
    g.strokeStyle = c
    g.lineWidth = t
    g.stroke()
  }
  const edge = (a: Point, b: Point, c: Surface, t = 1) => line(...P(...a), ...P(...b), c, t)
  function poly(c: Surface, ...v: [number, number][]) {
    g.beginPath()
    v.forEach((a, i) => g[i ? 'lineTo' : 'moveTo'](...a))
    g.closePath()
    g.fillStyle = c
    g.fill()
  }
  const plane = (c: Surface, ...v: Point[]) => poly(c, ...v.map((a) => P(...a)))
  function ellipse(x: number, y: number, a: number, b: number, c: Surface, r = 0) {
    g.beginPath()
    g.ellipse(x, y, Math.abs(a), Math.abs(b), r, 0, Math.PI * 2)
    g.fillStyle = c
    g.fill()
  }
  function glow(x: number, y: number, s: number, c: string) {
    const a = g.createRadialGradient(x, y, 0, x, y, s)
    a.addColorStop(0, c)
    a.addColorStop(1, 'transparent')
    rect(x - s, y - s, 2 * s, 2 * s, a)
  }
  function layer(z: number, draw: () => void) {
    g.save()
    g.translate(...P(0, 0, z))
    g.scale(mag(z), mag(z))
    draw()
    g.restore()
  }
  function garden(
    name: string,
    z: number,
    x: number,
    y: number,
    width: number,
    height: number,
    draw: () => void,
  ) {
    let beds = gardens.get(frame)
    if (!beds) {
      // On a quick return a compatible set may still be alive. Never keep
      // the layout or its canvases alive once the building unmounts.
      const previous = previousLayout?.deref()
      if (previous?.w === w && previous.h === h && previous.count === n) beds = gardens.get(previous)
      beds ??= new Map()
      gardens.set(frame, beds)
      previousLayout = new WeakRef(frame)
    }
    let bed = beds.get(name)
    if (!bed) {
      // At most 1.4 MP for the lawn, 0.45 MP for the entry and 0.1 MP
      // for all three window boxes. Magnification never reallocates a strip.
      const scale = Math.min(2, 4096 / Math.max(width, height), Math.sqrt(1400000 / (width * height)))
      const image = canvas.ownerDocument.createElement('canvas')
      image.width = Math.max(1, Math.floor(width * scale))
      image.height = Math.max(1, Math.floor(height * scale))
      const brush = image.getContext('2d')
      if (!brush) return layer(z, draw)
      brush.scale(image.width / width, image.height / height)
      brush.translate(-x, -y)
      const parent = g
      g = brush
      try {
        draw()
      } finally {
        g = parent
      }
      bed = { image, nextSeed: seed }
      beds.set(name, bed)
    }
    // The grain, stonework and other beds use the same random sequence.
    seed = bed.nextSeed
    const [left, top] = P(x, y, z)
    const k = mag(z)
    if (left >= w || top >= h || left + width * k <= 0 || top + height * k <= 0) return
    g.drawImage(bed.image, left, top, width * k, height * k)
  }
  function cover(img: HTMLImageElement, x: number, y: number, width: number, height: number, iy = 0.5) {
    if (!img || !img.naturalWidth) return
    const k = Math.max(width / img.width, height / img.height)
    const ww = width / k,
      hh = height / k
    g.drawImage(img, (img.width - ww) / 2, (img.height - hh) * iy, ww, hh, x, y, width, height)
  }
  const timber = ['#392824', '#644632', '#87573a', '#af8055', '#c99261', '#704732']
  const brass = ['#5e4129', '#fbdc89', '#d4a156', '#72431c']
  const bronze = ['#251f1e', '#644435', '#4a322a', '#302320']
  const zinc = ['#172e31', '#355051', '#476360', '#182928']
  function pineMark(x: number, y: number, r: number) {
    g.save()
    g.translate(x, y)
    g.scale(r / 15, r / 15)
    ellipse(8, -8, 3.1, 3.1, '#ffbd5f')
    poly(
      '#fff1c6',
      [-3, -12],
      [-10, -3],
      [-6, -3],
      [-13, 5],
      [-4, 5],
      [-4, 9],
      [-1.5, 9],
      [-1.5, 5],
      [7, 5],
      [0.8, -3],
      [4, -3],
    )
    g.beginPath()
    g.moveTo(-12, 10)
    g.bezierCurveTo(-4, 5, 3, 14, 12, 7)
    g.bezierCurveTo(4, 17, -1, 8, -12, 10)
    g.fillStyle = '#fff3cf'
    g.fill()
    g.restore()
  }
  function shrub(x: number, y: number, v: number, palette: string[], count = 28) {
    ellipse(x, y + v * 0.07, v * 0.94, v * 0.27, '#1a30279e')
    ellipse(x, y - v * 0.27, v * 0.78, v * 0.5, palette[0])
    for (let j = 0; j < count; j++) {
      const a = random() * 6.283,
        r = Math.sqrt(random()),
        u = Math.cos(a) * r,
        b = Math.sin(a) * r
      const px = x + v * u * 0.9,
        py = y + v * (b * 0.48 - 0.35)
      const k = Math.min(4, Math.max(0, Math.floor(2.2 - u - 1.65 * b + 1.2 * (random() - 0.5))))
      ellipse(px, py, v * (0.09 + 0.1 * random()), v * (0.12 + 0.12 * random()), palette[k], a)
    }
  }
  const moss = ['#183830', '#26503b', '#56783f', '#8f9b48', '#c0b751']
  const green = ['#132e28', '#224f39', '#356649', '#62905b', '#aac16c']
  const tip = ['#224c40', '#3a7159', '#658c50', '#9ab554', '#d2ce62']
  function vine(x: number, y: number, v: number, bush: number) {
    const a = pick([moss, green, green, tip]),
      mirrored = random() > 0.5 ? 1 : -1
    for (let j = 0; j < bush; j++) {
      let dx = x + (random() - 0.5) * v,
        dy = y
      const h = v * (0.4 + 1.6 * random())
      for (let k = 0; k < h; k += 3.5) {
        const tx = dx + Math.sin((4 * k) / h + j) * 1,
          ty = dy + 3.5
        line(dx, dy, tx, ty, a[1], 0.8)
        const r = (1.15 + random()) * (1 - (k / h) * 0.7) * mirrored
        for (const t of [-1, 1]) ellipse(tx + t * r * 1.25, ty, 1.4 * r, r * 2.1, pick(a), t * -0.76)
        dx = tx
        dy = ty
      }
    }
  }
  function lamp(x: number, y: number, s = 1) {
    g.save()
    g.translate(x, y)
    g.scale(s, s)
    rect(-4, -8, 8, 19, '#261e19')
    rect(-5, -7, 10, 14, horiz(-5, 10, '#88501c', '#ffe393', '#fffaaf', '#bd7522'))
    rect(-6, -9, 12, 3, '#2a3731')
    rect(-6, 6, 12, 3, '#26362e')
    rect(-4.1, -6, 1, 12, '#3b3122')
    rect(3, -6, 1, 12, '#3b3122')
    glow(0, 1, 17, '#ffb9347d')
    g.restore()
  }
  g.setTransform(unit, 0, 0, canvas.height / h, 0, 0)
  g.clearRect(0, 0, w, h)
  if (travel === 1) return
  const hide = sat(3.65 - 3.77 * travel)
  // While the moving window fills the viewport, the recess pass below
  // would erase every pixel of the exterior. Keep its edge shading intact.
  const covered =
    !hide &&
    (inner + 1) * magnification > Math.max(cx, w - cx) + 1 &&
    ((H - L) * magnification) / 2 > Math.max(cy, h - cy) + 1
  if (!covered) {
    g.save()
    g.translate(cx, cy)
    const excursion = 1 + (magnification - 1) * 0.18
    g.scale(excursion, excursion)
    g.translate(-X, -target - Y)
    rect(0, 0, w, h, vert(0, h, '#92bac1', '#f9dfb0', '#3e675d'))
    if (imgs.wing % 2) {
      g.translate(w, 0)
      g.scale(-1, 1)
    }
    cover(imgs.shore, m ? 0 : -w * 0.076, 0, m ? w : w * 1.076, h, 0.51)
    g.restore()
    // The clearing and slate path run past both edges of the composition.
    // Keep a margin for side parallax and the tallest bushes above the grass.
    const span = Math.ceil(Math.max(X, w - X) * (1 + 3 / distance) + 5)
    const lawn = Math.max(185, h - Y - base + 66)
    garden('lawn', 3, -span, base - 88, 2 * span, lawn + 136, () => {
      const W = w * 1.4
      rect(-W, base - 32, 2 * W, lawn, vert(base - 32, lawn, '#455b3c', '#8f9954', '#678149', '#2e5945'))
      for (let i = 0; i < 1200; i++) {
        const a = (random() - 0.5) * w,
          b = base - 32 + random() * lawn
        ellipse(
          a,
          b,
          1 + random() * 9,
          random() * 1.7,
          pick(['#aeb2606b', '#7b9e4d70', '#344e2f6b', '#e2c06279', '#485b3379']),
        )
      }
      for (let j = 0; j < 3; j++)
        for (let i = -27; i <= 27; i++) {
          const t = B + 30 + random() * 74,
            a = (i * t) / 14,
            b = base - 25 + j * 32 - random() * 9
          if (Math.abs(a) > B * 0.8) shrub(a, b, 11 + random() * 30, pick([moss, tip, green]), 27)
        }
      ellipse(0, base + 11, B + 50, 36, '#17292292')
      const steps = Math.ceil(lawn / 13)
      for (let i = 0; i < steps; i++) {
        const b = base + 31 + i * 13,
          a = -(i * i) * 2.1,
          v = B * (0.245 + i * 0.023)
        poly('#484d3c', [a - v, b], [a + v, b], [a + v + 3, b + 10], [a - v - 11, b + 10])
        poly(
          vert(b, 13, '#978c75', '#c2b9a2'),
          [a - v, b - 1],
          [a + v, b - 1],
          [a + v + 3, b + 8],
          [a - v - 11, b + 8],
        )
        line(a - v * 0.21, b, a - v * 0.2 - 3, b + 8, '#5b584b', 0.9)
      }
    })
    // The return wall has glazing, slatted sunscreen and stone foundation.
    const sideZ = depth
    const corner = P(-B, 0, sideZ)[0]
    plane(
      horiz(corner, X - B - corner, '#583b2e', '#c5925a', '#845138'),
      [-B, 0, depth],
      [-B, base, depth],
      [-B, base, 0],
      [-B, 0, 0],
    )
    for (let i = 0; i < n; i++) {
      const yy = i * H
      plane(
        '#263b40',
        [-B, yy + 9, depth * 0.88],
        [-B, yy + H - 9, depth * 0.88],
        [-B, yy + H - 9, depth * 0.22],
        [-B, yy + 9, depth * 0.22],
      )
      for (let j = 1; j < 18; j++) {
        const z = (j * depth) / 18
        if (j >= 7 && j <= 13) continue
        edge([-B, yy + 3, z], [-B, yy + H, z], '#412e25', 2.5 * d)
        edge([-B - 1.4, yy + 3, z], [-B - 1.4, yy + H, z], '#e0a769', 1.4 * d)
      }
      for (let j = 0; j < 2; j++)
        edge(
          [-B, yy + H * (j * 0.43 + 0.23), depth * 0.8],
          [-B, yy + H * (j * 0.43 + 0.23), depth * 0.32],
          '#936744',
          1.7,
        )
      plane(
        '#3f2c20',
        [-B - 5, yy - 2, depth],
        [-B - 5, yy + 9, depth],
        [-B - 5, yy + 9, 0],
        [-B - 5, yy - 2, 0],
      )
      edge([-B - 5, yy, depth], [-B - 5, yy, 0], '#d8a062', 1.9)
    }
    const baseEdge = B + 15
    plane(
      '#513a29',
      [-baseEdge, base - 6, depth],
      [-baseEdge, base - 6, -12],
      [-B, base - 6, 0],
      [-B, base - 6, depth],
    )
    plane(
      '#484939',
      [-baseEdge, base - 6, depth],
      [-baseEdge, base + 19, depth],
      [-baseEdge, base + 19, -12],
      [-baseEdge, base - 6, -12],
    )
    layer(-12, () => {
      rect(-baseEdge, base - 1, 2 * baseEdge, 22, vert(base, 22, '#241e1a', '#615342', '#3e3e30'))
      for (let j = 0; j < 2; j++)
        for (let a = -baseEdge; a < baseEdge;) {
          const k = Math.min(baseEdge - a, 16 + random() * 28)
          rect(a, base + 3 + j * 8, k - 0.9, 7, pick(['#8b7e69', '#656151', '#7a6b56', '#716450']))
          a += k
        }
    })
    for (let i = 3; i >= 0; i--) {
      const p = B * (0.16 + i * 0.023),
        y = base + 3 + i * 5
      plane('#b8a68e', [-p, y, -18 - i * 3], [-p, y, -21 - i * 3], [p, y, -21 - i * 3], [p, y, -18 - i * 3])
      layer(-21 - i * 3, () => {
        rect(-p, y, 2 * p, 6, vert(y, 6, '#615448', '#8a7962', '#534b3e'))
        rect(-p, y, 2 * p, 0.9, '#e4c5a3')
      })
    }
  }
  // Project each room through a recess behind the front lintel.
  for (let i = 0; i < n; i++) {
    if (travel > 0.98 && i !== selection) continue
    const y = H * i
    const v = H - L,
      fade = i === selection ? travel : 0
    const inset = inner + 1
    const top = y
    const bottom = y + v
    if (cy + (bottom + 1 - target) * magnification < -1 || cy + (top - target) * magnification > h + 1)
      continue
    layer(0, () => {
      if (!covered) {
        g.beginPath()
        g.rect(-inset, top, 2 * inset, bottom - top + 1)
        g.clip()
        g.clearRect(-inset, top, 2 * inset, bottom - top + 1)
      }
      g.globalAlpha = 1 - fade
      if (!m) rect(-inset, top, 2 * inset, v, '#1825260a')
      rect(-inset, top, 2 * inset, 26, vert(top, 26, '#1d1008b5', '#47261225', '#422b1300'))
      rect(
        -inset,
        top,
        2 * inset,
        v,
        horiz(-inset, 2 * inset, '#311f177d', '#71391400', '#ea934400', '#71391400', '#2917066e'),
      )
      rect(-inset, bottom - 15, 2 * inset, 15, vert(bottom - 15, 15, '#69311400', '#2912004a'))
    })
  }
  if (!hide) return
  g.save()
  g.globalAlpha = hide
  for (let i = 0; i < n; i++) {
    const y = H * i,
      bot = y + H - L
    for (const a of [-1, 1]) {
      const p = a * (B - rim)
      plane('#503220', [p, y, 0], [p - a * 5, y + 2, 12], [p - a * 5, bot - 2, 12], [p, bot, 0])
      layer(0, () => {
        const xx = a < 0 ? -B : inner
        rect(xx, y, rim, H, horiz(xx, rim, '#301d17', '#a3663a', '#b17643', '#774527', '#402d1d'))
        rect(xx + 2, y, 1, H, '#e2ab69')
        rect(xx + rim - 3, y, 1, H, '#372016')
        for (let j = 0; j < 8; j++) rect(xx + random() * rim, y, 0.56, H, '#522b1333')
        rect(xx, y, rim, 18, vert(y, 18, '#221d18dd', '#20281c00'))
        for (const r of [0, H - L - 18]) {
          rect(xx - 1, y + r, rim + 2, 9, vert(y + r, 9, ...zinc))
          ellipse(xx + rim * 0.48, y + r + 4.5, 1.7, 1.7, '#c09456')
        }
        if (!m) lamp(xx + rim * 0.5, y + (H - L) * 0.51, Math.max(0.72, d * 0.9))
      })
    }
    layer(-2, () => {
      const rimX = B + 6
      rect(-rimX, bot, 2 * rimX, L + 1, vert(bot, L, ...(m ? zinc : bronze)))
      rect(-rimX, bot, 2 * rimX, 1.7, '#e9ae68')
      rect(-rimX, bot + L - 2, 2 * rimX, 1, '#764925')
      if (!m) {
        rect(-B, bot + 3, 2 * B, 5, vert(bot + 3, 5, ...timber))
        for (const start of [-0.92, -0.3, 0.3, 0.92]) {
          const a = start * B
          rect(a - 6, bot + 1, 12, L - 2, vert(bot, L, ...zinc))
          ellipse(a, bot + 4, 1, 1, '#b0976b')
          ellipse(a, bot + L - 3, 1, 1, '#b0976b')
        }
      }
      if (i !== n - 1) {
        rect(-inner, bot + L, 2 * inner, 2, '#382717')
        for (const t of [-0.68, 0, 0.68]) {
          const pos = t * B
          rect(pos - 6, bot + L, 12, 1.4, '#fff0a8')
          glow(pos, bot + L, 14, '#f9b42674')
        }
      }
    })
  }
  // Copper fireplace, folded metal roof and cedar gable.
  const e = B + Math.min(28, d * 32),
    A = roofY,
    topX = -B * 0.024
  const rr = P(topX, A - 14, depth + 20)
  plane('#273534', [-e, -9, -9], [-e, -9, depth + 26], [topX, A - 13, depth + 26], [topX, A - 13, -9])
  plane('#203936', [topX, A - 13, -9], [topX, A - 13, depth + 26], [e, -8, depth + 26], [e, -8, -9])
  const ridge = Array.from({ length: 36 }, (_, k) => (k * (depth + 35)) / 35 - 9)
  const roofGradient = color(
    rr[0],
    rr[1],
    P(0, A, 0)[0],
    P(0, A, 0)[1],
    '#708d7b #516958 #253e3d'.split(' '),
  )
  plane(roofGradient, [-e, -10, -9], [-e, -10, depth + 26], [topX, A - 14, depth + 26], [topX, A - 14, -9])
  for (const z of ridge) edge([-e, -10, z], [topX, A - 14, z], '#172d2fa6', 0.85)
  layer(depth * 0.56, () => {
    const tx = B * 0.695,
      q = A + 10
    rect(tx, q, 20, -q, horiz(tx, 20, '#322e2c', '#4d4941', '#33332c', '#24241f'))
    rect(tx - 2, q - 3, 24, 5, vert(q - 3, 5, '#bba57b', '#353933'))
    rect(tx + 1, q - 12, 18, 9, '#232b29')
    rect(tx + 3, q - 10, 2, 11, '#524f44')
    rect(tx + 14, q - 10, 2, 11, '#544f43')
    rect(tx - 4, q - 16, 28, 4, vert(q - 16, 4, ...zinc))
  })
  layer(-9, () => {
    if (P(0, Math.max(8, -A * 0.19), -9)[1] < 0) return
    const f = Math.max(0.73, Math.min(1, d))
    poly(vert(A, -A, '#4e3124', '#855031', '#c08349'), [-e, 0], [topX, A - 3], [e, 0])
    function pitch(x: number) {
      return -A * ((x - topX) / (e + Math.sign(x - topX) * -topX)) * Math.sign(x - topX) + A
    }
    for (let a = -e + 1; a < e; a += 5) {
      const y = pitch(a)
      rect(a, y, 1, -y, '#49291b9c')
      rect(a + 1, y, 0.9, -y, '#fccc8f5a')
    }
    for (const a of [-0.85, -0.44, 0, 0.38, 0.8]) {
      const x = a * B
      rect(x - 5, pitch(x) + 1, 10, -pitch(x) - 1, horiz(x - 5, 10, ...bronze))
      rect(x - 5, pitch(x) + 2, 1, -pitch(x) - 1, '#c48550')
    }
    for (const s of [-1, 1]) {
      line(s * B * 0.41, -1, s * B * 0.13, A + 16, '#75412a', 6.7 * f)
      line(s * B * 0.41, -2, s * B * 0.13, A + 15, '#b57b47', 2.1 * f)
      line(e * s, 1, topX, A, '#50331f', 9 * f)
      line(e * s, 1, topX, A, '#96633b', 3 * f)
      line(e * s, -4, topX, A - 5, '#fac487', 4.8 * f)
      line(e * s, -6, topX, A - 7, '#443121', 4 * f)
      line(e * s, -10, topX, A - 11, '#162d30', 9 * f)
      line(e * s, -11, topX, A - 12, '#355454', 4 * f)
      line(e * s, -14 * f, topX, A - 15 * f, '#82917a', 1.3 * f)
      poly('#152e2e', [e * s - 7, -14], [e * s + 7, -14], [e * s + 7, -4], [e * s - 7, -4])
      rect(e * s - 6, -12, 11, 1, '#8c9a7c')
    }
    rect(-B - 12, -7, 2 * B + 24, 10, vert(-7, 10, ...bronze))
    rect(-B - 10, -7, 2 * B + 20, 1.2, '#fac583')
    rect(-inner, 1, 2 * inner, 1.8, '#ffdb9a')
    const r = -A * 0.377,
      y = A * 0.482
    glow(0, y, r * 1.76, '#f5ab33ae')
    const badge: [number, Surface][] = [
      [1.12, '#483125'],
      [1.04, vert(y - r, 2 * r, ...brass)],
      [0.957, '#172f29'],
      [0.86, vert(y - r, 2 * r, '#275646', '#173631')],
    ]
    for (const [s, c] of badge) ellipse(0, y, s * r, s * r, c)
    pineMark(0, y, 0.81 * r)
  })
  for (const side of [-1, 1]) {
    for (let j = 0; j < n - 1; j++) {
      if (((j === 2 || j === 0) && side > 0) || (j === 1 && side < 0) || j === 3) continue
      const wid = Math.min(58, d * 68),
        pos = side * (B - wid * 0.36),
        y = H * (j + 1) - L - 1
      garden('box' + j, -4, pos - 56, y - 28, 112, 64, () => {
        rect(pos - wid / 2, y - 9, wid, 11, vert(y - 9, 11, ...timber))
        rect(pos - wid / 2 - 2, y - 10, wid + 4, 3, '#243532')
        for (let i = 0; i < 6; i++)
          shrub(pos + wid * (i * 0.16 - 0.41), y - 9, 4 + random() * 6, side === 1 ? green : moss, 10)
        vine(pos + side * (wid * 0.27), y - 10, Math.min(17, wid * 0.34), 3)
        if (!m) vine(pos - side * 0.18 * wid, y - 9, 8, 2)
      })
    }
  }
  garden('entry', -27, -B - 80, base - 22, 2 * (B + 80), 80, () => {
    for (const s of [-1, 1]) {
      for (let i = 0; i < 13; i++) {
        const q = lerp(B * 0.34, B + 37, i / 12)
        shrub(s * q, base + 17 + 13 * random(), 13 + random() * 16, pick([moss, tip, green]), 21)
      }
      const lx = s * B * 0.302
      rect(lx - 3, base - 2, 6, 28, horiz(lx - 3, 6, ...zinc))
      rect(lx - 6, base + 23, 12, 3, '#192f26')
      lamp(lx, base - 3, 1.01)
      for (let i = 0; i < 7; i++) {
        const a = lerp(B * 0.34, B + 13, random()) * s,
          dy = base + 10 + 20 * random()
        for (let j = 0; j < 10; j++) {
          const rx = a + random() * 12,
            ry = dy + random() * 9
          line(rx, ry, rx - 2, ry + 9, '#41542d', 0.64)
          ellipse(
            rx,
            ry,
            random() * 1.32 + 1,
            random() + 1,
            pick(['#ffe699', '#fff1cd', '#ed9a59', '#ffd76a']),
          )
        }
      }
    }
  })
  g.restore()
}
