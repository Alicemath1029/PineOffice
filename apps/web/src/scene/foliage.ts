import * as T from 'three'
import { shapes, v } from './shapes.js'
import { cornerPoint, type Plan } from './layout.js'
import type { Room } from '../../../../packages/shared/room.js'

// Keep pots at the floor planner's anchors. Window vines belong to the wall
// so they are cut away with the sill, while the floor plants stay in place.
export function greenery(room: T.Group, backWall: T.Group, plan: Plan, decor: Room) {
  let seed = 71651
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const coords: number[] = [],
    hues: number[] = [],
    ids: number[] = []
  // Reuse one indexed mesh for every leaf in each cutaway layer.
  function finish(parent: T.Group) {
    if (!coords.length) return
    const geo = new T.BufferGeometry()
    geo.setAttribute('position', new T.Float32BufferAttribute(coords, 3))
    geo.setIndex(ids)
    geo.setAttribute('color', new T.Float32BufferAttribute(hues, 3))
    geo.computeVertexNormals()
    const canopy = new T.Mesh(
      geo,
      new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide, emissive: 0x010501 }),
    )
    canopy.castShadow = true
    canopy.receiveShadow = true
    parent.add(canopy)
    coords.length = hues.length = ids.length = 0
  }
  const up = v(0, 1, 0),
    white = new T.Color(0xfce899)
  // Leaf blades with two curved lobes meeting at a pale, raised rib.
  function leaf(base: T.Vector3, angle: number, length: number, bend: number, c: string, width = 0.24) {
    const axis = v(Math.cos(angle), 0, Math.sin(angle)),
      side = v(-axis.z, 0, axis.x)
    const start = coords.length / 3,
      tone = new T.Color(c).multiplyScalar(0.93 + rand() * 0.47)
    const tilt = 0.86 * (rand() - 0.5)
    for (let j = 0; j <= 4; j++) {
      const k = j / 4,
        span = length * width * (0.022 + Math.sin(Math.PI * k) ** 0.72)
      const p = base
        .clone()
        .addScaledVector(axis, k * length)
        .addScaledVector(up, length * k * (bend - k * 0.72))
      for (let i = -1; i <= 1; i++) {
        const tip = p
          .clone()
          .addScaledVector(side, span * i)
          .addScaledVector(up, span * (0.27 * Math.abs(i) + tilt * i))
        coords.push(...tip.toArray())
        const color = tone
          .clone()
          .lerp(white, (i === 0 ? 0.053 : 0) + k * 0.033)
          .multiplyScalar(i === 1 ? 1.13 : 1)
        hues.push(...color.toArray())
        if (j && i !== 1) {
          const a = start + j * 3 + i + 1
          ids.push(a - 3, a, a + 1, a - 3, a + 1, a - 2)
        }
      }
    }
  }
  const timber = [0x906448, 0x755337, 0x7f5535, 0x583725]
  function tree(x: number, z: number, size: number, pot: number, ang: number) {
    const pt = (dx: number, dy: number, dz: number) => v(x + dx * size, dy * size, z + dz * size)
    const inward = -Math.sign(x)
    const swatch = ['#316141', '#517939', '#3d6834', '#819342', '#355b36', '#729146', '#447542']
    shapes(room, ({ rod, oval }) => {
      const twig = (p: T.Vector3, q: T.Vector3, r: number, r2: number) =>
        rod(timber[Math.floor(rand() * 4)], p, q, size * r, size * r2, 8)
      rod(0x594335, pt(0, 0.015, 0), pt(0, 0.065, 0), size * 0.266, size * 0.266, 36)
      rod(pot, pt(0, 0.05, 0), pt(0, 0.521, 0), size * 0.262, size * 0.331, 46)
      rod(pot, pt(0, 0.51, 0), pt(0, 0.586, 0), size * 0.344, size * 0.344, 46)
      rod(0x533c29, pt(0, 0.584, 0), pt(0, 0.595, 0), size * 0.316, size * 0.316, 46)
      for (let k = 0; k < 21; k++) {
        const a = rand() * 6.283,
          rr = rand() * 0.26
        oval(
          timber[k % 4],
          x + size * Math.cos(a) * rr,
          size * 0.595,
          z + size * Math.sin(a) * rr,
          0.048 * size,
          0.018 * size,
          0.034 * size,
          0,
          a,
          0,
          true,
        )
      }
      const a = pt(0.09 * inward, 0.91, 0.045),
        b = pt(0.26 * inward, 1.56, 0.085),
        c = pt(0.48 * inward, 2.15, 0.073)
      twig(pt(0, 0.53, 0), a, 0.057, 0.042)
      twig(a, b, 0.042, 0.031)
      twig(b, c, 0.033, 0.018)
      for (let j = 0; j < 14; j++) {
        const rot = j * 2.4 + ang
        const reach = j === 13 ? 0.078 : 0.215 + 0.448 * rand() * (1 - j / 30)
        const root = j < 7 ? a.clone().lerp(b, (j + 0.5) / 7) : b.clone().lerp(c, (j - 7) / 6)
        const node = root
          .clone()
          .addScaledVector(
            v(reach * Math.cos(rot) * 0.51, 0.23 + rand() * 0.17, reach * Math.sin(rot) * 0.43),
            size,
          )
        twig(root, node, 0.023, 0.013)
        for (let k = 0; k < 3; k++) {
          const az = rot + (k - 1) * 1.03
          const tip = node
            .clone()
            .addScaledVector(
              v(0.253 * Math.cos(az), k === 1 ? 0.294 : 0.18 * rand(), 0.208 * Math.sin(az)),
              size,
            )
          twig(node, tip, 0.012, 0.005)
          for (let l = 0; l < 5; l++) {
            const base = node.clone().lerp(tip, 0.22 + 0.19 * l)
            const hue = swatch[Math.floor(rand() * swatch.length)]
            leaf(
              base,
              az + l * 2.4,
              size * (0.112 + 0.117 * rand()),
              0.25 + rand() * 0.99,
              hue,
              0.19 + 0.16 * rand(),
            )
          }
        }
      }
    })
  }
  for (const corner of ['leftWindow', 'rightWindow'] as const) {
    if (decor.furniture[corner] !== 'plant') continue
    const { x, z } = cornerPoint(plan, corner)
    const left = corner === 'leftWindow'
    // Independent seeds keep the opposite corner still while decorating.
    seed = left ? 71651 : 15191
    tree(x, z, left ? 1 : 0.855, left ? 0xbd845c : 0xe1d9c4, left ? 2.116 : 0.1)
  }
  finish(room)
  seed = 6219
  // Pothos in a glazed stoneware planter.
  function vine(x: number, y: number, z: number, s: number) {
    shapes(backWall, ({ rod }) => {
      rod(0x89563e, v(x, y, z), v(x, y + 0.206 * s, z), s * 0.117, s * 0.164, 30)
      rod(0x504333, v(x, y + 0.202 * s, z), v(x, y + 0.216 * s, z), s * 0.15, s * 0.15, 24)
      for (let i = 0; i < 7; i++) {
        const a = i * 2.4
        let p = v(x, y + 0.213 * s, z)
        const length = 0.32 + rand() * 0.57
        for (let j = 0; j < 10; j++) {
          const k = (j + 1) / 10
          const distance = Math.sin(2.24 * k) * (0.22 + 0.089 * Math.cos(i))
          const q = v(
            x + s * Math.sin(a) * distance,
            y + s * (0.212 + Math.sin(4 * k) * 0.14 - k * k * length * 0.66),
            z + s * (Math.cos(a) * distance * 0.67 + k * 0.27),
          )
          rod(0x4d753c, p, q, s * 0.0045)
          leaf(
            q,
            a + j * 2.44,
            s * (0.085 + rand() * 0.059),
            1.3 - k * 1.52,
            j % 2 ? '#689342' : '#2b6544',
            0.384,
          )
          p = q
        }
      }
    })
  }
  if (plan.columns > 1) {
    vine(-0.262 * plan.halfWidth, 0.829, plan.back + 0.276, 0.95)
    vine(plan.columns === 2 ? 0.99 : plan.halfWidth - 2.1, 0.829, plan.back + 0.24, 0.81)
    finish(backWall)
  }
}
