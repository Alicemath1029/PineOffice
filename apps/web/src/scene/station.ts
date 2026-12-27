import * as T from 'three'
import type { ScenePerson } from './types.js'
import type { Seat } from './layout.js'
import { employee } from './people.js'
import { screen } from './screen.js'
import { props } from './props.js'
import { bookColors, plant } from './scenery.js'
import { canvas, contacts, groupAt, shapes, texture, v } from './shapes.js'

const birch = 0xf0c18c,
  pine = 0x305d50,
  walnut = 0x986141,
  cream = 0xffefd2,
  graphite = 0x27373b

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
    const { box, rod, oval } = s
    box(birch, 0, 0.718, -0.717, 2.176, 0.084, 0.944, 0.032)
    box(walnut, 0, 0.647, -0.71, 2.074, 0.064, 0.762, 0.007)
    for (const side of [-1, 1]) {
      for (const z of [-0.39, -1.07]) box(pine, side * 0.961, 0.34, z, 0.064, 0.655, 0.064)
      box(pine, side * 0.961, 0.061, -0.73, 0.074, 0.074, 0.78)
    }
    box(0xc99868, -0.696, 0.35, -0.71, 0.438, 0.61, 0.68)
    for (let j = 0; j < 3; j++) {
      box(cream, -0.696, 0.158 + j * 0.196, -0.357, 0.437, 0.184, 0.031, 0.014)
      box(pine, -0.696, 0.188 + j * 0.196, -0.338, 0.12, 0.019, 0.024, 0.009)
    }
    // Work mats, keycaps, a pencil cup, task lamp and journal.
    box([0xa86244, 0x2b6859, 0x5b7383][index % 3], 0, 0.767, -0.593, 1.187, 0.014, 0.618, 0.006)
    box(graphite, 0, 0.789, -0.43, 0.469, 0.03, 0.16, 0.011)
    for (let row = 0; row < 4; row++)
      for (let col = 0; col < 13; col++)
        box(
          col === 12 || (col === 0 && row === 0) ? 0xec8849 : cream,
          (col - 6) * 0.034,
          0.808,
          -0.486 + row * 0.036,
          0.03,
          0.014,
          0.03,
        )
    oval(cream, 0.408, 0.794, -0.46, 0.047, 0.028, 0.071)
    box(graphite, 0, 0.79, -0.857, 0.36, 0.025, 0.248, 0.01)
    box(graphite, 0, 1, -0.89, 0.066, 0.45, 0.065, 0.009)
    box(graphite, 0, 1.206, -0.87, 1.157, 0.635, 0.08, 0.026)
    box(0x495354, 0, 1.196, -0.919, 0.442, 0.274, 0.037, 0.018)
    box(0x9fc0b1, 0, 1.206, -0.94, 0.124, 0.028, 0.008)
    oval(0xd1fabc, 0.501, 0.907, -0.828, 0.009, 0.005, 0.006)
    if (index % 3 === 0) {
      // Desert cactus with a coral flower.
      rod(cream, v(-0.812, 0.76, -0.96), v(-0.812, 0.948, -0.96), 0.083, 0.115)
      rod(0x965832, v(-0.812, 0.943, -0.96), v(-0.812, 0.956, -0.96), 0.101)
      oval(0x549567, -0.812, 1.05, -0.96, 0.079, 0.17, 0.075)
      for (const side of [-1, 1]) {
        rod(
          0x66a572,
          v(-0.812, 1 - 0.024 * side, -0.96),
          v(-0.812 + side * 0.106, 1.035 - 0.024 * side, -0.96),
          0.041,
        )
        oval(0x6eab6c, -0.812 + side * 0.113, 1.097 - 0.024 * side, -0.96, 0.05, 0.087, 0.047)
      }
      for (let i = 0; i < 5; i++)
        oval(
          0xfa7557,
          -0.81 + 0.031 * Math.cos(i * 1.26),
          1.21,
          -0.96 + 0.031 * Math.sin(i * 1.26),
          0.023,
          0.027,
          0.02,
        )
      oval(0xffc93e, -0.81, 1.228, -0.96, 0.018, 0.024, 0.018)
    } else if (index % 3 === 1) {
      plant(s, -0.825, 0.76, -0.97, 0.462, 0xd08054)
    } else {
      // Ceramic bud vase with a small bouquet of golden daisies.
      oval(0x77bdad, -0.823, 0.872, -0.948, 0.111, 0.126, 0.111)
      rod(0x77bdad, v(-0.823, 0.911, -0.948), v(-0.823, 1.028, -0.948), 0.069, 0.057)
      for (const j of [-1, 0, 1]) {
        const x = -0.823 + j * 0.111,
          y = 1.298 - 0.083 * Math.abs(j),
          z = -0.91 + 0.041 * j
        rod(pine, v(-0.823, 0.967, -0.948), v(x, y, z), 0.006)
        oval(0x528650, x - 0.026, y - 0.102, z, 0.034, 0.067, 0.018, 0, 0, 0.63)
        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4
          oval(
            j === 0 ? cream : 0xffb12b,
            x + 0.043 * Math.sin(a),
            y + 0.043 * Math.cos(a),
            z,
            0.017,
            0.034,
            0.021,
            0,
            0,
            -a,
          )
        }
        oval(j === 0 ? 0xf69b32 : 0x8e552d, x, y, z + 0.011, 0.032, 0.032, 0.019)
      }
    }
    const px = 0.855,
      pz = -1.04
    const lamp = [0xa15d3c, pine, 0x526b83][index % 3]
    const brass = 0xf2b543
    rod(lamp, v(px, 0.76, pz), v(px, 0.781, pz), 0.137, 0.132, 18)
    rod(brass, v(px, 0.781, pz), v(px, 1.37, pz), 0.015)
    rod(brass, v(px, 1.37, pz), v(px - 0.055, 1.37, pz + 0.213), 0.018)
    oval(brass, px, 1.37, pz, 0.03, 0.03, 0.03)
    rod(lamp, v(px - 0.055, 1.198, pz + 0.213), v(px - 0.055, 1.381, pz + 0.213), 0.142, 0.044, 19)
    oval(0xffe6a4, px - 0.055, 1.194, pz + 0.213, 0.129, 0.037, 0.129)
    for (let j = 0; j < 3; j++)
      box(
        bookColors[(index + j + 3) % 5],
        -0.81,
        0.781 + j * 0.046,
        -0.509,
        0.317,
        0.045,
        0.291,
        0.009,
        0,
        0.121 * j,
      )
    rod(brass, v(-0.94, 0.931, -0.632), v(-0.72, 0.931, -0.61), 0.013)
    rod(cream, v(0.936, 0.76, -0.6), v(0.936, 0.938, -0.6), 0.059, 0.061)
    for (let i = -1; i <= 1; i++)
      rod(
        bookColors[(i + index + 2) % 5],
        v(0.936, 0.795, -0.6),
        v(0.936 + i * 0.063, 1.048 + i * 0.023, -0.6 + i * 0.012),
        0.011,
      )
  })
  const sticky = canvas(176, 123, (g) => {
    g.fillStyle = index % 2 ? '#f4b9a1' : '#f7d66b'
    g.fillRect(0, 0, 176, 123)
    g.strokeStyle = '#77532c'
    g.lineWidth = 6
    g.beginPath()
    for (let j = 0; j < 3; j++) {
      g.moveTo(22, 26 + j * 34)
      g.lineTo(31, 38 + j * 34)
      g.lineTo(54, 17 + j * 34)
      g.moveTo(62, 31 + j * 34)
      g.lineTo(141 - j * 13, 31 + j * 34)
    }
    g.stroke()
  })
  const note = texture(group, sticky, -0.768, 0.916, -0.51, 0.194, 0.145, 0, -Math.PI * 0.5)
  note.rotation.y = 0.167
  contacts(group, (spot) => {
    spot(0, 0.003, -0.71, 2.77, 1.657, 0.43)
    spot(0, 0.003, 0, 1.09, 0.824, 0.55)
    spot(-0.694, 0.002, -0.651, 0.909, 1.249, 0.51)
    spot(0, 0.766, -0.862, 1.917, 0.704, 0.217)
    spot(0.748, 0.764, -0.472, 0.331, 0.233, 0.39)
    spot(-0.814, 0.765, -0.97, 0.474, 0.371, 0.4)
    spot(0.823, 0.765, -1.023, 0.42, 0.411, 0.43)
    spot(0, 0.776, -0.452, 0.829, 0.242, 0.46)
  })
  const display = screen(group, invalidate)
  const objects = props(group)
  return { group, person, frame, display, objects, seat }
}

export type Station = ReturnType<typeof station>
