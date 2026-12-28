import * as T from 'three'
import { canvas, contacts, groupAt, shapes, texture, v, type Shapes, type Paint } from './shapes.js'
import { cornerPoint, type Plan } from './layout.js'
import { defaultRoom, type Room, type Furniture } from '../../../../packages/shared/room.js'
import { sky } from './weather.js'

const wood = 0x9c6649,
  birch = 0xecbb84,
  green = 0x245449,
  ivory = 0xffefd4,
  iron = 0x294444
export const bookColors = [0xd9a448, 0x537b72, 0xe8dec5, 0xd26e50, 0x70a0a8]

function generator(seed: number) {
  return () => (seed = (16807 * seed) % 2147483647) / 2147483647
}

export function plant(
  { oval, rod }: Shapes,
  x: number,
  y: number,
  z: number,
  s: number,
  pot: Paint = ivory,
) {
  function potSegment(a: number, b: number, top: number, bottom: number, c: Paint) {
    rod(c, v(x, y + a * s, z), v(x, y + b * s, z), s * bottom, s * top, 16)
  }
  potSegment(0, 0.34, 0.214, 0.148, pot)
  potSegment(0.31, 0.38, 0.228, 0.225, pot)
  potSegment(0.373, 0.39, 0.195, 0.195, 0x50382f)
  const rand = generator(118)
  for (let n = 0; n < 13; n++) {
    const a = n * 2.4,
      r = (0.15 + rand() * 0.2) * s,
      h = (0.61 + rand() * 0.27) * s
    const px = x + Math.cos(a) * r * 0.71,
      pz = z - Math.sin(a) * r * 0.71,
      py = y + h
    rod(0x2d634b, v(x, y + 0.35 * s, z), v(px, py, pz), s * 0.007, s * 0.011, 5)
    oval(
      [0x287253, 0x73a34e, 0x84bb65, 0x3a8658, 0x4c9262][n % 5],
      px,
      py,
      pz,
      0.117 * s,
      0.313 * s,
      0.057 * s,
      0,
      a,
      -0.15 - (1.54 * r) / s,
      true,
    )
  }
}

function gradient(g: CanvasRenderingContext2D, top: number, bottom: number, ...colors: string[]) {
  const paint = g.createLinearGradient(0, top, 0, bottom)
  colors.forEach((color, i) => paint.addColorStop(i / (colors.length - 1), color))
  return paint
}

const lakeWidth = 1920
const lakeHeight = 560
const bleed = 232
const landscapeSpan = 9.44

