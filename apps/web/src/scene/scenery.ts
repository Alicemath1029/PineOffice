import * as T from 'three'
import { greenery } from './foliage.js'
import { bakeRoom } from './indirect.js'
import { roomEnvelope } from './framing.js'
import { terrace } from './terrace.js'
import { bleed, lakeHeight, lakeWidth, panorama } from './panorama.js'
import {
  canvas,
  contacts,
  groupAt,
  shapes,
  staticTexture,
  texture,
  v,
  type Shapes,
  type Paint,
} from './shapes.js'
import { cornerPoint, type Plan } from './layout.js'
import { defaultRoom, type Room, type Furniture } from '../../../../packages/shared/room.js'
import { daylightMix, sky, type Daylight } from './weather.js'

const wood = 0x65432c,
  birch = 0xddbc8d,
  green = 0x324a46,
  ivory = 0xede9e1,
  iron = 0x303b3d
export const bookColors = [0xb09372, 0x485957, 0xe2ded5, 0x978679, 0x899f9f]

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
  // Satin ceramic cylinder with a recessed foot and a fine rolled lip.
  potSegment(0, 0.029, 0.17, 0.17, 0x5c5752)
  potSegment(0.029, 0.38, 0.211, 0.187, pot)
  potSegment(0.371, 0.396, 0.214, 0.214, pot)
  potSegment(0.39, 0.398, 0.196, 0.196, 0x433830)
  const rand = generator(Math.floor(800 + Math.abs(x * 157 + z * 211)))
  const leafColors = [0x245048, 0x667e52, 0x839968, 0x356151, 0x476e55]
  // Stagger leaves along the stems rather than growing a rosette from the rim.
  for (let stem = 0; stem < 3; stem++) {
    const angle = stem * 2.09 + rand()
    const top = (1.08 - stem * 0.14) * s
    const dx = Math.cos(angle) * 0.156 * s
    const dz = Math.sin(angle) * 0.156 * s
    const base = v(x, y + 0.37 * s, z)
    const tip = v(x + dx, y + top, z + dz)
    rod(0x635942, base, tip, 0.012 * s, 0.005 * s, 6)
    for (let i = 0; i < 7; i++) {
      const sprout = base.clone().lerp(tip, 0.22 + i * 0.123)
      const a = angle + i * 2.4
      const r = (0.15 + 0.065 * rand() - i * 0.014) * s
      const center = v(
        sprout.x + Math.cos(a) * r,
        sprout.y + (0.03 + i * 0.008) * s,
        sprout.z - Math.sin(a) * r,
      )
      rod(0x556844, sprout, center, 0.004 * s, 0.002 * s, 5)
      const size = (0.84 + 0.34 * rand()) * s
      oval(
        leafColors[Math.floor(rand() * leafColors.length)],
        center.x,
        center.y,
        center.z,
        0.017 * size,
        0.144 * size,
        0.071 * size,
        0,
        a,
        -1.48 + 0.122 * i + 0.2 * rand(),
        true,
      )
    }
  }
}

function gradient(g: CanvasRenderingContext2D, top: number, bottom: number, ...colors: string[]) {
  const paint = g.createLinearGradient(0, top, 0, bottom)
  colors.forEach((color, i) => paint.addColorStop(i / (colors.length - 1), color))
  return paint
}

// A single illustrated panorama. Render the reflected shore and the small wavelets
// into the texture once, so even close to the glass there is no extra render pass.
const cottages = [
  [1188, 382, 0.8],
  [1237, 375, 0.79],
  [1272, 373, 1.07],
  [1317, 382, 0.95],
  [1424, 388, 1.04],
  [1461, 387, 0.69],
]

