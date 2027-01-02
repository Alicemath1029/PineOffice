import * as T from 'three'
import type { ScenePerson } from './types.js'
import type { Seat } from './layout.js'
import { casters, employee } from './people.js'
import { screen } from './screen.js'
import { props } from './props.js'
import { surfaces } from './surfaces.js'
import { plant } from './scenery.js'
import { canvas, contacts, groupAt, shapes, staticTexture, v, type Shapes } from './shapes.js'

const oak = 0xe1c8a5,
  porcelain = 0xe5e5df,
  graphite = 0x343c42,
  aluminum = 0xadb7bd,
  ink = 0x151b20

// Oak and the local lamp pool receive the room’s daylight and shadows.
function veneer(group: T.Group, index: number) {
  const surface = () =>
    canvas(512, 224, (g, width, height) => {
      g.fillStyle = ['#e1c8a5', '#d8b995', '#e4c9a7'][index % 3]
      g.fillRect(0, 0, width, height)
      for (let i = -4; i < height + 4; i++) {
        const y = i + 0.36 * Math.sin(i * 7.71)
        const bend = Math.sin(i / 24 + index) * 9
        g.strokeStyle = i % 5 === 0 ? '#fff9ec2a' : '#8e623315'
        g.lineWidth = 0.65 + 0.45 * Math.cos(3.3 * i)
        g.beginPath()
        g.moveTo(0, y)
        g.bezierCurveTo(112, y - bend, 316, y + bend, width, y)
        g.stroke()
      }
      // The two lamps throw different pools. The reading desk uses daylight.
      if (index % 3 === 2) return
      const y = index % 3 ? 60 : 92
      const light = g.createRadialGradient(443, y, 14, 443, y, 66)
      light.addColorStop(0, index % 3 ? '#ffdf9bd9' : '#fff3c7cf')
      light.addColorStop(1, '#ffdc9a00')
      g.fillStyle = light
      g.fillRect(377, y - 66, 132, 132)
    })
  const map = staticTexture('veneer:' + index, surface)
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 4
  const top = new T.Mesh(new T.PlaneGeometry(2.148, 0.916), new T.MeshLambertMaterial({ map }))
  top.position.set(0, 0.7604, -0.717)
  top.rotation.x = -Math.PI / 2
  top.receiveShadow = true
  group.add(top)
}

function computer({ box, oval, rod }: Shapes) {
  // Keep the front glass and casing inside the picking volume in controls.ts.
  box(aluminum, 0, 0.785, -0.862, 0.339, 0.021, 0.221, 0.009)
  box(aluminum, 0, 1.012, -0.901, 0.121, 0.456, 0.036, 0.009, -0.058)
  box(aluminum, 0, 1.206, -0.86, 1.15, 0.627, 0.056, 0.022)
  box(ink, 0, 1.206, -0.833, 1.142, 0.619, 0.012, 0.005)
  box(aluminum, 0, 1.206, -0.899, 0.69, 0.339, 0.042, 0.021)
  box(graphite, 0, 1.206, -0.922, 0.128, 0.058, 0.016, 0.007)
  for (const side of [-1, 1]) {
    for (let j = 0; j < 12; j++)
      box(graphite, side * (0.185 + j * 0.011), 1.336, -0.921, 0.005, 0.026, 0.004)
  }
  oval(0x596368, 0, 1.503, -0.826, 0.008, 0.008, 0.003)
  oval(0xccf5e2, 0.512, 0.907, -0.826, 0.005, 0.004, 0.003)

  box(aluminum, 0, 0.787, -0.43, 0.464, 0.023, 0.174, 0.01)
  for (let row = 0; row < 5; row++) {
    let left = -0.217
    const keys =
      row === 4
        ? [1, 1, 1, 1, 5, 1, 1, 1, 1, 1]
        : [1 + row * 0.25, ...Array<number>(11).fill(1), 2 - row * 0.25]
    for (const key of keys) {
      const width = key * 0.031
      box(porcelain, left + width / 2, 0.802, -0.494 + row * 0.032, width - 0.004, 0.009, 0.027)
      left += width
    }
  }
  oval(graphite, 0.371, 0.786, -0.46, 0.049, 0.011, 0.075)
  oval(porcelain, 0.371, 0.795, -0.46, 0.049, 0.024, 0.075)
  rod(aluminum, v(0.371, 0.818, -0.489), v(0.371, 0.82, -0.47), 0.004)
}