// A single illustrated panorama. Render the reflected shore and the small wavelets
// into the texture once, so even close to the glass there is no extra render pass.
function landscape(decor: Room) {
  return canvas(lakeWidth, lakeHeight + 2 * bleed, (g, w) => {
    const h = lakeHeight
    g.translate(0, bleed)
    const rand = generator(619)
    const boatX = 722,
      sunX = 680,
      sunY = 261,
      shore = 397
    const fill = (paint: string | CanvasGradient, path: string) => {
      g.fillStyle = paint
      g.fill(new Path2D(path))
    }
    const oval = (color: string, x: number, y: number, rx: number, ry: number) => {
      g.fillStyle = color
      g.beginPath()
      g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
      g.fill()
    }
    g.fillStyle = gradient(g, 0, shore, '#599bc6', '#8dccdc', '#c8e9e2', '#fff1c5')
    g.fillRect(0, -bleed, w, shore + bleed)
    const halo = g.createRadialGradient(sunX, sunY, 30, sunX, sunY, 378)
    halo.addColorStop(0, '#fff8be')
    halo.addColorStop(0.28, '#fff1b5b0')
    halo.addColorStop(1, '#fffbd000')
    g.fillStyle = halo
    g.fillRect(0, -bleed, w, shore + bleed)

    for (const [x, y, s] of [
      [346, 211, 1.2],
      [530, 288, 0.79],
      [980, 125, 1.2],
      [1213, 202, 0.9],
      [1595, 213, 1.1],
      [1677, 281, 0.86],
    ]) {
      g.save()
      g.translate(x, y)
      g.scale(s, s)
      fill(
        '#fffde99f',
        'M-68 0 Q-58 -6 -40 -6 Q-28 -25 0 -17 Q25 -55 55 -22 Q78 -25 93 -12 Q127 -13 151 -6 Q57 2 -68 0',
      )
      fill('#fffefa75', 'M-111 11 Q-95 5 -83 7 Q-79 1 -48 5 L30 6 Q-28 12 -111 11')
      g.restore()
    }
    // The distant ridges keep their cool blues. Sunlight catches only their west faces.
    fill(
      gradient(g, 214, 405, '#93bacc', '#dae5dc'),
      'M0 272 Q115 223 268 301 L333 275 L362 280 L394 263 L430 270 L516 323 Q595 353 681 338 L806 289 L850 301 L954 266 L1020 278 L1152 218 L1193 238 L1212 232 L1341 286 L1392 268 L1422 272 Q1472 226 1506 217 L1546 235 L1580 227 L1730 307 L1920 247 V400 H0Z',
    )
    fill(
      '#f6f3dbb0',
      'M1039 270 L1152 218 L1109 249 L1116 248 L1095 263 L1105 248Z M1452 246 Q1472 226 1506 217 L1486 233 L1499 229 L1456 253 L1464 243Z M394 263 L430 270 L507 318 L441 287 L448 295Z',
    )
    fill(
      gradient(g, 252, 399, '#72a5b4', '#b7d4cb'),
      'M0 302 Q75 256 132 273 Q215 294 293 324 Q362 353 470 310 Q510 298 567 331 Q620 362 739 342 Q780 334 875 268 L903 270 L941 253 L969 264 L999 260 L1100 300 Q1169 323 1225 311 Q1375 276 1440 310 Q1621 355 1802 262 L1920 281 V404 H0Z',
    )
    fill(
      '#d3ebde84',
      'M739 342 Q780 334 875 268 L903 270 L941 253 L914 275 L925 274 Q876 288 837 317 L853 295 Q782 341 739 342',
    )
    fill(
      gradient(g, 263, 409, '#529291', '#a4c7b7'),
      'M0 367 Q156 331 252 289 Q334 252 415 303 Q457 333 536 346 Q609 349 694 383 Q829 335 945 362 C1072 361 1160 263 1257 279 S1425 354 1502 319 Q1698 242 1920 359 V410 H0Z',
    )
    for (const [x, y, s, angle] of [
      [872, 235, 0.77, 0.12],
      [921, 212, 1.03, -0.21],
      [974, 223, 0.67, 0.12],
      [1001, 208, 0.48, -0.06],
    ]) {
      g.save()
      g.translate(x, y)
      g.rotate(angle)
      g.scale(s, s)
      fill('#295456ba', 'M-16 -7 Q-5 -10 0 -3 Q5 -12 18 -10 Q4 -7 0 3 Q-5 -5 -16 -7')
      g.restore()
    }

    // A thin, broken tree line on the near shore, with a village in the sheltered bay.
    function pine(x: number, y: number, size: number, color: string) {
      g.fillStyle = color
      g.beginPath()
      for (const side of [-1, 1]) {
        g.moveTo(x, y)
        for (let i = 1; i <= 6; i++) {
          const span = size * (0.078 + i * 0.026) * (0.85 + rand() * 0.33)
          const tip = y + size * (0.129 * i + 0.05 + rand() * 0.055)
          g.quadraticCurveTo(x + side * span * 0.62, tip - size * 0.028, x + side * span, tip)
          g.lineTo(x + side * span * 0.37, tip - size * 0.013)
        }
        g.lineTo(x, y + size)
        g.closePath()
      }
      g.fill()
    }
    for (let x = -10; x < w + 12; x += 5 + rand() * 5) {
      const rise = 19 + 13 * Math.sin(x / 93) + 6 * Math.sin(x / 33) + 13 * Math.sin(x / 174 + 0.7)
      pine(x, shore - rise - 19 * rand(), 72, '#598e83')
    }
    fill('#8da978', 'M1117 399 Q1211 358 1402 381 T1610 398Z')
    for (const [x, y, s] of [
      [1188, 382, 0.8],
      [1237, 375, 0.79],
      [1272, 373, 1.07],
      [1317, 382, 0.95],
      [1424, 388, 1.04],
      [1461, 387, 0.69],
    ]) {
      g.save()
      g.translate(x, y)
      g.scale(s, s)
      fill('#ffe8b7', 'M-15 -15 L-5 -26 L6 -15 V0 H-15Z')
      fill('#cfa87a', 'M5 -15 H20 V0 H5Z')
      fill('#bd6243', 'M-20 -14 L-6 -28 H10 L24 -14 H4 L-6 -23 L-15 -14Z')
      fill('#487171', 'M-9 0 V-10 H-3 V0Z M9 -10 H13 V-5 H9Z')
      g.restore()
    }
    for (const x of [1156, 1207, 1214, 1289, 1343, 1390, 1448, 1499, 1509])
      pine(x, 355 + rand() * 18, 44, '#417c6b')
    fill('#417c6b', 'M0 394 Q195 370 375 393 Q665 398 877 393 T1343 388 T1752 383 L1920 366 V399 H0Z')

    const mist = g.createRadialGradient(sunX, sunY, 48, sunX, sunY, 340)
    mist.addColorStop(0, '#ffdf9180')
    mist.addColorStop(1, '#fff6c300')
    g.fillStyle = mist
    g.fillRect(0, 0, w, shore)
    oval('#fffee3', sunX, sunY, 48, 48)

    // Flip the shore into the water in progressively fainter, displaced strips.
    g.fillStyle = gradient(g, shore, h, '#bae4d6', '#82c8be', '#569fa1')
    g.fillRect(0, shore, w, h + bleed - shore)
    const reflection = canvas(w, 132, (r) => {
      r.translate(0, 132)
      r.scale(1, -1)
      r.drawImage(g.canvas, 0, shore - 132, w, 132, 0, 0, w, 132)
    })
    for (let i = 0; i < 33; i++) {
      g.globalAlpha = 0.48 * (1 - i / 33)
      g.drawImage(reflection, 0, i * 4, w, 4, (rand() - 0.5) * i, shore + 2 * i, w, 2)
    }
    g.globalAlpha = 1
    const glow = g.createLinearGradient(sunX - 240, 0, sunX + 240, 0)
    glow.addColorStop(0, '#fffec500')
    glow.addColorStop(0.5, '#fff4aeae')
    glow.addColorStop(1, '#fffec500')
    g.fillStyle = glow
    g.fillRect(0, shore, w, h - shore)
    for (let i = 0; i < 440; i++) {
      oval(
        i % 4 ? '#f4ffe568' : '#42868342',
        rand() * w,
        shore + rand() * 130,
        3 + rand() * 24,
        0.45 + rand() * 1.1,
      )
    }
    for (let i = 0; i < 110; i++) {
      const dy = rand() * 131
      oval(
        i % 2 ? '#fffdddde' : '#ffdc84bf',
        sunX + (rand() - rand()) * (56 + dy * 0.67),
        shore + dy,
        3 + rand() * 17,
        0.6 + rand() * 1.45,
      )
    }
    // A tiny cutter skims the edge of the sunlight.
    g.save()
    g.translate(boatX, 468)
    oval('#368a8690', -4, 3, 39, 2.6)
    for (let i = 0; i < 12; i++) oval('#fff3cf7a', rand() * 22 - 8, i * 2.5 + 5, 11 - i * 0.6, 1)
    fill('#8e513b', 'M-25 -6 L32 -8 L21 1 H-18Z M0 0 V-65 H2 V0Z')
    fill('#fffbe4', 'M-2 -12 H-26 Q-21 -40 -2 -59Z')
    fill('#ffe0a1', 'M5 -12 V-51 Q22 -33 25 -14Z')
    fill('#d66237', 'M0 -65 V-57 L-16 -62Z')
    fill('#fff5cd', 'M19 0 Q52 -5 97 1 Q53 -1 19 3Z')
    g.restore()
    for (let i = 0; i < 3; i++) {
      for (let x = -22; x < w + 24; x += 13 + rand() * 19) {
        const y =
          460 +
          36 * i +
          21 * Math.sin(x / 142 - 0.2 + i) +
          56 * Math.exp(-(((x - boatX) / 159) ** 2)) +
          rand() * 36
        pine(x, y, 110 + rand() * 77, ['#509887', '#377765', '#235e52'][i])
      }
    }
    // At a grazing angle the visible slice extends well beyond the original
    // crop. Finish both edges in a solid colour so clamping leaves no streaks.
    g.fillStyle = gradient(g, h - 24, h + 94, '#235e5200', '#174b43')
    g.fillRect(0, h - 24, w, bleed + 24)
    sky(g, w, h, decor, rand, bleed)
  })
}