// Static source artwork is read-only. Each world paints its own weather
// and lighting onto a different canvas.
let lakeArtwork: HTMLCanvasElement | undefined
function landscape() {
  return canvas(lakeWidth, lakeHeight + 2 * bleed, (g, w) => {
    const h = lakeHeight
    g.translate(0, bleed)
    const rand = generator(619)
    const boatX = 722,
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
    g.fillStyle = gradient(g, 0, shore, '#669cbe', '#a0c6dc', '#d4e3ec', '#ffeace')
    g.fillRect(0, -bleed, w, shore + bleed)
    // Several scales of seeded relief break up the skyline. Scatter the distant
    // ridges into the haze, keeping a low saddle directly under the sun.
    const ridge = (crest: number[], color: string, mist: string, roughness: number, snow = false) => {
      const heights = new Float32Array(w + 1)
      let peaks = crest
      while (peaks.length - 1 < w) {
        const split = [peaks[0]]
        for (let k = 1; k < peaks.length; k++) {
          const midpoint = (peaks[k - 1] + peaks[k]) / 2 + (rand() - 0.5) * roughness
          split.push(midpoint, peaks[k])
        }
        peaks = split
        roughness *= 0.645
      }
      g.beginPath()
      g.moveTo(0, shore)
      for (let x = 0; x <= w; x++) {
        heights[x] = peaks[Math.round((x * (peaks.length - 1)) / w)]
        g.lineTo(x, heights[x])
      }
      g.lineTo(w, shore)
      g.fillStyle = gradient(g, Math.min(...crest), shore, color, mist)
      g.fill()
      if (snow) {
        // A broken snowline favours the faces turned toward the morning light.
        g.save()
        g.clip()
        g.fillStyle = gradient(g, 172, 252, '#faf9f7d4', '#f7f8fa8e', '#f5f7fc00')
        g.beginPath()
        g.moveTo(0, 0)
        for (let x = 0; x <= w; x++) {
          const y = heights[x]
          const slope = heights[Math.max(0, x - 7)] - heights[Math.min(w, x + 7)]
          const edge = 0.32 + Math.sin(x * 0.21) * 0.11 + Math.cos(x * 0.45) * 0.05 + 0.12 * rand()
          g.lineTo(x, y + Math.max(0, (262 - y) * edge + 0.8 * slope))
        }
        g.lineTo(w, 0)
        g.fill()
        g.restore()
      }
    }
    ridge(
      [265, 207, 276, 216, 260, 311, 304, 264, 252, 225, 170, 258, 243, 202, 235, 274, 211],
      '#9fb8c7',
      '#e4e7e7',
      42,
      true,
    )
    ridge(
      [276, 303, 274, 312, 268, 323, 353, 303, 282, 259, 298, 271, 249, 279, 277, 246, 264],
      '#84a1b1',
      '#cadae0',
      26,
    )
    ridge(
      [299, 274, 299, 334, 322, 362, 360, 342, 334, 327, 309, 291, 320, 326, 307, 297, 304],
      '#5f818e',
      '#c2d3d7',
      19,
    )
    ridge(
      [300, 321, 340, 355, 372, 380, 392, 389, 361, 353, 336, 344, 365, 345, 335, 314, 320],
      '#456c71',
      '#92b2b1',
      14,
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
      g.scale(s * 0.56, s * 0.56)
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
      pine(x, shore - 0.87 * rise - 16 * rand(), 56, '#577875')
    }
    fill('#6f8275', 'M1117 399 Q1211 358 1402 381 T1610 398Z')
    for (const [x, y, s] of cottages) {
      g.save()
      g.translate(x, y)
      g.scale(s * 0.8, s * 0.8)
      fill('#e9d9c3', 'M-15 -15 L-5 -26 L6 -15 V0 H-15Z')
      fill('#cfa87a', 'M5 -15 H20 V0 H5Z')
      fill('#5a5456', 'M-20 -14 L-6 -28 H10 L24 -14 H4 L-6 -23 L-15 -14Z')
      fill('#487171', 'M-9 0 V-10 H-3 V0Z M9 -10 H13 V-5 H9Z')
      g.restore()
    }
    for (const x of [1156, 1207, 1214, 1289, 1343, 1390, 1448, 1499, 1509])
      pine(x, 355 + rand() * 18, 44, '#385b5a')
    fill('#385b5a', 'M0 394 Q195 370 375 393 Q665 398 877 393 T1343 388 T1752 383 L1920 366 V399 H0Z')

    // Flip the shore into the water in progressively fainter, displaced strips.
    g.fillStyle = gradient(g, shore, h, '#bbd0d9', '#86aebe', '#598393')
    g.fillRect(0, shore, w, h + bleed - shore)
    const reflection = canvas(w, 132, (r) => {
      r.translate(0, 132)
      r.scale(1, -1)
      r.drawImage(g.canvas, 0, bleed + shore - 132, w, 132, 0, 0, w, 132)
    })
    for (let i = 0; i < 33; i++) {
      g.globalAlpha = 0.48 * (1 - i / 33)
      g.drawImage(reflection, 0, i * 4, w, 4, (rand() - 0.5) * i, shore + 2 * i, w, 2)
    }
    g.globalAlpha = 1
    for (let i = 0; i < 1050; i++) {
      oval(
        i % 4 ? '#f4fcff63' : '#33526936',
        rand() * w,
        shore + rand() * 130,
        3 + rand() * 36,
        0.25 + rand() * 0.75,
      )
    }
    // A tiny cutter skims the edge of the sunlight.
    g.save()
    g.translate(boatX, 468)
    g.scale(0.67, 0.67)
    oval('#365b7490', -4, 3, 39, 2.6)
    for (let i = 0; i < 12; i++) oval('#fff3cf7a', rand() * 22 - 8, i * 2.5 + 5, 11 - i * 0.6, 1)
    fill('#8e513b', 'M-25 -6 L32 -8 L21 1 H-18Z M0 0 V-65 H2 V0Z')
    fill('#fffbe4', 'M-2 -12 H-26 Q-21 -40 -2 -59Z')
    fill('#efe1cb', 'M5 -12 V-51 Q22 -33 25 -14Z')
    fill('#a9523e', 'M0 -65 V-57 L-16 -62Z')
    fill('#fff5cd', 'M19 0 Q52 -5 97 1 Q53 -1 19 3Z')
    g.restore()
    for (let i = 0; i < 3; i++) {
      for (let x = -22; x < w + 24; x += 6 + rand() * 10) {
        const y =
          468 +
          36 * i +
          38 * Math.sin(x / 142 - 0.2 + i) +
          56 * Math.exp(-(((x - boatX) / 159) ** 2)) +
          rand() * 58
        pine(x, y, 110 + rand() * 77, ['#527774', '#305956', '#214447'][i])
      }
    }
    // At a grazing angle the visible slice extends well beyond the original
    // crop. Finish both edges in a solid colour so clamping leaves no streaks.
    g.fillStyle = gradient(g, h - 24, h + 94, '#21444700', '#133533')
    g.fillRect(0, h - 24, w, bleed + 24)
  })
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
  finish: 'boards' | Room['rug'],
  paint: (g: CanvasRenderingContext2D, width: number, height: number) => void,
) {
  const scale = Math.min(texelsPerMeter, 2048 / Math.max(w, d))
  const map = staticTexture(`floor:${finish}:${w}:${d}`, () =>
    canvas(Math.round(w * scale), Math.round(d * scale), paint),
  )
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 4
  const lit = new T.Mesh(new T.PlaneGeometry(w, d), new T.MeshLambertMaterial({ map }))
  lit.receiveShadow = true
  lit.position.set(0, y, z)
  lit.rotation.x = -Math.PI * 0.5
  parent.add(lit)
}