function deskLight({ box, rod, oval, ring }: Shapes, index: number) {
  if (index % 3 === 2) {
    // An upright row behind a small brass bookend, clear of the coffee mug.
    const z = -0.981
    const bindings = [0x456258, 0xbc7b53, 0xe5bf84, 0x435570]
    for (const [i, color] of bindings.entries()) {
      const x = 0.699 + 0.071 * i
      const h = [0.325, 0.267, 0.312, 0.371][i]
      box(color, x, 0.761 + h / 2, z, 0.068, h, 0.227, 0.008)
      box(0xf1dfba, x, 0.762 + h / 2, z - 0.006, 0.053, h, 0.212, 0.003)
      for (const y of [0.81, 0.723 + h]) box(0xe6cb8c, x, y, z + 0.114, 0.061, 0.008, 0.002)
    }
    box(0xc99c62, 0.954, 0.868, z, 0.012, 0.216, 0.15, 0.005)
    box(0xc99c62, 0.986, 0.766, z, 0.076, 0.012, 0.15, 0.005)
    return
  }
  if (index % 3 === 1) {
    // Warm enamel dome with a recessed diffuser and a short pull chain.
    const x = 0.842,
      z = -0.973
    rod(0x49635e, v(x, 0.761, z), v(x, 0.795, z), 0.126, 0.107, 24)
    rod(0xb88753, v(x, 0.795, z), v(x, 1.158, z), 0.021, 0.015)
    oval(0xffedb2, x, 1.097, z, 0.163, 0.048, 0.163)
    oval(0xd99b5a, x, 1.161, z, 0.165, 0.115, 0.165)
    rod(0xc88446, v(x, 1.098, z), v(x, 1.197, z), 0.195, 0.156, 32)
    ring(0xffdda0, x, 1.098, z, 0.19, 0.007, 1, 1, Math.PI / 2)
    rod(0xb37d3d, v(x + 0.1, 1.095, z), v(x + 0.1, 0.976, z), 0.003)
    oval(0xd4975e, x + 0.1, 0.97, z, 0.011, 0.016, 0.011)
    return
  }
  // Articulated lamp with a slim LED head and warm diffuser.
  const foot = v(0.899, 0.786, -1.028)
  const hinge = v(0.946, 1.121, -1.107)
  const pivot = v(0.866, 1.404, -0.881)
  rod(graphite, v(foot.x, 0.76, foot.z), foot, 0.118, 0.114, 20)
  rod(graphite, foot, hinge, 0.016)
  rod(graphite, hinge, pivot, 0.014)
  for (const joint of [hinge, pivot])
    rod(aluminum, v(joint.x - 0.018, joint.y, joint.z), v(joint.x + 0.018, joint.y, joint.z), 0.025)
  box(graphite, 0.8, 1.385, -0.797, 0.095, 0.042, 0.286, 0.019, 0.06, -0.663)
  box(0xfff0cc, 0.8, 1.362, -0.797, 0.08, 0.009, 0.267, 0.004, 0.06, -0.663)
}

function accessories(s: Shapes, index: number, felt: number) {
  const { box, rod, oval } = s
  deskLight(s, index)
  // Different personal stationery, independent of the assigned role.
  if (index % 3 === 1) {
    for (let i = 0; i < 3; i++) {
      box(
        [0xe3ba76, 0xf3dfa6, 0xffedcd][i],
        -0.867 + 0.011 * i,
        0.767 + i * 0.012,
        -0.51,
        0.202,
        0.011,
        0.202,
        0.004,
        0,
        0.09 * i,
      )
    }
    rod(0x865734, v(-0.682, 0.771, -0.609), v(-0.661, 0.771, -0.389), 0.008)
    rod(0xecc281, v(-0.661, 0.771, -0.389), v(-0.659, 0.771, -0.363), 0.008, 0.001)
  } else {
    if (index % 3 === 2) {
      box(0x9e6753, -0.82, 0.782, -0.52, 0.263, 0.043, 0.333, 0.01, 0, -0.1)
      box(0xfce7c2, -0.814, 0.781, -0.52, 0.259, 0.032, 0.32, 0.006, 0, -0.1)
      box(0x526977, -0.804, 0.829, -0.53, 0.258, 0.05, 0.332, 0.01, 0, 0.045)
      box(0xf5edce, -0.798, 0.828, -0.53, 0.252, 0.038, 0.321, 0.006, 0, 0.045)
      box(0xbf6443, -0.761, 0.83, -0.353, 0.026, 0.002, 0.072)
    } else {
      box(felt, -0.818, 0.78, -0.509, 0.242, 0.04, 0.317, 0.011)
      box(porcelain, -0.812, 0.78, -0.509, 0.233, 0.028, 0.305, 0.006)
      box(graphite, -0.74, 0.801, -0.509, 0.014, 0.004, 0.311)
      rod(aluminum, v(-0.895, 0.81, -0.616), v(-0.861, 0.81, -0.401), 0.009)
      rod(graphite, v(-0.861, 0.81, -0.401), v(-0.86, 0.81, -0.38), 0.009, 0.001)
    }
  }
  if (index % 3 === 1) {
    plant(s, -0.825, 0.76, -0.97, 0.421, 0x899b8f)
    return
  }
  if (index % 3 === 2) {
    // Low stoneware bowl and succulent rosette beside the stack of books.
    const p = v(-0.84, 0.761, -0.953)
    rod(0xb96f57, p, v(p.x, 0.896, p.z), 0.084, 0.134, 22)
    rod(0x553626, v(p.x, 0.891, p.z), v(p.x, 0.898, p.z), 0.124, 0.124, 22)
    for (let i = 0; i < 14; i++) {
      const a = i * 2.4,
        radius = 0.098 - i * 0.006
      oval(
        i < 8 ? 0x59846c : 0x98b77d,
        p.x + Math.sin(a) * radius,
        0.927 + i * 0.008,
        p.z + Math.cos(a) * radius,
        0.037,
        0.022,
        0.087 - i * 0.002,
        -0.24 - i * 0.07,
        a,
        0,
        true,
      )
    }
    return
  }
  // A ceramic vase with a few eucalyptus sprigs.
  oval(porcelain, -0.837, 0.86, -0.968, 0.094, 0.111, 0.094)
  rod(porcelain, v(-0.837, 0.914, -0.968), v(-0.837, 1, -0.968), 0.056, 0.039)
  for (const side of [-1, 1]) {
    const base = v(-0.837, 0.978, -0.968)
    const tip = v(-0.837 + side * 0.095, 1.244 - 0.049 * side, -0.944 - 0.041 * side)
    rod(0x4a6156, base, tip, 0.004)
    for (let i = 0; i < 6; i++) {
      const p = base.clone().lerp(tip, 0.26 + i * 0.144)
      const dir = i % 2 === 0 ? 1 : -1
      oval(
        i % 2 ? 0x638972 : 0x436154,
        p.x + 0.028 * dir,
        p.y,
        p.z,
        0.041,
        0.017,
        0.031,
        0.6,
        side * 0.26,
        0.58 * dir,
        true,
      )
    }
  }
}