// A window is an aperture, not a framed print. In the orthographic view,
// map the pane's local right and up vectors into camera space. Sampling at
// one common density along both axes keeps the sun round and the water level.
type Pane = ReturnType<typeof texture>

function windowView(panel: Pane, side: boolean) {
  const { width, height } = panel.geometry.parameters
  const map = panel.material.map!
  const right = v(1, 0, 0).applyQuaternion(panel.quaternion)
  const projected = new T.Vector3()
  const density = lakeWidth / landscapeSpan / (lakeHeight + 2 * bleed)
  map.matrixAutoUpdate = false
  return (camera: T.Camera, overview: boolean, rise: number) => {
    projected.copy(right).transformDirection(camera.matrixWorldInverse)
    const crop = side ? 0.519 : width / landscapeSpan
    const u = overview ? (width * projected.x) / landscapeSpan : crop
    const slope = overview ? width * projected.y * density : 0
    const up = overview
      ? height * camera.matrixWorldInverse.elements[5] * density
      : lakeHeight / (lakeHeight + 2 * bleed)
    const start = side ? 1 - u : (1 - u) / 2
    map.matrix.set(u, 0, start, slope, up, 0.5 + rise * density - (slope + up) / 2, 0, 0, 1)
  }
}

export function panorama(rear: Pane, east: Pane) {
  const backView = windowView(rear, false)
  const sideView = windowView(east, true)
  const offset = east.position.clone().sub(rear.position)
  const vertical = new T.Vector3()
  return (camera: T.Camera, overview: boolean) => {
    // Either window can leave the shot. Give the more face-on pane more
    // weight so both shores stay at one height through the corner.
    const dx = Math.max(0, camera.matrixWorldInverse.elements[8])
    const dz = Math.max(0, camera.matrixWorldInverse.elements[0])
    const gap = overview ? offset.dot(vertical.setFromMatrixColumn(camera.matrixWorld, 1)) : 0
    const weight = (dx * dx) / (dx * dx + dz * dz || 1)
    if (!overview || dz > 0) backView(camera, overview, -gap * weight)
    if (!overview || dx > 0) sideView(camera, overview, gap * (1 - weight))
  }
}

function print() {
  return canvas(1344, 440, (g, w, h) => {
    g.fillStyle = '#f8ddae'
    g.fillRect(0, 0, w, h)
    g.fillStyle = '#ee8548'
    g.beginPath()
    g.arc(1014, 140, 89, 0, 7)
    g.fill()
    for (let i = 0; i < 4; i++) {
      g.fillStyle = ['#95bda8', '#82a37e', '#407460', '#0e5045'][i]
      g.beginPath()
      g.moveTo(0, h)
      for (let x = 0; x <= w; x += 8)
        g.lineTo(x, 202 + i * 67 + Math.sin(x / 180 + i * 3) * 63 + Math.sin(x / 64 + i) * 21)
      g.lineTo(w, h)
      g.fill()
    }
    g.fillStyle = '#1b473e'
    g.font = 'bold 57px sans-serif'
    g.fillText('P I N E   /   O F F I C E', 82, 108)
  })
}