function boards(parent: T.Object3D, w: number, d: number, z: number) {
  floorSurface(parent, w, d, 0, z, 'boards', (g, width, height) => {
    const rand = generator(704)
    const count = Math.round(w / 0.258)
    const tones = ['#d3c3ab', '#d8c6b0', '#e2d2be', '#d8c8b0', '#d9cbb8']
    g.fillStyle = '#a4998b'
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
        g.fillStyle = '#fffaf251'
        g.fillRect(x + 1, y + 1, 1, length - 1)
        g.fillRect(x + 1, y + 1, span - 1, 1)
        for (let j = 0; j < 11; j++) {
          const px = x + (0.15 + rand() * 0.7) * span
          const start = y + length * rand() * 0.72
          const end = start + (y + length - start) * (0.24 + rand() * 0.75)
          g.strokeStyle = j % 3 ? '#95775521' : '#fffbee32'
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
    sage: ['#97a69a', '#9faa99', '#a1a794', '#727e73', '#a7ad9c', '#60786a'],
    clay: ['#c59f8e', '#b89383', '#ad8877', '#956c58', '#b99586', '#82624f'],
    sky: ['#9ab2bd', '#8ca4b0', '#7b919e', '#647885', '#98b0be', '#536a73'],
  }[theme]
  floorSurface(parent, w, d, 0.019, z, theme, (g, width, height) => {
    const rand = generator(643)
    g.fillStyle = gradient(g, 0, height, ...palette.slice(0, 3))
    g.fillRect(0, 0, width, height)
    const threads = canvas(192, 192, (tile, width, height) => {
      for (let x = 0; x < width; x += 8) {
        const slant = x % 16 ? 3 : -3
        for (let y = -4; y < height + 4; y += 4) {
          tile.strokeStyle = rand() > 0.5 ? '#1320221c' : '#fffdf720'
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
    // A narrow bound edge and a double pick of undyed yarn.
    band(9, 18, palette[3])
    band(8, 10, palette[4])
    band(1, 2, palette[5])
    band(23, 2, '#e9e9d998')
    band(28, 2, '#e9e9d973')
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
    rod(0x88745e, v(x, 0.071, z), v(x, 1.58, z), 0.022)
    rod(0xe5d9c5, v(x, 1.28, z), v(x, 1.62, z), 0.25, 0.154, 24)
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
    box(0x79736a, x - 0.093, 1.24, z + 0.061, 0.41, 0.136, 0.273, 0.035)
    box(iron, x - 0.093, 0.85, z + 0.116, 0.413, 0.052, 0.248, 0.018)
    for (let j = 0; j < 3; j++)
      oval(j === 2 ? 0x9eddd3 : ivory, x - 0.204 + 0.109 * j, 1.237, z + 0.196, 0.024, 0.024, 0.012)
    rod(ivory, v(x - 0.094, 0.876, z + 0.156), v(x - 0.094, 1.018, z + 0.156), 0.059, 0.076, 20)
    ring(ivory, x - 0.02, 0.951, z + 0.155, 0.038, 0.011)
    rod(0xb38158, v(x + 0.214, 0.831, z), v(x + 0.214, 1.094, z), 0.088)
    rod(ivory, v(x + 0.214, 1.094, z), v(x + 0.214, 1.118, z), 0.094)
  }
}

// These two cabinets have matching clearance boxes in the wide studio
// plan. Each stays with its wall when the camera turns through the room.
function studioCabinets(leftWall: T.Group, rightWall: T.Group, plan: Plan) {
  const linen = 0xf3e6c8,
    brass = 0xb48e59
  const shop = groupAt(leftWall, -4.96, 0, -1.86)
  shop.rotation.y = Math.PI / 2
  shapes(shop, (s) => {
    const { box, rod, oval, ring } = s
    box(0x354b43, 0, 0.405, 0, 1.7, 0.793, 0.698, 0.017)
    box(0xb8956b, 0, 0.838, 0, 1.75, 0.079, 0.734, 0.017)
    for (const x of [-0.56, 0, 0.56]) {
      box(0x466353, x, 0.427, 0.351, 0.553, 0.689, 0.023, 0.007)
      box(brass, x, 0.698, 0.388, 0.17, 0.018, 0.032, 0.008)
    }
    box(0x242c2c, 0.06, 1.155, 0.07, 0.58, 0.559, 0.47, 0.041)
    box(0xa7aa9d, 0.06, 1.376, 0.08, 0.597, 0.163, 0.47, 0.037)
    box(0x918b82, 0.06, 0.913, 0.237, 0.534, 0.052, 0.235, 0.017)
    rod(0x222826, v(0.06, 1.25, 0.252), v(0.06, 1.328, 0.252), 0.095)
    rod(0x382a20, v(0.128, 1.28, 0.252), v(0.29, 1.28, 0.412), 0.021)
    for (const x of [-0.146, -0.072, 0.002, 0.2]) oval(0x263030, x, 1.385, 0.317, 0.021, 0.023, 0.017)
    for (const x of [0.041, 0.477, 0.63]) {
      const y = x < 0.1 ? 0.938 : 0.876
      rod(linen, v(x, y, 0.233), v(x, y + 0.112, 0.233), 0.057, 0.065)
      rod(0x604332, v(x, y + 0.102, 0.233), v(x, y + 0.114, 0.233), 0.056)
      ring(linen, x + 0.069, y + 0.06, 0.233, 0.032, 0.008)
    }
    plant(s, -0.526, 0.876, 0, 0.5, 0xc89671)
    for (const y of [1.78, 2.33]) {
      box(0x956b46, 0, y, -0.217, 1.65, 0.048, 0.23, 0.008)
      for (let i = 0; i < 6; i++) {
        const x = -0.65 + i * 0.248,
          h = 0.17 + 0.1 * Math.sin(i * 7 + y * 10) ** 2
        rod(
          i % 3 === 0 ? 0x634134 : i % 2 === 0 ? 0xd1baa0 : 0xd4d2b8,
          v(x, y + 0.024, -0.2),
          v(x, y + h, -0.2),
          0.08,
        )
        rod(0x836041, v(x, y + h, -0.2), v(x, y + h + 0.024, -0.2), 0.083)
        box(linen, x, y + 0.108, -0.118, 0.071, 0.052, 0.008)
      }
    }
  })
  shapes(rightWall, (s) => {
    const { box } = s
    box(0x564835, 4.98, 0.44, -1.4, 0.61, 0.85, 1.5, 0.023)
    box(0xceaa80, 4.976, 0.895, -1.4, 0.68, 0.09, 1.56, 0.016)
    for (let k = 0; k < 4; k++) box(0xdac498, 4.667, 0.44, -1.951 + 0.365 * k, 0.036, 0.72, 0.35, 0.012)
    plant(s, 4.93, 0.938, -1.74, 0.58, 0xbd7f5c)
    for (let i = 0; i < 4; i++)
      box(
        [0x5b3b2d, 0xf1e3c7, 0x7f8a77, 0xd7e2d8][i],
        4.926,
        0.962 + i * 0.052,
        -1.08,
        0.355,
        0.049,
        0.461,
        0.004,
        0,
        0.07 * i,
      )
  })
  contacts(leftWall, (spot) => spot(-4.96, 0.021, -1.86, 1.7, 2.5, 0.79), plan)
  contacts(rightWall, (spot) => spot(4.976, 0.017, -1.4, 1.685, 2.33, 0.63), plan)
}

export function* scenery(scene: T.Scene, plan: Plan, decor: Room = defaultRoom()) {
  const { halfWidth: x, back: b, front: f, rows, columns } = plan
  const centre = (f + b) / 2
  const [wood, birch, frame, slat] = {
    lake: [0x65432c, 0xddbc8d, 0x745139, 0xb69673],
    city: [0x232531, 0x896956, 0x29282b, 0x353f48],
    study: [0xc09c7a, 0xffebcf, 0xb3855b, 0xecd4b1],
    pine: [0x235b45, 0xddbc8d, 0x2b513d, 0x527c57],
  }[decor.theme ?? 'lake']
  const shell = roomEnvelope(plan)
  const { halfWidth: outerX, beam: beamTop, floor: grade } = shell
  const ground = terrace(scene, shell)
  const beamBase = beamTop - 0.12
  const plinthTop = -0.0135
  const rand = generator(704)
  const room = groupAt(scene)
  const roof = groupAt(scene)
  const fixtures = groupAt(scene)
  const nearWall = groupAt(scene)
  const studio = plan.studio
  const carpetWidth =
    plan.inward && columns > 1
      ? 2 * x - 2.38
      : studio
        ? 8.47
        : columns === 3
          ? 8.11
          : columns === 1
            ? 4.196
            : 6.27
  const carpetDepth = 3.35 * (rows - 1) + (studio ? 5.44 : plan.inward ? 4.82 : rows === 1 ? 4.55 : 3.74)
  const carpetZ = studio ? -0.17 : 1.675 * (rows - 1)
  boards(room, 2 * x, f - b, centre)
  rug(room, carpetWidth, carpetDepth, carpetZ, decor.rug)
  yield
  // A separate shell leaves the dollhouse open in overview mode.
  shapes(
    roof,
    ({ box }) => {
      box(ivory, 0, 4.2, centre, x * 2 + 0.2, 0.2, f - b + 0.3)
      for (let i = -1; i <= 1; i++) {
        const px = i * x * 0.667
        box(wood, px, 4.0, centre, 0.19, 0.26, f - b)
      }
    },
    false,
  )
  shapes(
    fixtures,
    ({ box, rod }) => {
      for (let i = -1; i <= 1; i++) {
        const px = i * x * 0.667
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
      box(0xebe7d8, 0, (4.14 + plinthTop) / 2, f + 0.06, 2 * x, 4.14 - plinthTop, 0.12)
      box(green, 0, 0.5, f - 0.034, 2 * x, 1, 0.068)
      for (let p = -x + 0.17; p < x; p += 0.34) box(0x48534d, p, 0.5, f - 0.073, 0.029, 0.9, 0.032)
      box(wood, 0, 1.01, f - 0.047, 2 * x, 0.062, 0.108)
      box(wood, 0, beamTop - 0.073, f + 0.02, 2 * x, 0.146, 0.22)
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
  texture(nearWall, staticTexture('print', print), 0, 2.14, f - 0.106, 4.48, 1.48, Math.PI)
  // Keep each side together with its fixtures. An open face must never leave
  // books, curtains, window reflections, or their picking volumes in mid-air.
  const backWall = groupAt(scene),
    leftWall = groupAt(scene),
    rightWall = groupAt(scene)
  // Use one outside edge for the plinth, beam and the exposed ends of each
  // side wall. The end caps disappear with their own wall on camera turns.
  const trimWidth = 0.225
  shapes(
    room,
    ({ box }) => {
      box(
        0xab9277,
        0,
        (plinthTop + grade) / 2,
        centre,
        outerX * 2,
        plinthTop - grade,
        shell.front - shell.back,
        0.009,
      )
    },
    false,
  )
  for (const side of [-1, 1])
    shapes(
      side < 0 ? leftWall : rightWall,
      ({ box }) => {
        box(
          0xebe7d8,
          side * (x + 0.06),
          (4.11 + plinthTop) / 2,
          centre,
          0.12,
          4.11 - plinthTop,
          f - b + 0.21,
        )
        box(0xc5b39c, side * (x - 0.012), 0.47, centre, 0.028, 0.94, f - b)
        for (let z = b; z < f; z += 0.34) box(0xafa08d, side * (x - 0.038), 0.48, z, 0.033, 0.87, 0.027)
        box(wood, side * (x - 0.045), 0.943, centre, 0.095, 0.066, f - b)
        box(green, side * (x - 0.071), 0.068, centre, 0.092, 0.123, f - b)
        const trimX = side * (outerX - trimWidth / 2)
        box(wood, trimX, beamBase + 0.06, centre, trimWidth, 0.12, f - b + 0.26)
        for (const z of [b - 0.11, f + 0.11])
          box(wood, trimX, (beamBase + plinthTop) / 2, z, trimWidth, beamBase - plinthTop, 0.04)
      },
      false,
    )
  shapes(
    backWall,
    ({ box }) => {
      // A floating oak credenza with shadow reveals below the picture window.
      box(iron, 0, (0.78 + plinthTop) / 2, b + 0.148, 2 * x, 0.78 - plinthTop, 0.27)
      const panels = Math.round((2 * x) / 0.83)
      const span = (2 * x) / panels
      for (let i = 0; i < panels; i++) {
        const center = (i - (panels - 1) / 2) * span
        box(0x8c7053, center, 0.41, b + 0.292, span - 0.01, 0.616, 0.024)
        for (let rib = -4; rib <= 4; rib++) {
          box(slat, center + (rib * span) / 9, 0.41, b + 0.312, span / 9 - 0.011, 0.617, 0.025)
        }
      }
    },
    false,
  )
  yield
  // Crop both ends equally in narrow rooms so the sun, boat and cabins retain their proportions.
  const shoreline =
    decor.theme === 'city' ? canvas(lakeWidth, lakeHeight + 2 * bleed) : (lakeArtwork ??= landscape())
  const lake = canvas(shoreline.width, shoreline.height)
  const context = lake.getContext('2d')!
  // The east window and the back window share one horizon. Slender
  // frames, a sill and wall-mounted fixtures stay clear of walkable space.
  const bay = Math.min(5.6, f - b - 2.54)
  const east = texture(rightWall, lake, x - 0.012, 2.39, centre, bay, 2.49, -Math.PI / 2)
  shapes(
    rightWall,
    (s) => {
      const { box } = s
      for (const side of [-1, 1]) {
        box(iron, x - 0.041, 2.39 + 1.25 * side, centre, 0.1, 0.087, bay + 0.16)
        box(wood, x - 0.05, 2.39, centre + (side * bay) / 2, 0.122, 2.67, 0.12)
        box(iron, x - 0.054, 2.39, centre + (side * bay) / 6, 0.072, 2.52, 0.069)
      }
      box(green, x - 0.048, 3.14, centre, 0.089, 0.065, bay)
      box(birch, x - 0.095, 1.115, centre, 0.228, 0.082, bay + 0.34, 0.016)
      box(wood, x - 0.115, 3.73, centre, 0.242, 0.177, bay + 0.37, 0.016)
      for (let k = 0; k < 6; k++)
        box(0xe0d8c9, x - 0.121, 3.62 - 0.056 * k, centre, 0.106, 0.04, bay - 0.16, 0, 0, 0, -0.48)
      plant(s, x - 0.113, 1.155, centre + bay * 0.38, 0.418, ivory)
      plant(s, x - 0.108, 1.155, centre + bay * 0.317, 0.37, 0x9e907e)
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
  // Embed all four edges in the sill, header and end posts. At grazing
  // angles even a small gap exposes the lake outside the cutaway wall.
  const rear = texture(backWall, lake, 0, 2.414, b - 0.097, 2 * x, 3.21)
  const updatePanorama = panorama(rear, east)
  // The panes use separate UV matrices and share one drawing and one GPU source.
  east.material.map!.source = rear.material.map!.source
  // The pendants and concealed wash share one circuit. Bake their falloff on
  // the two receiving surfaces to avoid adding fragment lights to every mesh.
  const pendants = shapes(
    backWall,
    ({ rod, box }) => {
      for (const side of [-1, 1]) {
        const px = side * (x - 0.62)
        rod(0xfff1d9, v(px, 2.22, b + 0.26), v(px, 2.28, b + 0.26), 0.157, 0.19, 28)
      }
      box(0xffedd6, 0, 0.73, b + 0.352, 2 * x, 0.016, 0.024)
    },
    false,
  )
  pendants.material.emissive.setHex(0xffbf7a)
  const sill = canvas(1024, 64, (g, w, h) => {
    const scale = w / (2 * x)
    for (const dx of [0.62, 2 * x - 0.62]) {
      const light = g.createRadialGradient(dx * scale, h / 2, 0, dx * scale, h / 2, scale * 1.16)
      light.addColorStop(0, '#ffcc8aba')
      light.addColorStop(1, '#ffa24400')
      g.fillStyle = light
      g.fillRect(0, 0, w, h)
    }
  })
  const wash = canvas(8, 128, (g, w, h) => {
    g.fillStyle = gradient(g, 0, h, '#ffce95c2', '#ffb06938', '#ff964a0f', '#ffa26100')
    g.fillRect(0, 0, w, h)
  })
  const pools = [
    texture(backWall, sill, 0, 0.83, b + 0.16, 2 * x, 0.563, 0, -Math.PI / 2),
    texture(backWall, wash, 0, 0.424, b + 0.327, 2 * x, 0.618),
  ]
  const lampX = x - 1.545
  const lampZ = f - 0.625
  let shade: T.MeshLambertMaterial | undefined
  if (columns > 1) {
    shade = shapes(
      room,
      ({ rod }) => {
        rod(0xeadbc2, v(lampX, 1.54, lampZ), v(lampX, 1.82, lampZ), 0.292, 0.281, 32)
        for (const y of [1.54, 1.82])
          rod(0xb9a380, v(lampX, y, lampZ), v(lampX, y + 0.016, lampZ), 0.298, 0.298, 32)
      },
      false,
    ).material
    shade.emissive.setHex(0xffca7d)
    // Crop at the room's front edge to keep the pool on the boards in cutaway views.
    const spill = canvas(256, 192, (g, w, h) => {
      const light = g.createRadialGradient(w / 2, h - 64, 0, w / 2, h - 64, 128)
      light.addColorStop(0, '#ffcf83ce')
      light.addColorStop(0.52, '#ffa65378')
      light.addColorStop(1, '#ffa65300')
      g.fillStyle = light
      g.fillRect(0, 0, w, h)
    })
    pools.push(texture(room, spill, lampX, 0.001, f - 0.9375, 2.5, 1.875, 0, -Math.PI / 2))
  }
  for (const panel of pools) {
    panel.material.transparent = true
    panel.material.depthWrite = false
    panel.material.blending = T.AdditiveBlending
  }
  let last: Daylight | undefined
  function updateSky(mix: Daylight) {
    if (
      last &&
      last.dawn === mix.dawn &&
      last.day === mix.day &&
      last.night === mix.night &&
      last.sunset === mix.sunset
    )
      return
    sky(context, shoreline, bleed, decor.weather, mix, cottages, generator(3729), decor.theme === 'city')
    ground.light(mix)
    const warmth = mix.night + 0.47 * (mix.dawn + mix.sunset)
    pendants.material.emissiveIntensity = warmth
    if (shade) shade.emissiveIntensity = 0.85 * warmth
    for (const panel of pools) {
      panel.visible = warmth > 0
      panel.material.opacity = 0.45 * warmth
    }
    last = mix
    rear.material.map!.needsUpdate = true
    east.material.map!.needsUpdate = true
  }
  yield
  updateSky(daylightMix(decor))
  shapes(backWall, (s) => {
    const { box, rod } = s
    box(wood, 0, 0.763, b + 0.16, 2 * x, 0.065, 0.56)
    box(birch, 0, 0.809, b + 0.16, 2 * x, 0.039, 0.57)
    if (decor.theme === 'study') {
      for (const side of [-1, 1]) {
        const panel = x * 0.486
        const z = b + 0.147
        box(0xf5eac7, side * (x - 0.5 * panel), 2.18, z - 0.033, panel, 2.73, 0.04)
        for (let j = 0; j <= 6; j++)
          box(
            0xba8053,
            side * (x - panel + (j * panel) / 6),
            2.18,
            z,
            j === 0 || j === 6 ? 0.063 : 0.021,
            2.73,
            0.058,
            0.004,
          )
        for (let j = 0; j <= 8; j++)
          box(0xbc835d, side * (x - 0.5 * panel), 0.85 + (2.66 * j) / 8, z, panel, 0.022, 0.051, 0.003)
        if (columns > 1) {
          for (let k = 0; k < 4; k++) {
            const y = 1.23 + k * 0.5
            const px = side * (x - panel * 0.64)
            box(0xd4af7f, px, y, b + 0.334, 1.26, 0.051, 0.452, 0.007)
            if (k === 3) plant(s, px + 0.21, y + 0.026, b + 0.327, 0.56, 0x765a47)
            if (k === 2) {
              for (let j = 0; j < 7; j++) {
                const h = 0.245 + 0.071 * ((j + 1) % 3)
                box(
                  bookColors[j % 5],
                  px + (j - 2) * 0.108,
                  y + 0.025 + h * 0.5,
                  b + 0.313,
                  0.095,
                  h,
                  0.254,
                  0.011,
                )
                box(0xf7e3bc, px + (j - 2) * 0.108, y + 0.09, b + 0.442, 0.078, 0.021, 0.004)
              }
            }
            if (k === 1)
              for (let j = 0; j < 3; j++)
                box(
                  bookColors[j],
                  px - 0.19,
                  y + 0.06 + 0.07 * j,
                  b + 0.327,
                  0.57,
                  0.07,
                  0.31,
                  0.011,
                  0,
                  j * 0.12,
                )
          }
        }
      }
      for (const side of [-1, 1]) {
        const px = side * x * 0.34
        const z = b + 0.33
        rod(0x76553a, v(px, 2.36, z), v(px, 3.68, z), 0.012)
        s.oval(0xffe7bd, px, 2.46, z, 0.212, 0.307, 0.212)
        for (let j = -4; j <= 4; j++) {
          const r = Math.sqrt(1 - (j * 0.201) ** 2) * 0.215
          rod(0xe5c098, v(px, 2.46 + j * 0.061 - 0.007, z), v(px, 2.46 + j * 0.061 + 0.007, z), r, r, 24)
        }
        for (const hi of [-1, 1])
          rod(
            0x745339,
            v(px, 2.46 + hi * 0.289 - 0.02, z),
            v(px, 2.46 + hi * 0.289 + 0.02, z),
            0.082,
            0.082,
            16,
          )
      }
    }
    if (decor.theme === 'pine') {
      for (const side of [-1, 1]) {
        for (let i = 0; i < (columns === 1 ? 1 : 3); i++) {
          plant(s, side * (x - 1.05 - i * 0.52), 0.835, b + 0.29, i === 1 ? 1.22 : 0.66, 0xcb9262)
        }
      }
    }
    const n = columns === 1 ? 2 : 4
    for (let k = 0; k <= n; k++) {
      const px = 2 * x * (k / n - 0.5)
      // Extend just the two jambs behind the glazing, keeping their inside
      // faces flush with the mullions and clear of the rain and snow layer.
      const depth = k === 0 || k === n ? 0.206 : 0.142
      box(frame, px, 2.45, b + 0.089 - depth / 2, 0.066, 3.33, depth, 0.008)
      box(0xeac596, px - 0.026, 2.45, b + 0.09, 0.007, 3.33, 0.009)
    }
    box(0x896346, 0, 3.64, b + 0.09, 2 * x, 0.182, 0.26, 0.012)
    for (let i = 0; i < 5; i++)
      box(0xbd9267, 0, 3.5 - i * 0.068, b + 0.125, 2 * x, 0.025, 0.095, 0.006, 0.33)
    for (let j = 0; j < (columns === 1 ? 2 : 5); j++)
      for (const side of [-1, 1])
        box(0x976d4b, side * (x - 0.038 - 0.118 * j), 2.048, b + 0.181, 0.051, 4.084, 0.277, 0.005)
    box(0xae8151, 0, 0.823, b + 0.445, 2 * x, 0.022, 0.021, 0.007)
    if (columns === 3) {
      for (const start of [-x * 0.5 - 0.09, x * 0.5 + 0.14]) {
        for (let j = 0; j < 4; j++) {
          const w = 0.088,
            h = 0.226 + 0.051 * ((j * 2 + 1) % 3)
          box(
            [0x7f473d, ivory, 0x405247, 0xa28865][j],
            start + j * w,
            0.83 + h / 2,
            b + 0.211,
            w - 0.004,
            h,
            0.197,
            0.004,
          )
          box(0xb48e59, start + j * w, 0.902, b + 0.315, w * 0.8, 0.02, 0.004)
        }
      }
    }
    box(wood, 0, (3.7845 + beamTop) / 2, b, 2 * x, beamTop - 3.7845, 0.26)
    // Slim brass suspension and a spun-metal diffuser at each end of the sill.
    for (const side of [-1, 1]) {
      const px = side * (x - 0.62)
      const z = b + 0.26
      rod(iron, v(px, 2.51, z), v(px, 3.87, z), 0.008)
      rod(0xbba17b, v(px, 2.34, z), v(px, 2.59, z), 0.035)
      rod(iron, v(px, 2.28, z), v(px, 2.38, z), 0.201, 0.066, 28)
    }
    // Leave the middle of the long window unobstructed.
    plant(s, -x + 1.45, 0.829, b + 0.199, 0.548, ivory)
    for (let j = 0; j < 3; j++) {
      box(
        bookColors[2 - j],
        x - 1.45,
        0.858 + j * 0.058,
        b + 0.212,
        0.465,
        0.058,
        0.282,
        0.004,
        0,
        j * 0.071,
      )
    }
  })
  contacts(backWall, (spot) => {
    spot(-x + 1.45, 0.831, b + 0.2, 0.49, 0.385, 0.45)
    spot(x - 1.45, 0.831, b + 0.221, 0.7, 0.42, 0.4)
  })
  yield
  if (studio) studioCabinets(leftWall, rightWall, plan)
  greenery(room, backWall, plan, decor)
  shapes(room, (s) => {
    for (const corner of ['rightWindow', 'leftWindow', 'leftSofa', 'rightSofa'] as const) {
      if ((corner === 'leftWindow' || corner === 'rightWindow') && decor.furniture[corner] === 'plant')
        continue
      const { x, z } = cornerPoint(plan, corner)
      furnish(s, decor.furniture[corner], x, z, 1.41, corner === 'leftSofa' ? 0x8d8983 : ivory)
    }
    for (const item of plan.furniture) furnish(s, item.kind, item.x, item.z)
    plant(s, x - 0.45, 0, 1.58, 1.52, 0xc2b5a1)
  })
  shapes(leftWall, (s) => {
    const { box } = s
    // Alder shelves along the side wall.
    for (let i = 0; i < 6; i++) {
      const y = 0.105 + i * 0.475
      box(0xbda88c, -x + 0.298, y, 0.48, 0.599, 0.053, 2.55)
      if (i === 5) break
      for (let j = 0; j < 22; j++) {
        if ((j > 7 && j < 12) || j < 2 || j > 19) continue
        if ((i === 2 || i === 4) && j < 8) continue
        const h = 0.25 + 0.148 * rand(),
          z = -0.715 + j * 0.11
        box(bookColors[Math.floor(rand() * 5)], -x + 0.346, y + 0.026 + h / 2, z, 0.378, h, 0.103)
        box(ivory, -x + 0.536, y + 0.089, z, 0.004, 0.028, 0.087)
      }
      if (i === 2 || i === 4) {
        for (let k = 0; k < 3; k++) {
          box(
            bookColors[i - k],
            -x + 0.306,
            y + 0.059 + 0.065 * k,
            0.125,
            0.335,
            0.065,
            0.493,
            0.005,
            0,
            k * 0.052,
          )
        }
        if (i === 2) plant(s, -x + 0.29, y + 0.027, -0.416, 0.343, ivory)
        continue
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
    box(0x807b70, 0, 0.276, f - 0.47, 3.52, 0.391, 0.88, 0.107)
    box(0xa6a498, 0, 0.704, f - 0.113, 3.54, 0.801, 0.235, 0.098)
    // Piped seams and a striped throw draped over the sofa.
    for (const side of [-1, 1]) box(0x878272, side * 0.548, 0.729, f + 0.005, 0.013, 0.603, 0.013)
    box(0x496864, -1.036, 1.107, f - 0.192, 0.606, 0.044, 0.393, 0.02)
    box(0x496864, -1.036, 0.875, f + 0.017, 0.606, 0.473, 0.038, 0.016)
    for (const y of [0.701, 0.748]) box(0xdedbd2, -1.036, y, f + 0.037, 0.606, 0.023, 0.005)
    for (let i = 0; i < 12; i++) box(ivory, -1.31 + i * 0.05, 0.62, f + 0.016, 0.023, 0.052, 0.017)
    for (let i = -1; i <= 1; i++) {
      box(0xc6c3b7, i * 1.046, 0.489, f - 0.559, 1.042, 0.213, 0.675, 0.085)
      box(0xb7b6ab, i * 1.048, 0.78, f - 0.321, 1.043, 0.573, 0.234, 0.082, -0.186)
    }
    for (const side of [-1, 1]) {
      box(0xb0ab9c, side * 1.654, 0.547, f - 0.451, 0.239, 0.628, 0.958, 0.085)
      box(
        side < 0 ? 0x43615c : 0xb68663,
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
    rod(iron, v(lampX, 0.045, lampZ), v(lampX, 1.78, lampZ), 0.023)
    rod(iron, v(lampX, 0, lampZ), v(lampX, 0.069, lampZ), 0.225)
  })
  contacts(
    room,
    (spot) => {
      for (const side of [-1, 1]) {
        if (decor.furniture[side < 0 ? 'leftWindow' : 'rightWindow'] !== 'empty')
          spot(side * (x - 0.55), 0.021, b + 0.68, 1.9, 1.26, 0.34)
        if (decor.furniture[side < 0 ? 'leftSofa' : 'rightSofa'] !== 'empty')
          spot(side * (x - 0.59), 0.021, f - 0.68, 1.83, 1.51, 0.34)
      }
      for (const item of plan.furniture)
        spot(item.x, 0.021, item.z, item.width * 1.64, item.depth * 1.58, 0.36)
      if (columns > 1) spot(lampX, 0.002, lampZ, 0.9, 0.74, 0.48)
      spot(0, 0.003, f - 0.379, 5, 2.45, 0.48)
      spot(0, 0.025, f - 1.68, 2.56, 1.38, 0.36)
      spot(-0.49, 0.457, f - 1.66, 0.8, 0.6, 0.37)
      spot(0.47, 0.457, f - 1.68, 0.528, 0.475, 0.42)
      spot(x - 0.45, 0.022, 1.58, 1.85, 1.75, 0.43)
    },
    plan,
  )
  contacts(backWall, (spot) => spot(0, 0.002, b, 2 * x * 2, 0.729, 0.36), plan)
  contacts(
    leftWall,
    (spot) => {
      spot(-x + 0.051, 0.002, centre, 0.712, (f - b) * 2, 0.31)
      spot(-x + 0.38, 0.022, 0.48, 1.9, 4.51, 0.46)
    },
    plan,
  )
  contacts(rightWall, (spot) => spot(x - 0.051, 0.002, centre, 0.712, (f - b) * 2, 0.31), plan)

  yield
  for (const wall of [nearWall, backWall, leftWall, rightWall]) bakeRoom(wall, x, b, f)
  function cutaway(camera: T.Camera, overview: boolean, overviewMix: number) {
    // A side wall stays in view until the eye actually passes it. During
    // the blend to parallel rays, the optical centre recedes along local Z.
    const basis = camera.matrixWorldInverse.elements
    const p = camera.projectionMatrix.elements
    const parallel = Math.abs(p[11]) < 1e-8
    const behind = parallel ? 0 : -p[15] / p[11]
    const eyeX = camera.position.x + behind * basis[2]
    const eyeZ = camera.position.z + behind * basis[10]
    const across = basis[0] * 2 * x
    const along = basis[8] * (f - b)
    const near = !overview || (parallel ? across < -trimWidth : eyeZ < f)
    const back = !overview || (parallel ? across > trimWidth : eyeZ > b)
    const left = !overview || (parallel ? along <= trimWidth : eyeX > -x)
    const right = !overview || (parallel ? along >= -trimWidth : eyeX < x)
    const changed =
      near !== nearWall.visible ||
      back !== backWall.visible ||
      left !== leftWall.visible ||
      right !== rightWall.visible
    // A level interior shot on a taller display sees the ceiling above
    // the windows. The hanging lights are directly in the lens here.
    roof.visible = !overview || (!parallel && camera.position.y + behind * basis[6] < 3.84)
    fixtures.visible = !overview
    ground.mesh.visible = overview
    nearWall.visible = near
    backWall.visible = back
    leftWall.visible = left
    rightWall.visible = right
    updatePanorama(camera, overview, overviewMix)
    return changed
  }
  return { cutaway, updateSky, backWall, walls: [room, nearWall, backWall, leftWall, rightWall] }
}