export function station(
  scene: T.Scene,
  seat: Seat,
  index: number,
  invalidate: () => void,
  profile?: ScenePerson,
) {
  const group = groupAt(scene, seat.x, 0.025, seat.z)
  group.rotation.y = seat.yaw
  const person = employee((Number(profile?.seatKey) || index + 1) - 1, false, profile?.appearance)
  group.add(person.chair, person.group)
  const frame = shapes(group, (s) => {
    const { box } = s
    box(oak, 0, 0.733, -0.717, 2.176, 0.054, 0.944, 0.014)
    box(0xb39a7a, 0, 0.702, -0.717, 2.152, 0.01, 0.91, 0.004)
    box(graphite, 0, 0.665, -0.748, 1.946, 0.073, 0.192, 0.007)
    for (const side of [-1, 1]) {
      const x = side * 0.979
      box(graphite, x, 0.237, -0.73, 0.092, 0.411, 0.094, 0.009)
      box(0x5d6669, x, 0.567, -0.73, 0.077, 0.26, 0.077, 0.007)
      box(graphite, x, 0.035, -0.73, 0.099, 0.048, 0.776, 0.009)
      box(graphite, x, 0.678, -0.73, 0.102, 0.04, 0.659, 0.008)
    }
    box(0x686f6f, -0.683, 0.049, -0.712, 0.381, 0.089, 0.621, 0.008)
    box(0xb4b8b7, -0.683, 0.355, -0.727, 0.422, 0.562, 0.628, 0.014)
    for (const [y, h] of [
      [0.215, 0.275],
      [0.431, 0.136],
      [0.571, 0.12],
    ]) {
      box(porcelain, -0.683, y, -0.406, 0.418, h, 0.023, 0.006)
      box(0x6b7273, -0.683, y + h / 2 - 0.023, -0.394, 0.123, 0.011, 0.009, 0.003)
    }
    const felt = [0x655e58, 0x425b5a, 0x4e5968][index % 3]
    box(felt, 0, 0.768, -0.594, 1.143, 0.012, 0.614, 0.005)
    computer(s)
    accessories(s, index, felt)
  })
  veneer(group, index)
  contacts(group, (spot) => {
    spot(0, 0.003, -0.71, 2.77, 1.657, 0.43)
    spot(0, 0.003, 0, 1.09, 0.824, 0.55)
    for (const { x, z } of casters) spot(x, 0.003, z, 0.158, 0.132, 0.64)
    for (const x of [-0.979, 0.979]) spot(x, 0.003, -0.73, 0.235, 1.07, 0.52)
    spot(-0.694, 0.002, -0.651, 0.909, 1.249, 0.51)
    spot(0, 0.766, -0.862, 1.917, 0.704, 0.217)
    // The front of the display stand sits on top of the felt mat.
    spot(0, 0.7755, -0.841, 0.614, 0.373, 0.53)
    spot(0.748, 0.764, -0.472, 0.331, 0.233, 0.39)
    spot(0.739, 0.763, -0.48, 0.212, 0.208, 0.58)
    spot(-0.814, 0.765, -0.97, 0.474, 0.371, 0.4)
    spot(-0.818, 0.764, -0.5, 0.47, 0.49, 0.34)
    spot(0.899, 0.765, -1.028, 0.39, 0.37, 0.43)
    spot(0, 0.776, -0.452, 0.829, 0.242, 0.46)
    spot(0.372, 0.776, -0.46, 0.22, 0.247, 0.39)
  })
  const display = screen(group, invalidate)
  const objects = props(group)
  const finish = surfaces(group, person, frame, objects.cup, display.panel)
  return { group, person, frame, display, objects, seat, finish }
}

export type Station = ReturnType<typeof station>