// Give both surfaces mipmaps to filter thin seams as the viewer crosses the room.
// Bound the longest side when extra rows make a room deep.
const texelsPerMeter = 152
function floorSurface(
  parent: T.Object3D,
  w: number,
  d: number,
  y: number,
  z: number,
  paint: (g: CanvasRenderingContext2D, width: number, height: number) => void,
) {
  const scale = Math.min(texelsPerMeter, 2048 / Math.max(w, d))
  const source = canvas(Math.round(w * scale), Math.round(d * scale), paint)
  const map = new T.CanvasTexture(source)
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 4
  const lit = new T.Mesh(new T.PlaneGeometry(w, d), new T.MeshLambertMaterial({ map }))
  lit.receiveShadow = true
  lit.position.set(0, y, z)
  lit.rotation.x = -Math.PI * 0.5
  parent.add(lit)
}

function boards(parent: T.Object3D, w: number, d: number, z: number) {
  floorSurface(parent, w, d, 0, z, (g, width, height) => {
    const rand = generator(704)
    const count = Math.round(w / 0.249)
    const tones = ['#dfb284', '#daab7a', '#eabe93', '#e4b486', '#e0af81']
    g.fillStyle = '#a96f43'
    g.fillRect(0, 0, width, height)
    for (let i = 0; i < count; i++) {
      const x = Math.round((width * i) / count)
      const span = Math.round((width * (i + 1)) / count) - x
      let y = 0
      while (y < height) {
        const length = Math.min(
          height - y,
          Math.max(1, Math.round((height / d) * ((y ? 2.2 : 0.4) + rand() * 2.3))),
        )
        g.fillStyle = tones[Math.floor(rand() * tones.length)]
        g.fillRect(x + 1, y + 1, span - 1, length - 1)
        g.fillStyle = '#fff7ca6b'
        g.fillRect(x + 1, y + 1, 1, length - 1)
        g.fillRect(x + 1, y + 1, span - 1, 1)
        for (let j = 0; j < 11; j++) {
          const px = x + (0.15 + rand() * 0.7) * span
          const start = y + length * rand() * 0.72
          const end = start + (y + length - start) * (0.24 + rand() * 0.75)
          g.strokeStyle = j % 3 ? '#a96f4318' : '#fff7ca23'
          g.lineWidth = 0.6 + 0.9 * rand()
          g.beginPath()
          g.moveTo(px, start)
          g.quadraticCurveTo(px + span * (rand() - 0.5) * 0.47, (start + end) / 2, px, end)
          g.stroke()
        }
        y += length
      }
    }
  })
}

function rug(parent: T.Object3D, w: number, d: number, z: number, theme: Room['rug']) {
  const palette = {
    sage: ['#70a18f', '#6d9e8c', '#639482', '#457866', '#5d907d', '#365b4e'],
    clay: ['#c5866c', '#b9785c', '#ac6e55', '#8f503c', '#ad674d', '#794330'],
    sky: ['#80a3bb', '#7199ad', '#648aa5', '#466987', '#6288a1', '#324d68'],
  }[theme]
  floorSurface(parent, w, d, 0.019, z, (g, width, height) => {
    const rand = generator(643)
    g.fillStyle = gradient(g, 0, height, ...palette.slice(0, 3))
    g.fillRect(0, 0, width, height)
    const threads = canvas(192, 192, (tile, width, height) => {
      for (let x = 0; x < width; x += 8) {
        const slant = x % 16 ? 3 : -3
        for (let y = -4; y < height + 4; y += 4) {
          tile.strokeStyle = rand() > 0.5 ? '#16342a12' : '#fff9c310'
          tile.lineWidth = 1 + rand()
          tile.beginPath()
          tile.moveTo(x, y - slant / 2)
          tile.lineTo(x + 8, y + slant / 2)
          tile.stroke()
        }
      }
    })
    const twill = g.createPattern(threads, 'repeat')
    const trim = Math.min(1, width / (w * texelsPerMeter))
    g.scale(trim, trim)
    const span = width / trim,
      depth = height / trim
    const band = (inset: number, weight: number, color: string) => {
      g.lineWidth = weight
      g.strokeStyle = color
      g.strokeRect(inset, inset, span - 2 * inset, depth - 2 * inset)
    }
    band(27, 54, palette[3])
    band(31, 29, palette[4])
    band(2, 4, palette[5])
    band(15, 4, '#d8c69c')
    band(47, 3, '#d8c69c')
    g.setLineDash([5, 4])
    band(7, 2, '#f1dcb594')
    band(58, 2, '#f1dcb5')
    g.setLineDash([])
    g.save()
    g.translate(span / 2, depth / 2)
    for (let j = 0; j < 4; j++) {
      const a = j % 2 ? depth : span,
        b = j % 2 ? span : depth
      const n = 2 * Math.round((a - 62) / 64)
      for (let i = 0; i < n; i++) {
        g.save()
        g.translate(31 + (i * (a - 62)) / n - a / 2, 31 - b / 2)
        g.rotate(Math.PI * 0.25)
        g.fillStyle = i % 2 ? '#ece3bb' : '#325f50'
        g.fillRect(-5, -5, 10, 10)
        g.restore()
      }
      g.rotate(Math.PI * 0.5)
    }
    g.restore()
    if (twill) {
      g.fillStyle = twill
      g.fillRect(0, 0, span, depth)
    }
  })
}

