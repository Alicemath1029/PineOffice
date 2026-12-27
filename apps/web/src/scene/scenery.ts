import * as T from 'three'
import { canvas, contacts, groupAt, shapes, texture, v, type Shapes, type Paint } from './shapes.js'
import type { Plan } from './layout.js'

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

function landscape() {
  return canvas(1920, 560, (g, w, h) => {
    const rand = generator(619)
    const grad = g.createLinearGradient(0, 0, 0, h)
    grad.addColorStop(0, '#69adc7')
    grad.addColorStop(0.48, '#c6e5df')
    grad.addColorStop(0.75, '#fff0bd')
    g.fillStyle = grad
    g.fillRect(0, 0, w, h)
    const x0 = w * 0.354,
      y0 = h * 0.468
    const halo = g.createRadialGradient(x0, y0, 10, x0, y0, 390)
    halo.addColorStop(0, '#fff9d9ed')
    halo.addColorStop(1, '#fff7b000')
    g.fillStyle = halo
    g.fillRect(0, 0, w, h)
    g.fillStyle = '#fffdd7'
    g.beginPath()
    g.arc(x0, y0, 49, 0, 7)
    g.fill()
    for (let i = 0; i < 18; i++) {
      const x = rand() * w,
        y = 26 + rand() * 262
      g.fillStyle = '#ffffff44'
      g.beginPath()
      g.ellipse(x, y, rand() * 150 + 35, rand() * 8 + 3, -0.025, 0, 7)
      g.fill()
      g.fillRect(x - 95, y + 7, 227, 1.3)
    }
    // Layered hills, the lake and bands of firs are all procedural, with no requests to a remote origin.
    for (let i = 0; i < 3; i++) {
      g.fillStyle = ['#9dcbd2', '#83b9ba', '#649f9b'][i]
      g.beginPath()
      g.moveTo(0, h)
      for (let x = 0; x <= w; x += 8) {
        const y =
          294 +
          i * 52 +
          Math.sin(x / 146 + 1.95 * i) * 34 +
          Math.sin(x / 80 + i * 2) * 26 +
          Math.cos(x / 38 + i) * 6 +
          rand() * 5 +
          Math.exp(-(((x - x0) / 136) ** 2)) * 53
        g.lineTo(x, y)
      }
      g.lineTo(w, h)
      g.fill()
    }
    for (let i = 0; i < 7; i++) {
      const x = 846 + rand() * 632,
        y = 176 + rand() * 69,
        s = rand() * 7 + 5
      g.strokeStyle = '#2d615bab'
      g.lineWidth = 2.3
      g.beginPath()
      g.moveTo(x - 1.32 * s, y - 0.75 * s)
      g.quadraticCurveTo(x - 0.5 * s, y - s, x, y)
      g.quadraticCurveTo(x + 0.5 * s, y - s, x + 1.21 * s, y - 0.75 * s)
      g.stroke()
    }
    for (let i = 0; i < 9; i++) {
      const x = 1174 + rand() * 320,
        y = 379 + rand() * 23
      g.fillStyle = '#d6e6bd'
      g.fillRect(x, y, 30, 23)
      g.fillStyle = '#af7761'
      g.beginPath()
      g.moveTo(x - 6, y)
      g.lineTo(x + 15, y - 13)
      g.lineTo(x + 36, y)
      g.fill()
      g.fillStyle = '#67827e'
      g.fillRect(x + 4, y + 5, 6, 8)
      g.fillRect(x + 16, y + 5, 7, 8)
    }
    g.fillStyle = '#96d3c6'
    g.fillRect(0, 406, w, h)
    for (let i = 0; i < 28; i++) {
      const dx = rand() * 87 - 43
      g.fillStyle = '#ffe5a99f'
      g.fillRect(x0 + dx, 408 + rand() * 61, 46 + rand() * 33, 3)
    }
    for (let i = 0; i < 180; i++) {
      g.fillStyle = '#ffffd965'
      g.fillRect(rand() * w, 406 + rand() * 90, rand() * 67, 1 + rand() * 2)
    }
    for (let i = 0; i < 3; i++) {
      for (let n = 0; n < 145; n++) {
        const x = rand() * w
        const y = 510 + i * 54 + 32 * Math.sin(x / 190 + i) + rand() * 28
        const s = rand() * 95 + 74
        g.fillStyle = ['#619988', '#3c806c', '#2a6659'][i]
        for (let j = 0; j < 4; j++) {
          const t = s * (0.087 + j * 0.038),
            b = y + j * s * 0.14
          g.beginPath()
          g.moveTo(x - t, b)
          g.lineTo(x, b - s * (0.242 + 0.018 * j))
          g.lineTo(x + t, b)
          g.fill()
        }
      }
    }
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

function rug(parent: T.Object3D, w: number, d: number, z: number) {
  const carpet = canvas(1488, Math.round((1488 * d) / w), (g, width, height) => {
    g.fillStyle = '#6c9c8b'
    g.fillRect(0, 0, width, height)
    const rand = generator(643)
    for (let i = 0; i < 3e4; i++) {
      g.fillStyle = i % 2 ? '#17362913' : '#fff2b210'
      g.fillRect(rand() * width, rand() * height, 2 + rand() * 2, 1 + rand() * 2)
    }
    g.strokeStyle = '#376f61'
    g.lineWidth = 11
    g.strokeRect(8, 8, width - 16, height - 16)
    g.strokeStyle = '#d8c69c'
    g.lineWidth = 3
    for (const offset of [19, 48, 53]) g.strokeRect(offset, offset, width - 2 * offset, height - 2 * offset)
    g.save()
    g.translate(width / 2, height / 2)
    for (let j = 0; j < 4; j++) {
      const a = j % 2 ? height : width,
        b = j % 2 ? width : height
      const n = Math.floor((a - 68) / 32)
      for (let i = 0; i < n; i++) {
        const x = 34 + (i * (a - 68)) / n,
          y = 34 - b / 2
        g.save()
        g.translate(x - a / 2, y)
        g.rotate(Math.PI * 0.25)
        g.fillStyle = i % 2 ? '#ece3bb' : '#42715d'
        g.fillRect(-5, -5, 10, 10)
        g.restore()
      }
      g.rotate(Math.PI * 0.5)
    }
    g.restore()
  })
  const carpetMap = new T.CanvasTexture(carpet)
  carpetMap.colorSpace = T.SRGBColorSpace
  carpetMap.anisotropy = 4
  const lit = new T.Mesh(new T.PlaneGeometry(w, d), new T.MeshLambertMaterial({ map: carpetMap }))
  lit.receiveShadow = true
  lit.position.set(0, 0.019, z)
  lit.rotation.x = -Math.PI * 0.5
  parent.add(lit)
}

export function scenery(scene: T.Scene, plan: Plan) {
  const { halfWidth: x, back: b, front: f, rows, columns } = plan
  const centre = (f + b) / 2
  const rand = generator(704)
  const room = groupAt(scene)
  const roof = groupAt(scene)
  const nearWall = groupAt(scene)
  const carpetWidth = columns === 3 ? 8.11 : columns === 1 ? 4.196 : 6.27
  const carpetDepth = 3.35 * (rows - 1) + (rows === 1 ? 4.55 : 3.74)
  const carpetZ = 1.675 * (rows - 1)
  rug(room, carpetWidth, carpetDepth, carpetZ)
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
      box(wood, 0, 2.14, f - 0.05, 4.63, 1.59, 0.1, 0.024)
    },
    false,
  )
  texture(nearWall, print(), 0, 2.14, f - 0.106, 4.48, 1.48, Math.PI)
  // Floor planks, wall skirting and inset panelling.
  shapes(
    room,
    ({ box }) => {
      const count = Math.round((2 * x) / 0.249)
      const w = (2 * x) / count
      box(0xb88056, 0, -0.13, centre, x * 2 + 0.26, 0.24, f - b + 0.22)
      for (let i = 0; i < count; i++) {
        const px = -x + (i + 0.5) * w
        let start = b
        for (let j = 0; start < f; j++) {
          const length = Math.min(f - start, (j ? 3 : 1) + rand() * 2.6)
          box(
            [0xdfb284, 0xd8aa7a, 0xeabf95, 0xe4b287][i % 4],
            px,
            -0.007,
            start + length / 2,
            w - 0.004,
            0.014,
            length - 0.004,
          )
          for (let k = 0; k < 4; k++) {
            const dz = length * 0.09 * rand()
            box(
              k % 2 ? 0xd6a16f : 0xefc094,
              px + w * (rand() - 0.5) * 0.92,
              0.0008,
              start + dz + (length - 2 * dz) * rand(),
              0.003,
              0.0009,
              dz,
            )
          }
          start += length
        }
      }
      for (const side of [-1, 1]) {
        box(0xfff1da, side * (x + 0.06), 2.055, centre, 0.12, 4.11, f - b)
        box(0x467766, side * (x - 0.012), 0.47, centre, 0.028, 0.94, f - b)
        for (let z = b; z < f; z += 0.34) box(0x386457, side * (x - 0.038), 0.48, z, 0.033, 0.87, 0.027)
        box(wood, side * (x - 0.045), 0.943, centre, 0.095, 0.066, f - b)
        box(green, side * (x - 0.071), 0.068, centre, 0.092, 0.123, f - b)
      }
      box(green, 0, 0.39, b + 0.01, 2 * x, 0.78, 0.12)
      for (let i = -7; i <= 7; i++) box(0x397260, i * 0.56, 0.41, b + 0.084, 0.522, 0.688, 0.054)
    },
    false,
  )
  texture(room, landscape(), 0, 2.414, b - 0.117, 2 * x, 3.445)
  shapes(room, (s) => {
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
    plant(s, x - 0.68, 0, b + 0.67, 1.68, 0xd5a065)
    plant(s, -x + 0.45, 0, b + 0.67, 1.8, ivory)
    plant(s, x - 0.45, 0, 1.58, 1.52, 0xe58d5a)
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
      plant(s, side * (x - 0.59), 0, f - 0.676, 1.41, side < 0 ? 0xdb9668 : ivory)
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
  contacts(room, (spot) => {
    for (const side of [-1, 1]) {
      spot(side * (x - 0.55), 0.021, b + 0.68, 1.9, 1.26, 0.34)
      spot(side * (x - 0.59), 0.021, f - 0.68, 1.83, 1.51, 0.34)
      spot(side * (x - 0.051), 0.002, centre, 0.712, (f - b) * 2, 0.31)
    }
    spot(0, 0.002, b, 2 * x * 2, 0.729, 0.36)
    spot(0, 0.003, f - 0.379, 5, 2.45, 0.48)
    spot(0, 0.025, f - 1.68, 2.56, 1.38, 0.36)
    spot(0.47, 0.457, f - 1.68, 0.528, 0.475, 0.42)
    spot(-x + 0.38, 0.022, 0.48, 1.9, 4.51, 0.46)
    spot(x - 0.45, 0.022, 1.58, 1.85, 1.75, 0.43)
  })
  return { roof, nearWall, room }
}
