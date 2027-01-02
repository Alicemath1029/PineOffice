import * as T from 'three'
import { contacts, groupAt, shapes, v } from './shapes.js'
import type { ScenePerson } from './types.js'
import type { Posture } from './motion.js'
import { boneAt, limb, stepFoot } from './skeleton.js'
import { gestures, type GestureCue } from './gestures.js'

export const casters = Array.from({ length: 5 }, (_, j) => {
  const a = (j * 2 * Math.PI) / 5
  return { x: 0.277 * Math.sin(a), z: 0.277 * Math.cos(a) }
})

export function employee(slot: number, portrait = false, appearance?: ScenePerson['appearance']) {
  const i = slot % 3
  const group = new T.Group()
  const style = appearance?.hair ?? (['bun', 'curl', 'bob'] as const)[i]
  const outfit = appearance?.outfit ?? (['jacket', 'hoodie', 'shirt'] as const)[i]
  const hair =
    appearance?.hairColor ?? ['#59302c', '#292438', '#b45a32', '#423843', '#6a342b', '#bf7b48'][slot % 6]
  const tint = appearance
    ? new T.Color(hair).lerp(new T.Color(0xffebd7), 0.13)
    : ['#82483d', '#453651', '#db7841', '#675463', '#874737', '#d98e55'][slot % 6]
  const skin = ['#f9be91', '#bd774f', '#ffd1a9'][i]
  // Keep portrait swatches unchanged and tone down default clothes in the room.
  const jacket =
    appearance?.clothesColor ??
    (portrait
      ? ['#ee6344', '#377bc6', '#f4ab25', '#248974', '#8368be', '#d05973']
      : ['#bb6956', '#486790', '#ba9058', '#36786c', '#756c8c', '#a6637a'])[slot % 6]
  const shade =
    appearance || !portrait
      ? new T.Color(jacket).multiplyScalar(0.63)
      : ['#bf4028', '#235697', '#d57b1a', '#12645f', '#644c97', '#ac3458'][slot % 6]
  const ink = '#282333',
    bone = portrait ? '#fff3d5' : '#e9e7df',
    graphite = '#33424b',
    sides = [-1, 1]

  const chair = new T.Group()
  group.name = 'Employee'
  chair.name = 'Chair'
  const swivel = boneAt(chair, 'Swivel')
  if (!portrait) {
    shapes(chair, ({ oval, rod }) => {
      rod(graphite, v(0, 0.075, 0), v(0, 0.21, 0), 0.043)
      rod('#95a8ac', v(0, 0.21, 0), v(0, 0.407, 0), 0.031)
      for (const { x, z } of casters) {
        rod(graphite, v(0, 0.14, 0), v(x, 0.078, z), 0.03, 0.022)
        oval(ink, x, 0.042, z, 0.041, 0.042, 0.041)
      }
    })
    shapes(swivel, ({ box, rod }) => {
      box(graphite, 0, 0.398, 0, 0.501, 0.07, 0.442, 0.035)
      box('#49535b', 0, 0.445, -0.012, 0.5, 0.075, 0.46, 0.037)
      // A shallow woven back and an exposed aluminium lumbar support.
      box('#293038', 0, 0.698, 0.23, 0.493, 0.292, 0.066, 0.032, 0.122)
      for (let j = 0; j < 12; j++)
        box('#44515b', 0, 0.577 + j * 0.022, 0.25 + j * 0.0027, 0.444, 0.015, 0.007, 0, 0.122)
      for (const s of sides) {
        rod('#92a0a7', v(0, 0.407, 0.185), v(s * 0.177, 0.656, 0.284), 0.018)
        rod(graphite, v(s * 0.257, 0.409, 0.07), v(s * 0.257, 0.562, 0.032), 0.015)
        box('#293038', s * 0.257, 0.561, -0.018, 0.044, 0.028, 0.255, 0.012)
      }
      box(graphite, 0, 0.662, 0.29, 0.424, 0.052, 0.022, 0.011)
    })
  }

  const hips = boneAt(group, 'Hips')
  const torso = boneAt(group, 'Spine', 0, 0.556)
  const coat = shapes(torso, ({ box, oval, rod, ring }) => {
    // The waistband covers the tops of the independently posed thighs
    // when standing and remains under the jacket while seated.
    if (!portrait) {
      oval('#34415a', 0, -0.034, 0, 0.189, 0.087, 0.132)
      oval(jacket, 0, 0.053, 0, 0.19, 0.099, 0.142)
    }
    oval(jacket, 0, 0.214, 0, 0.211, 0.254, 0.161)
    box(jacket, 0, 0.178, 0, 0.391, 0.322, 0.284, 0.118)
    rod(skin, v(0, 0.366, 0), v(0, 0.518, 0), 0.084)
    ring(
      outfit === 'hoodie' ? bone : shade,
      0,
      0.409,
      0,
      0.103,
      portrait ? 0.031 : 0.019,
      1.25,
      0.95,
      Math.PI / 2,
    )
    if (outfit === 'hoodie') {
      oval(bone, 0, 0.336, 0.116, 0.179, 0.096, 0.093)
      oval('#e8d9b3', 0, 0.372, 0.135, 0.149, 0.056, 0.076)
      if (!portrait) {
        for (const s of sides) {
          const eyelet = v(0.065 * s, 0.397, -0.087)
          const bend = v(0.059 * s, 0.316, -0.148)
          rod(bone, eyelet, bend, 0.006)
          rod(bone, bend, v(0.052 * s, 0.239, -0.16), 0.006)
        }
      }
    } else if ((appearance || !portrait) && outfit === 'shirt') {
      for (const s of sides)
        box(bone, 0.073 * s, 0.365, -0.113, 0.119, 0.085, 0.042, 0.012, 0, 0.17 * s, 0.43 * s)
      for (let j = 0; j < 3; j++) oval(bone, 0, 0.29 - 0.071 * j, -0.157, 0.011, 0.011, 0.009)
      box(shade, 0, 0.313, 0.133, 0.35, 0.029, 0.038, 0.012)
    } else if (!portrait) {
      box(shade, 0, 0.202, -0.158, 0.014, 0.265, 0.012, 0.003)
      box('#9aa4a9', 0, 0.302, -0.166, 0.018, 0.034, 0.008, 0.003)
    } else {
      // Contrast-striped yoke and a tiny woven tab.
      box(bone, 0, 0.292, 0.124, 0.295, 0.024, 0.048, 0.012)
      box(shade, 0, 0.251, 0.141, 0.259, 0.01, 0.033, 0.005)
      box(bone, 0.118, 0.227, 0.133, 0.041, 0.048, 0.019, 0.007)
      box(shade, 0.118, 0.233, 0.145, 0.021, 0.012, 0.007, 0.003)
    }
  })

  // Lengthen the coat alone. Non-uniform parent scaling would shear the
  // head when it turns and move the eye target off the visitor.
  if (!portrait) coat.scale.y = 1.22
  const head = boneAt(torso, 'Head', 0, portrait ? 0.634 : 0.721, -0.012)
  if (!portrait) head.scale.set(0.738, 0.78, 0.75)
  shapes(head, ({ box, oval, rod, ring }) => {
    oval(skin, 0, -0.021, -0.012, 0.207, 0.216, 0.207)
    oval(skin, 0, -0.043, -0.218, 0.02, 0.016, 0.013)
    if (portrait) {
      const smile = new T.QuadraticBezierCurve3(
        v(-0.041, -0.087, -0.208),
        v(0, -0.11, -0.214),
        v(0.041, -0.087, -0.208),
      )
      const pts = smile.getPoints(8)
      for (let k = 0; k < 8; k++) rod(ink, pts[k], pts[k + 1], 0.004)
    }
    for (const s of sides) {
      oval(skin, s * 0.203, -0.038, -0.009, 0.042, 0.05, 0.038)
      oval(i === 1 ? '#ad563a' : '#f19478', s * 0.121, -0.064, -0.177, 0.03, 0.015, 0.008, 0, -s * 0.6)
      if (portrait) oval(hair, s * 0.081, 0.03, -0.203, 0.032, 0.007, 0.006, 0, -s * 0.39, s * 0.12)
      if (i === 2) {
        ring(ink, s * 0.086, -0.017, -0.219, 0.063, 0.007, 1.06, 1, 0, -s * 0.26)
        rod(ink, v(s * 0.15, 0, -0.201), v(s * 0.206, 0, -0.012), 0.006)
      }
    }
    if (i === 2) rod(ink, v(-0.019, -0.015, -0.237), v(0.019, -0.015, -0.237), 0.005)
    oval(hair, 0, 0.103, 0.038, 0.233, 0.16, 0.224)
    oval(hair, 0, 0.043, 0.101, 0.226, 0.206, 0.157)
    for (const s of sides) oval(hair, s * 0.188, 0.061, -0.026, 0.047, 0.1, 0.125)
    if (style === 'bun') {
      oval(hair, 0.072, 0.134, -0.12, 0.149, 0.075, 0.102, 0, 0.15, -0.35)
      oval(hair, -0.124, 0.103, -0.122, 0.102, 0.065, 0.084, 0, -0.2, 0.6)
      oval('#f8a338', 0, 0.208, 0.17, 0.096, 0.05, 0.071, -0.4)
      oval(hair, 0, 0.257, 0.211, 0.128, 0.121, 0.121)
      oval(tint, 0.037, 0.275, 0.215, 0.097, 0.104, 0.104)
      if (!portrait) {
        for (let k = 0; k < 5; k++) {
          const a = k * 0.3 + 0.4
          oval(
            k % 2 ? tint : hair,
            0.078 * Math.cos(a),
            0.282 + 0.031 * Math.sin(a),
            0.214 - 0.058 * Math.cos(a),
            0.099,
            0.082,
            0.088,
            0.24,
            -0.2,
            a,
          )
        }
        for (const s of sides) {
          ring(0xe4b565, s * 0.217, -0.102, -0.027, 0.023, 0.004)
          for (let j = 0; j < 4; j++) {
            const x = (0.166 + j * 0.006) * s
            rod(hair, v(x, 0.072, -0.13), v(x * 1.1, -0.054 - j * 0.009, -0.1 + j * 0.014), 0.013, 0.003)
          }
        }
      }
      for (const s of sides) oval('#ffba44', s * 0.219, -0.081, -0.023, 0.017, 0.023, 0.017)
    } else if (style === 'curl') {
      for (let k = 0; k < 11; k++) {
        const a = (2 * Math.PI * k) / 11
        oval(
          k % 4 === 1 ? tint : hair,
          0.156 * Math.cos(a),
          0.14 + 0.021 * Math.sin(3 * a),
          0.167 * Math.sin(a),
          0.086,
          0.093,
          0.079,
        )
      }
      ring(graphite, 0, 0.001, 0.009, 0.25, 0.022, 1, 1.18, 0, 0, Math.PI)
      for (const s of sides) {
        oval(ink, s * 0.221, -0.011, 0, 0.048, 0.094, 0.09)
        oval('#77cdba', s * 0.249, -0.012, 0, 0.039, 0.08, 0.076)
        oval(bone, s * 0.282, -0.012, 0, 0.011, 0.044, 0.044)
      }
    } else if (style === 'short') {
      for (let j = -2; j <= 2; j++)
        oval(
          j === 1 ? tint : hair,
          0.067 * j,
          0.168 - j * 0.012,
          -0.097,
          0.084,
          0.082,
          0.113,
          0.35,
          -0.28,
          -0.42,
        )
      oval(tint, -0.065, 0.217, 0.046, 0.13, 0.058, 0.087)
    } else {
      box(hair, 0, -0.042, 0.133, 0.447, 0.294, 0.233, 0.103)
      for (const s of sides) {
        oval(hair, s * 0.199, -0.023, 0.015, 0.049, 0.178, 0.13, -0.26)
        oval(hair, s * 0.085, 0.131, -0.133, 0.133, 0.077, 0.082, 0, 0.2 * s, -s * 0.27)
        for (let k = 0; k < 2; k++)
          box(bone, s * 0.228, 0.074 + k * 0.025, -0.08, 0.019, 0.012, 0.083, 0.005, 0.18)
      }
      oval(tint, 0.041, 0.142, 0.067, 0.177, 0.124, 0.186)
    }
  })

  const eyes = boneAt(head, 'Eyes', 0, -0.018)
  shapes(eyes, ({ oval }) => {
    for (const s of sides) {
      oval(ink, s * 0.082, 0, -0.208, 0.016, 0.024, 0.01)
      oval('#ffffff', s * 0.082 + 0.004, 0.009, -0.217, 0.005, 0.005, 0.003)
    }
  })

  const brows = boneAt(head, 'Brows')
  const mouth = boneAt(head, 'Mouth', 0, -0.09)
  if (!portrait) {
    shapes(
      brows,
      ({ oval }) => {
        for (const s of sides)
          oval(hair, s * 0.081, 0.03, -0.203, 0.032, 0.007, 0.006, 0, -s * 0.39, s * 0.12)
      },
      false,
    )
    shapes(
      mouth,
      ({ rod }) => {
        const smile = new T.QuadraticBezierCurve3(
          v(-0.041, 0.003, -0.208),
          v(0, -0.024, -0.214),
          v(0.041, 0.003, -0.208),
        )
        const pts = smile.getPoints(10)
        for (let k = 0; k < 10; k++) rod(ink, pts[k], pts[k + 1], 0.004)
      },
      false,
    )
  }
  const arms = sides.map((s) => {
    const { first: upper, second: lower, end: palm, reach } = limb(group, s, 'UpperArm', 'Forearm', 'Hand')
    shapes(upper, ({ oval, rod }) => {
      // The upper arm is stretched to the solved bone length each frame.
      oval(jacket, 0, 0, 0, 0.084, portrait ? 0.081 : 0.266, 0.085)
      rod(jacket, v(), v(0, 1, 0), 0.085, 0.069)
      if (portrait) rod(bone, v(0, 0.36, 0), v(0, 0.45, 0), 0.081, 0.079)
      oval(jacket, 0, 1, 0, 0.069, 0.225, 0.069)
    })
    if (!portrait)
      shapes(lower, ({ rod }) => {
        rod(jacket, v(), v(0, 0.83, 0), 0.069, 0.057)
        rod(outfit === 'shirt' ? bone : shade, v(0, 0.83, 0), v(0, 1, 0), 0.058, 0.049)
        if (s === -1) rod(graphite, v(0, 0.895, 0), v(0, 0.983, 0), 0.055, 0.054)
      })
    if (!portrait)
      shapes(palm, ({ oval }) => {
        oval(skin, 0, 0, -0.032, 0.051, 0.033, 0.063)
        oval(skin, -s * 0.043, 0, -0.035, 0.022, 0.023, 0.037)
      })

    return { s, upper, lower, palm, reach, shoulder: v(0.168 * s, portrait ? 0.326 : 0.412, 0) }
  })
  const legs = portrait
    ? []
    : sides.map((s) => {
        const { first: thigh, second: shin, end: foot, reach } = limb(hips, s, 'Thigh', 'Shin', 'Foot')
        shapes(thigh, ({ rod, oval }) => {
          rod('#34415a', v(), v(0, 1, 0), 0.091, 0.078)
          oval('#34415a', 0, 1, 0, 0.078, 0.185, 0.078)
        })
        shapes(shin, ({ rod }) => rod('#34415a', v(), v(0, 1, 0), 0.078, 0.068))
        shapes(
          foot,
          ({ box }) => {
            box(bone, 0, 0, -0.064, 0.159, 0.128, 0.292, 0.061)
            box(shade, 0, -0.045, -0.064, 0.164, 0.04, 0.302, 0.018)
          },
          false,
        )

        return { s, foot, reach }
      })
  const walking = groupAt(group)
  if (!portrait && typeof document !== 'undefined')
    contacts(walking, (spot) => spot(0, 0.008, 0, 0.84, 0.55, 0.52))
  const mug = groupAt(group)
  mug.visible = false
  if (!portrait)
    shapes(
      mug,
      ({ rod, ring }) => {
        rod(bone, v(0, -0.095, 0), v(0, 0.084, 0), 0.071, 0.082, 18)
        rod('#543028', v(0, 0.081, 0), v(0, 0.087, 0), 0.073)
        ring(bone, 0.085, 0, 0, 0.046, 0.011)
        ring('#75a99b', 0, -0.038, 0, 0.073, 0.009, 1, 1, Math.PI / 2)
      },
      false,
    )

  const report = shapes(
    group,
    ({ box }) => {
      box(0xd89b49, 0, 0.105, 0, 0.212, 0.29, 0.024, 0.012)
      box(0xfffcf0, 0, 0.105, 0.015, 0.19, 0.259, 0.009, 0.004)
      box(graphite, 0, 0.235, 0.022, 0.101, 0.033, 0.009, 0.004)
      for (let i = 0; i < 4; i++) box(0x608c7e, 0, 0.155 - i * 0.028, 0.021, 0.133, 0.008, 0.005)
    },
    false,
  )
  report.rotation.set(-0.16, 0.26, -0.16)
  walking.visible = report.visible = false
  mug.name = 'Mug'
  report.name = 'Report'
  const motion = gestures(slot)
  const anchor = v(),
    goal = v(),
    pole = v(),
    dest = v()
  function update(
    time: number,
    phase: ScenePerson['status'],
    attending: number,
    still = false,
    bounce = 0,
    pose?: Posture,
    cues?: GestureCue,
  ) {
    // Portrait rendering keeps the original crop, proportions and rest pose.
    if (portrait) {
      const t = slot * 2.43
      torso.position.y = 0.555 + 0.005 * Math.sin(t * 2.32)
      head.rotation.y = 0.06 * Math.sin(t * 1.47)
      head.rotation.x = -0.095 + 0.032 * Math.cos(t * 2.71)
      for (const { s, reach, shoulder } of arms)
        reach(
          anchor.copy(shoulder).add(torso.position),
          goal.set(s * 0.103, 0.831, -0.369),
          pole.set(s * 0.48, -0.95, 0.37),
          0.27,
        )
      return false
    }
    const rise = pose?.rise ?? 0,
      stride = pose?.stride ?? 0,
      cycle = pose?.phase ?? 0
    const sip = pose?.drink ?? 0,
      meeting = !!pose?.meeting
    const freeze = still || !!cues?.stopped
    const t = freeze ? 0 : time + slot * 2.43
    const state = motion(time, phase, attending, freeze, cues, rise)
    const {
      face,
      type,
      read,
      scan,
      rest,
      lookOut,
      glance,
      nod,
      blink,
      wave,
      report: deliver,
      mouse,
    } = state
    const breathe = freeze ? 0 : Math.sin((t * Math.PI * 4) / 8.5 - 0.3)
    const swing = Math.sin(cycle) * stride
    const response = phase === 'error' || cues?.stopped ? 0 : face.smile
    const side = state.signalSide

    // Only the seat swivels. The wheelbase stays planted as the hips and
    // knees turn after the shoulders.
    const turn = -0.79 * face.seat
    hips.rotation.y = swivel.rotation.y = turn
    torso.position.set(
      0.017 * type + 0.035 * read + 0.021 * face.shoulders,
      0.555 +
        0.006 * breathe -
        0.009 * type +
        0.032 * bounce +
        0.303 * rise +
        0.012 * stride * (Math.abs(Math.cos(cycle)) - 1),
      (0.058 - 0.031 * type - 0.038 * read) * (1 - rise),
    )
    torso.rotation.set(
      -0.099 * type - 0.055 * read + 0.012 * breathe - 0.022 * nod + 0.042 * rest,
      turn - 0.408 * face.shoulders + 0.071 * swing,
      -0.034 * type + 0.048 * face.shoulders + 0.028 * swing,
      'YXZ',
    )
    walking.visible = rise > 0
    for (const { s, foot, reach } of legs) {
      const lift = stepFoot(cycle, s, stride, rise, goal)
      reach(anchor.set(s * 0.11, torso.position.y - 0.012, 0), goal, pole.set(0, 0, -1), 0.409)
      foot.rotation.x = 0.18 * lift
    }

    head.rotation.y =
      -1.137 * face.head +
      0.15 * face.seat -
      0.085 * read +
      0.031 * scan +
      (i === 0 ? 0.26 : -0.21) * lookOut -
      0.05 * glance +
      (meeting ? 0.23 * Math.sin(t * 1.48) : 0)
    head.rotation.x =
      0.028 +
      0.313 * Math.abs(face.head) +
      0.043 * type +
      0.155 * lookOut +
      0.02 * breathe -
      0.039 * read -
      0.167 * nod +
      0.12 * bounce +
      (meeting ? 0.079 * Math.sin(t * 4.25) : 0.25 * sip) -
      (phase === 'error' ? 0.136 * (1 - Math.abs(face.head)) : 0)
    head.rotation.z = 0.064 * response * face.head - 0.044 * type
    eyes.rotation.y = -0.119 * (face.eyes - face.head) - 0.068 * glance + 0.059 * scan
    eyes.position.y = -0.018 + 0.006 * Math.abs(glance) + 0.01 * lookOut
    eyes.scale.y = 1 - 0.95 * blink - 0.04 * nod
    brows.position.y = 0.008 * (response + Math.abs(glance))
    mouth.scale.set(0.84 + 0.2 * response, (phase === 'error' ? 0.08 : 0.47) + 0.68 * response, 1)

    mug.visible = sip > 0.001
    report.visible = deliver > 0.08
    for (const { s, shoulder, palm, reach } of arms) {
      anchor.copy(shoulder).applyQuaternion(torso.quaternion).add(torso.position)
      const tap = s > 0 ? state.right : state.left
      const home = Math.max(0, s * face.hand)
      const far = Math.max(0, -s * face.shoulders)
      goal.set(
        0.1 * s + 0.018 * type * Math.sin(t * 2.96 + s),
        0.87 + 0.012 * type * (1 - tap),
        -0.362 + 0.013 * Math.sin(t * 6.65 + s) * type,
      )
      if (s === 1) {
        goal.lerp(dest.set(0.37, 0.868, -0.421), mouse)
        goal.y += 0.046 * 4 * mouse * (1 - mouse)
      }

      // The near hand arcs over the edge before settling on the lap. The
      // other stays braced on the desk, even if the turn is interrupted.
      goal.lerp(dest.set(s * 0.098, 0.87, -0.324), far)
      // Rest on the mat. Lower the wrist only after the thumb clears the
      // keyboard, and reverse that same curve when returning to the keys.
      goal.lerp(dest.set(s * 0.315, 0.87, -0.306), rest)
      goal.y += 0.022 * 4 * rest * (1 - rest) - 0.042 * T.MathUtils.smootherstep(rest, 0.79, 1)
      dest.set(0.13 * s, 0.65, -0.147).applyQuaternion(hips.quaternion)
      // A quick change of side can briefly place the lap under the desk.
      dest.z = Math.max(-0.136, dest.z)
      goal.lerp(dest, home)
      const arc = Math.sin(Math.PI * home)
      goal.y += 0.16 * arc
      goal.z += 0.118 * arc
      goal.x += s * 0.116 * arc
      if (s === side) {
        goal.lerp(dest.set(0.4 * s + 0.034 * Math.sin(t * 7), 1.325, -0.1), wave)
        goal.lerp(dest.set(0.42 * s, 0.969, 0.104), deliver)
      }
      if (rise > 0) {
        const gesture = meeting && s === 1 ? (0.5 + 0.5 * Math.sin(t * 3.31)) ** 2 : 0
        goal.lerp(
          dest.set(0.252 * s, 0.732 + 0.294 * gesture, 0.168 * s * swing - 0.054 - 0.262 * gesture),
          rise,
        )
        goal.y += 0.13 * Math.sin(Math.PI * rise)
        if (s === 1 && sip > 0) goal.lerp(dest.set(0.122, 1.44, -0.318), Math.min(1, sip * 1.6))
      }
      pole.set(s, -0.14 - 0.22 * (1 - type), 0.31)
      pole.lerp(dest.set(s * 0.48, -0.95, 0.37).applyQuaternion(hips.quaternion), Math.max(home ** 2, rise))
      pole.lerp(dest.set(s, -0.06, 0.18), far)
      reach(anchor, goal, pole, 0.27)
      const grip = T.MathUtils.lerp(-0.5 - 0.062 * tap + (s === 1 ? 0.19 * mouse : 0), -0.424, rest)
      const raised = s === side ? Math.max(wave, deliver) : 0
      palm.rotation.x =
        grip * (1 - Math.max(rise, home, raised)) - 0.064 * home + (s === side ? wave * 1.4 : 0)
      palm.rotation.y =
        turn * home * (1 - wave) * (1 - deliver) + (s === 1 ? -0.074 * mouse : 0) - 0.099 * s * far
      if (s === side && report.visible) {
        report.position.copy(palm.position)
        report.position.z -= 0.015
        report.scale.setScalar(deliver)
      }
      if (s === 1 && mug.visible) {
        mug.position.copy(palm.position)
        mug.position.x -= 0.084
        mug.position.y += 0.022
        mug.rotation.x = 0.61 * sip
        mug.scale.setScalar(Math.min(1, sip * 6))
      }
    }
    return state.active
  }
  // Avoid sampling a stale pose from the cached sun pass.
  const shadows: T.Object3D[] = []
  group.traverse((o) => {
    if (o.castShadow) shadows.push(o)
    o.receiveShadow = false
  })
  const shadow = (away: boolean) => {
    for (const o of shadows) o.castShadow = !away
  }
  return { group, chair, arms, update, shadow }
}