function furnish(s: Shapes, kind: Furniture, x: number, z: number, scale = 1.19, pot: Paint = ivory) {
  const { rod, box, oval, ring } = s
  if (kind === 'plant') plant(s, x, 0, z, scale, pot)
  if (kind === 'lamp') {
    rod(iron, v(x, 0.025, z), v(x, 0.077, z), 0.216, 0.195, 20)
    rod(0xd8a854, v(x, 0.071, z), v(x, 1.58, z), 0.022)
    rod(0xf4bd76, v(x, 1.28, z), v(x, 1.62, z), 0.25, 0.154, 24)
    ring(ivory, x, 1.286, z, 0.247, 0.014, 1, 1, Math.PI / 2)
    oval(0xffefbd, x, 1.28, z, 0.103, 0.073, 0.103)
  }
  if (kind === 'shelf') {
    box(wood, x, 0.625, z - 0.17, 0.739, 1.25, 0.056, 0.014)
    for (const sign of [-1, 1]) box(wood, x + sign * 0.35, 0.624, z, 0.052, 1.244, 0.41, 0.015)
    for (let i = 0; i < 4; i++) {
      const y = 0.093 + i * 0.38
      box(birch, x, y, z, 0.733, 0.057, 0.406, 0.013)
      if (i === 3) break
      for (let j = 0; j < 7; j++) {
        const h = 0.204 + 0.024 * ((j + 2 * i) % 5)
        box(
          bookColors[(j + i) % 5],
          x + (j - 3) * 0.086,
          y + 0.029 + h * 0.5,
          z + 0.024,
          0.076,
          h,
          0.285,
          0.004,
        )
        box(ivory, x + (j - 3) * 0.086, y + 0.089, z + 0.167, 0.067, 0.018, 0.006)
      }
    }
    plant(s, x - 0.1, 1.262, z, 0.51)
  }
  if (kind === 'coffee') {
    box(wood, x, 0.387, z, 0.706, 0.761, 0.48, 0.028)
    box(birch, x, 0.795, z, 0.76, 0.064, 0.54, 0.014)
    for (const side of [-1, 1]) {
      box(green, x + side * 0.167, 0.435, z + 0.249, 0.306, 0.575, 0.032, 0.016)
      oval(0xf6ba65, x + side * 0.055, 0.541, z + 0.27, 0.022, 0.023, 0.023)
    }
    box(iron, x - 0.093, 1.069, z - 0.048, 0.4, 0.466, 0.306, 0.042)
    box(0xd96840, x - 0.093, 1.24, z + 0.061, 0.41, 0.136, 0.273, 0.035)
    box(iron, x - 0.093, 0.85, z + 0.116, 0.413, 0.052, 0.248, 0.018)
    for (let j = 0; j < 3; j++)
      oval(j === 2 ? 0x9eddd3 : ivory, x - 0.204 + 0.109 * j, 1.237, z + 0.196, 0.024, 0.024, 0.012)
    rod(ivory, v(x - 0.094, 0.876, z + 0.156), v(x - 0.094, 1.018, z + 0.156), 0.059, 0.076, 20)
    ring(ivory, x - 0.02, 0.951, z + 0.155, 0.038, 0.011)
    rod(0xb38158, v(x + 0.214, 0.831, z), v(x + 0.214, 1.094, z), 0.088)
    rod(ivory, v(x + 0.214, 1.094, z), v(x + 0.214, 1.118, z), 0.094)
  }
}

export function scenery(scene: T.Scene, plan: Plan, decor: Room = defaultRoom()) {
  const { halfWidth: x, back: b, front: f, rows, columns } = plan
  const centre = (f + b) / 2
  const rand = generator(704)
  const room = groupAt(scene)
  const roof = groupAt(scene)
  const nearWall = groupAt(scene)
  const carpetWidth = columns === 3 ? 8.11 : columns === 1 ? 4.196 : 6.27
  const carpetDepth = 3.35 * (rows - 1) + (rows === 1 ? 4.55 : 3.74)
  const carpetZ = 1.675 * (rows - 1)
  boards(room, 2 * x, f - b, centre)
  rug(room, carpetWidth, carpetDepth, carpetZ, decor.rug)
  // A separate shell leaves the dollhouse open in overview mode.
  shapes(
    roof,
    ({ box, rod }) => {
      box(ivory, 0, 4.2, centre, x * 2 + 0.2, 0.2, f - b + 0.3)
      for (let i = -1; i <= 1; i++) {
        const px = i * x * 0.667
        box(wood, px, 4.0, centre, 0.19, 0.26, f - b)
        for (let j = 0; j < rows; j++) {
          const z = j * 3.35 - 0.47
          box(green, px, 3.2, z, 2.17, 0.113, 0.24, 0.028)
          box(0xfffae0, px, 3.137, z, 2.07, 0.037, 0.193, 0.012)
          for (const side of [-1, 1])
            rod(iron, v(px + 0.82 * side, 3.2, z), v(px + 0.82 * side, 4.1, z), 0.011)
        }
      }
    },
    false,
  )
  shapes(
    nearWall,
    ({ box }) => {
      box(0xffedce, 0, 2.07, f + 0.09, 2 * x, 4.14, 0.18)
      box(green, 0, 0.5, f - 0.034, 2 * x, 1, 0.068)
      for (let p = -x + 0.17; p < x; p += 0.34) box(0x316758, p, 0.5, f - 0.073, 0.029, 0.9, 0.032)
      box(wood, 0, 1.01, f - 0.047, 2 * x, 0.062, 0.108)
      box(wood, 0, 4.085, f + 0.075, 2 * x + 0.28, 0.146, 0.247)
      if (columns > 1)
        for (const side of [-1, 1]) {
          const px = side * (x - 0.73)
          box(green, px, 2.28, f - 0.071, 0.17, 0.51, 0.14, 0.044)
          box(0xeeb577, px, 2.19, f - 0.192, 0.087, 0.072, 0.313, 0.018)
          box(0xffdea1, px, 2.364, f - 0.274, 0.255, 0.377, 0.216, 0.049)
        }
      box(wood, 0, 2.14, f - 0.05, 4.63, 1.59, 0.1, 0.024)
    },
    false,
  )
  texture(nearWall, print(), 0, 2.14, f - 0.106, 4.48, 1.48, Math.PI)
  // Keep each side together with its fixtures. An open face must never leave
  // books, curtains, window reflections, or their picking volumes in mid-air.
  const backWall = groupAt(scene),
    leftWall = groupAt(scene),
    rightWall = groupAt(scene)
  shapes(
    room,
    ({ box }) => {
      box(0xb88056, 0, -0.13, centre, x * 2 + 0.26, 0.24, f - b + 0.22)
      box(0x7d5944, 0, -0.24, centre, x * 2 + 0.24, 0.087, f - b + 0.21, 0.023)
      box(0xe3ae76, 0, -0.044, centre, x * 2 + 0.31, 0.061, f - b + 0.27, 0.018)
    },
    false,
  )
  for (const side of [-1, 1])
    shapes(
      side < 0 ? leftWall : rightWall,
      ({ box }) => {
        box(0xfff1da, side * (x + 0.06), 2.055, centre, 0.12, 4.11, f - b + 0.21)
        box(0x467766, side * (x - 0.012), 0.47, centre, 0.028, 0.94, f - b)
        for (let z = b; z < f; z += 0.34) box(0x386457, side * (x - 0.038), 0.48, z, 0.033, 0.87, 0.027)
        box(wood, side * (x - 0.045), 0.943, centre, 0.095, 0.066, f - b)
        box(green, side * (x - 0.071), 0.068, centre, 0.092, 0.123, f - b)
        box(wood, side * (x + 0.035), 4.1, centre, 0.225, 0.12, f - b + 0.26)
      },
      false,
    )
  shapes(
    backWall,
    ({ box }) => {
      box(green, 0, 0.39, b + 0.01, 2 * x, 0.78, 0.12)
      const panels = Math.floor((x * 2) / 0.56)
      for (let i = 0; i < panels; i++)
        box(0x397260, (i - (panels - 1) / 2) * 0.56, 0.41, b + 0.084, 0.522, 0.688, 0.054)
    },
    false,
  )
  // Crop both ends equally in narrow rooms so the sun, boat and cabins retain their proportions.
  const lake = landscape(decor)
  // The east window looks onto a separate crop of the same shore. Slender
  // frames, a sill and wall-mounted fixtures stay clear of walkable space.
  const bay = Math.min(5.6, f - b - 2.54)
  const east = texture(rightWall, lake, x - 0.012, 2.39, centre, bay, 2.49, -Math.PI / 2)
  shapes(
    rightWall,
    (s) => {
      const { box } = s
      for (const side of [-1, 1]) {
        box(green, x - 0.041, 2.39 + 1.25 * side, centre, 0.1, 0.087, bay + 0.16)
        box(wood, x - 0.05, 2.39, centre + (side * bay) / 2, 0.122, 2.67, 0.12)
        box(green, x - 0.054, 2.39, centre + (side * bay) / 6, 0.072, 2.52, 0.069)
      }
      box(green, x - 0.048, 3.14, centre, 0.089, 0.065, bay)
      box(birch, x - 0.095, 1.115, centre, 0.228, 0.082, bay + 0.34, 0.016)
      box(wood, x - 0.115, 3.73, centre, 0.242, 0.177, bay + 0.37, 0.016)
      for (let k = 0; k < 6; k++)
        box(0xf2cc99, x - 0.121, 3.62 - 0.056 * k, centre, 0.106, 0.04, bay - 0.16, 0, 0, 0, -0.48)
      plant(s, x - 0.113, 1.155, centre + bay * 0.38, 0.418, ivory)
      plant(s, x - 0.108, 1.155, centre + bay * 0.317, 0.37, 0xe09869)
    },
    false,
  )
  // Pinboards next to the bookcase, with small paper cards and brass pins.
  shapes(
    leftWall,
    ({ box, oval }) => {
      for (let z = 2.984; z < f - 0.98; z += 2.849) {
        box(wood, -x + 0.037, 2.18, z, 0.1, 1.458, 2.043, 0.03)
        box(0xc69465, -x + 0.089, 2.18, z, 0.02, 1.32, 1.915)
        for (let i = 0; i < 6; i++) {
          const p = z + ((i % 3) - 1) * 0.568,
            y = 2.444 - Math.floor(i / 3) * 0.561
          box(
            [ivory, 0xf6cd67, 0x83bcae, 0xde8b6a, ivory, 0xffda96][i],
            -x + 0.113,
            y,
            p,
            0.022,
            0.43,
            0.381,
            0.006,
            0.18 * Math.cos(i * 2.6),
          )
          oval([0xad5834, green][i % 2], -x + 0.145, y + 0.155, p, 0.027, 0.031, 0.031)
          for (let j = 0; j < 3; j++)
            box(0x86775e, -x + 0.127, y + 0.044 - 0.069 * j, p, 0.009, 0.019, 0.227 - 0.018 * j)
        }
      }
    },
    false,
  )
  const rear = texture(backWall, lake, 0, 2.414, b - 0.117, 2 * x, 3.445)
  const updatePanorama = panorama(rear, east)
  shapes(backWall, (s) => {
    const { box, rod, oval } = s
    box(wood, 0, 0.763, b + 0.16, 2 * x, 0.065, 0.56)
    box(birch, 0, 0.809, b + 0.16, 2 * x, 0.039, 0.57)
    const n = columns === 3 ? 7 : 5
    for (let k = 0; k <= n; k++) box(green, 2 * x * (k / n - 0.5), 2.45, b, 0.071, 3.33, 0.123)
    box(green, 0, 3.09, b, x * 2, 0.066, 0.123)
    box(wood, 0, 3.904, b, 2 * x, 0.358, 0.223)
    for (const side of [-1, 1]) {
      // Natural linen blinds over the two outer panes.
      const px = side * (x - x / n)
      for (let k = 0; k < 13; k++)
        box(0xe8bf83, px, 3.64 - 0.073 * k, b + 0.102, (2 * x) / n, 0.057, 0.122, 0, -0.34)
      for (const edge of [-1, 1]) box(wood, px + edge * 0.42, 3.213, b + 0.179, 0.014, 0.949, 0.018)
      plant(s, side * (x - 1.4), 0.829, b + 0.193, 0.647, side > 0 ? 0xce7754 : ivory)
      for (let j = 0; j < 4; j++)
        box(
          bookColors[j],
          side * (x - 2 + j * 0.087),
          0.986,
          b + 0.223,
          0.08,
          0.31,
          0.237,
          0,
          0,
          0,
          j === 0 ? 0.105 : 0,
        )
    }
    // Trailing vines around the window lights.
    for (const side of [-1, 1]) {
      const px = side * (x - 0.44)
      rod(0xc78355, v(px, 2.405, b + 0.336), v(px, 2.667, b + 0.336), 0.152, 0.223)
      for (const dx of [-0.18, 0.18]) rod(wood, v(px + dx, 2.57, b + 0.33), v(px, 3.774, b + 0.33), 0.008)
      for (let strand = 0; strand < 7; strand++) {
        const dx = (strand - 3) * 0.075
        const count = 3 + Math.floor(7 * rand())
        for (let i = 0; i < count; i++) {
          const sway = Math.sin(i * 0.63 + strand) * 0.037
          oval(
            [0x549559, 0x79ad51, 0x306a47][i % 3],
            px + dx + sway,
            2.689 - i * 0.081,
            b + 0.5 + Math.cos(strand + i) * 0.025,
            0.077,
            0.107,
            0.055,
            0.14,
            0.24,
            i % 2 ? 0.7 : -0.7,
            true,
          )
        }
      }
    }
  })
  contacts(backWall, (spot) => {
    for (const side of [-1, 1]) {
      spot(side * (x - 1.4), 0.831, b + 0.2, 0.49, 0.385, 0.39)
      spot(side * (x - 1.86), 0.831, b + 0.221, 0.63, 0.4, 0.38)
    }
  })
  shapes(room, (s) => {
    for (const corner of ['rightWindow', 'leftWindow', 'leftSofa', 'rightSofa'] as const) {
      const { x, z } = cornerPoint(plan, corner)
      furnish(
        s,
        decor.furniture[corner],
        x,
        z,
        corner === 'rightWindow' ? 1.68 : corner === 'leftWindow' ? 1.8 : 1.41,
        corner === 'leftSofa' ? 0xdb9668 : corner === 'rightWindow' ? 0xd5a065 : ivory,
      )
    }
    for (const item of plan.furniture) furnish(s, item.kind, item.x, item.z)
    plant(s, x - 0.45, 0, 1.58, 1.52, 0xe58d5a)
  })
  shapes(leftWall, (s) => {
    const { box } = s
    // Alder shelves along the side wall.
    for (let i = 0; i < 6; i++) {
      const y = 0.105 + i * 0.475
      box(0xc39064, -x + 0.298, y, 0.48, 0.599, 0.053, 2.55)
      if (i === 5) break
      for (let j = 0; j < 22; j++) {
        if ((j > 7 && j < 12) || j < 2 || j > 19) continue
        const h = 0.25 + 0.148 * rand(),
          z = -0.715 + j * 0.11
        box(bookColors[Math.floor(rand() * 5)], -x + 0.346, y + 0.026 + h / 2, z, 0.378, h, 0.103)
        box(ivory, -x + 0.536, y + 0.089, z, 0.004, 0.028, 0.087)
      }
      box(green, -x + 0.33, y + 0.148, 0.316, 0.404, 0.242, 0.418, 0.015)
      box(birch, -x + 0.54, y + 0.148, 0.316, 0.012, 0.058, 0.14)
    }
    for (const side of [-1, 1]) box(wood, -x + 0.286, 1.295, 0.48 + side * 1.269, 0.583, 2.429, 0.072)
    plant(s, -x + 0.318, 2.508, 1.25, 0.763)
  })
  shapes(room, (s) => {
    const { box, rod } = s
    // A low sofa, end tables and a reading light in front of the workstations.
    box(0xa65540, 0, 0.276, f - 0.47, 3.52, 0.391, 0.88, 0.107)
    box(0xca7046, 0, 0.704, f - 0.113, 3.54, 0.801, 0.235, 0.098)
    // Piped seams and a striped throw draped over the sofa.
    for (const side of [-1, 1]) box(0xb55b39, side * 0.548, 0.729, f + 0.005, 0.013, 0.603, 0.013)
    box(0x549890, -1.036, 1.107, f - 0.192, 0.606, 0.044, 0.393, 0.02)
    box(0x549890, -1.036, 0.875, f + 0.017, 0.606, 0.473, 0.038, 0.016)
    for (const y of [0.701, 0.748]) box(0xf7d7a0, -1.036, y, f + 0.037, 0.606, 0.023, 0.005)
    for (let i = 0; i < 12; i++) box(ivory, -1.31 + i * 0.05, 0.62, f + 0.016, 0.023, 0.052, 0.017)
    for (let i = -1; i <= 1; i++) {
      box(0xe99161, i * 1.046, 0.489, f - 0.559, 1.042, 0.213, 0.675, 0.085)
      box(0xe38a58, i * 1.048, 0.78, f - 0.321, 1.043, 0.573, 0.234, 0.082, -0.186)
    }
    for (const side of [-1, 1]) {
      box(0xd8784b, side * 1.654, 0.547, f - 0.451, 0.239, 0.628, 0.958, 0.085)
      box(
        side < 0 ? 0x327369 : 0xf2cf76,
        side * 1.265,
        0.795,
        f - 0.538,
        0.441,
        0.394,
        0.23,
        0.106,
        -0.208,
        0.12 * side,
        -0.282 * side,
      )

      for (const edge of [-1, 1])
        rod(
          wood,
          v(side * 0.824, 0, f - 1.687 + edge * 0.315),
          v(side * 0.788, 0.343, f - 1.687 + edge * 0.289),
          0.038,
          0.053,
        )
    }
    box(wood, 0, 0.38, f - 1.68, 1.944, 0.092, 0.88, 0.045)
    box(birch, 0, 0.434, f - 1.68, 1.95, 0.039, 0.886, 0.019)
    for (let j = 0; j < 3; j++)
      box(
        bookColors[4 - j],
        -0.49,
        0.479 + j * 0.058,
        f - 1.66,
        0.478,
        0.057,
        0.309,
        0.005,
        0,
        (j - 1) * 0.12,
      )
    plant(s, 0.47, 0.454, f - 1.68, 0.54, green)
    if (columns === 1) return
    const px = x - 1.545
    rod(iron, v(px, 0.045, f - 0.625), v(px, 1.83, f - 0.625), 0.027)
    rod(iron, v(px, 0, f - 0.625), v(px, 0.069, f - 0.625), 0.225)
    rod(0xffdea0, v(px, 1.52, f - 0.625), v(px, 1.876, f - 0.625), 0.332, 0.189, 23)
  })
  contacts(
    room,
    (spot) => {
      for (const side of [-1, 1]) {
        if (decor.furniture[side < 0 ? 'leftWindow' : 'rightWindow'] !== 'empty')
          spot(side * (x - 0.55), 0.021, b + 0.68, 1.9, 1.26, 0.34)
        if (decor.furniture[side < 0 ? 'leftSofa' : 'rightSofa'] !== 'empty')
          spot(side * (x - 0.59), 0.021, f - 0.68, 1.83, 1.51, 0.34)
        spot(side * (x - 0.051), 0.002, centre, 0.712, (f - b) * 2, 0.31)
      }
      for (const item of plan.furniture)
        spot(item.x, 0.021, item.z, item.width * 1.64, item.depth * 1.58, 0.36)
      if (columns > 1) spot(x - 1.545, 0.002, f - 0.625, 0.9, 0.74, 0.48)
      spot(0, 0.002, b, 2 * x * 2, 0.729, 0.36)
      spot(0, 0.003, f - 0.379, 5, 2.45, 0.48)
      spot(0, 0.025, f - 1.68, 2.56, 1.38, 0.36)
      spot(-0.49, 0.457, f - 1.66, 0.8, 0.6, 0.37)
      spot(0.47, 0.457, f - 1.68, 0.528, 0.475, 0.42)
      spot(x - 0.45, 0.022, 1.58, 1.85, 1.75, 0.43)
    },
    plan,
  )
  contacts(room, (spot) => spot(0, -0.31, centre, x * 3.81, (f - b) * 1.81, 0.34))
  contacts(leftWall, (spot) => spot(-x + 0.38, 0.022, 0.48, 1.9, 4.51, 0.46), plan)

  // An orthographic projection has parallel rays. A dot product with the
  // view direction, unlike the eye position, also works after panning.
  const direction = new T.Vector3()
  function cutaway(camera: T.Camera, overview: boolean) {
    camera.getWorldDirection(direction)
    const front = backWall.visible,
      shelf = leftWall.visible
    const edge = 1e-6
    roof.visible = !overview
    nearWall.visible = !overview || direction.z > edge
    backWall.visible = !overview || direction.z < -edge
    leftWall.visible = !overview || direction.x <= edge
    rightWall.visible = !overview || direction.x >= -edge
    updatePanorama(camera, overview)
    return front !== backWall.visible || shelf !== leftWall.visible
  }
  return { cutaway, backWall, walls: [room, nearWall, backWall, leftWall, rightWall] }
}
