import * as T from 'three'
import { groupAt, shapes, UP, v } from './shapes.js'
import type { ScenePerson } from './types.js'

export function employee(slot: number, portrait = false) {
  const i = slot % 3
  const group = new T.Group()
  const hair = ['#59302c', '#292438', '#b45a32', '#423843', '#6a342b', '#bf7b48'][slot % 6]
  const tint = ['#82483d', '#453651', '#db7841', '#675463', '#874737', '#d98e55'][slot % 6]
  const skin = ['#f9be91', '#bd774f', '#ffd1a9'][i]
  const jacket = ['#ee6344', '#377bc6', '#f4ab25', '#248974', '#8368be', '#d05973'][slot % 6]
  const shade = ['#bf4028', '#235697', '#d57b1a', '#12645f', '#644c97', '#ac3458'][slot % 6]
  const ink = '#282333',
    bone = '#fff3d5',
    graphite = '#33424b',
    sides = [-1, 1]

  if (!portrait)
    shapes(group, ({ box, oval, rod }) => {
      rod(graphite, v(0, 0.075, 0), v(0, 0.21, 0), 0.052)
      rod('#95a8ac', v(0, 0.21, 0), v(0, 0.407, 0), 0.031)
      for (let j = 0; j < 5; j++) {
        const a = (j * 2 * Math.PI) / 5
        const x = 0.277 * Math.sin(a),
          z = 0.277 * Math.cos(a)
        rod(graphite, v(0, 0.14, 0), v(x, 0.078, z), 0.03, 0.022)
        oval(ink, x, 0.042, z, 0.041, 0.042, 0.041)
      }
      box(graphite, 0, 0.398, 0, 0.501, 0.07, 0.442, 0.035)
      box('#617a80', 0, 0.445, -0.012, 0.5, 0.075, 0.46, 0.037)
      for (const s of sides) {
        rod(graphite, v(s * 0.177, 0.4, 0.141), v(s * 0.19, 0.74, 0.241), 0.019)
        box('#34415a', s * 0.099, 0.534, -0.166, 0.18, 0.153, 0.43, 0.074)
        box('#34415a', s * 0.105, 0.33, -0.338, 0.151, 0.381, 0.157, 0.06, 0.15)
        box(bone, s * 0.11, 0.102, -0.433, 0.159, 0.128, 0.292, 0.061)
        box(shade, s * 0.11, 0.063, -0.429, 0.164, 0.04, 0.302, 0.018)
      }
      box('#526973', 0, 0.687, 0.236, 0.508, 0.218, 0.087, 0.043, 0.117)
      box(graphite, 0, 0.685, 0.255, 0.514, 0.205, 0.066, 0.032, 0.117)
      box('#8fa3a8', 0, 0.722, 0.298, 0.116, 0.015, 0.008, 0.003)
    })
  const torso = groupAt(group, 0, 0.556, 0)
  shapes(torso, ({ box, oval, rod, ring }) => {
    oval(jacket, 0, 0.214, 0, 0.211, 0.254, 0.161)
    box(jacket, 0, 0.178, 0, 0.391, 0.322, 0.284, 0.118)
    rod(skin, v(0, 0.366, 0), v(0, 0.518, 0), 0.084)
    ring(i === 1 ? bone : shade, 0, 0.409, 0, 0.103, 0.031, 1.25, 0.95, Math.PI / 2)
    if (i === 1) {
      oval(bone, 0, 0.336, 0.116, 0.179, 0.096, 0.093)
      oval('#e8d9b3', 0, 0.372, 0.135, 0.149, 0.056, 0.076)
    } else {
      // Contrast-striped yoke and a tiny woven tab.
      box(bone, 0, 0.292, 0.124, 0.295, 0.024, 0.048, 0.012)
      box(shade, 0, 0.251, 0.141, 0.259, 0.01, 0.033, 0.005)
      box(bone, 0.118, 0.227, 0.133, 0.041, 0.048, 0.019, 0.007)
      box(shade, 0.118, 0.233, 0.145, 0.021, 0.012, 0.007, 0.003)
    }
  })
  const head = groupAt(torso, 0, 0.634, -0.012)
  shapes(head, ({ box, oval, rod, ring }) => {
    oval(skin, 0, -0.021, -0.012, 0.207, 0.216, 0.207)
    oval(skin, 0, -0.043, -0.218, 0.02, 0.016, 0.013)
    const smile = new T.QuadraticBezierCurve3(
      v(-0.041, -0.087, -0.208),
      v(0, -0.11, -0.214),
      v(0.041, -0.087, -0.208),
    )
    const pts = smile.getPoints(8)
    for (let k = 0; k < 8; k++) rod(ink, pts[k], pts[k + 1], 0.004)
    for (const s of sides) {
      oval(skin, s * 0.203, -0.038, -0.009, 0.042, 0.05, 0.038)
      oval(i === 1 ? '#ad563a' : '#f19478', s * 0.121, -0.064, -0.177, 0.03, 0.015, 0.008, 0, -s * 0.6)
      oval(hair, s * 0.081, 0.03, -0.203, 0.032, 0.007, 0.006, 0, -s * 0.39, s * 0.12)
      if (i === 2) {
        ring(ink, s * 0.086, -0.017, -0.219, 0.063, 0.007, 1.06, 1, 0, -s * 0.26)
        rod(ink, v(s * 0.15, 0, -0.201), v(s * 0.206, 0, -0.012), 0.006)
      }
    }
    if (i === 2) rod(ink, v(-0.019, -0.015, -0.237), v(0.019, -0.015, -0.237), 0.005)
    oval(hair, 0, 0.103, 0.038, 0.233, 0.16, 0.224)
    oval(hair, 0, 0.043, 0.101, 0.226, 0.206, 0.157)
    for (const s of sides) oval(hair, s * 0.188, 0.061, -0.026, 0.047, 0.1, 0.125)
    if (i === 0) {
      oval(hair, 0.072, 0.134, -0.12, 0.149, 0.075, 0.102, 0, 0.15, -0.35)
      oval(hair, -0.124, 0.103, -0.122, 0.102, 0.065, 0.084, 0, -0.2, 0.6)
      oval('#f8a338', 0, 0.208, 0.17, 0.096, 0.05, 0.071, -0.4)
      oval(hair, 0, 0.257, 0.211, 0.128, 0.121, 0.121)
      oval(tint, 0.037, 0.275, 0.215, 0.097, 0.104, 0.104)
      for (const s of sides) oval('#ffba44', s * 0.219, -0.081, -0.023, 0.017, 0.023, 0.017)
    } else if (i === 1) {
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
  const eyes = groupAt(head, 0, -0.018, 0)
  shapes(eyes, ({ oval }) => {
    for (const s of sides) {
      oval(ink, s * 0.082, 0, -0.208, 0.016, 0.024, 0.01)
      oval('#ffffff', s * 0.082 + 0.004, 0.009, -0.217, 0.005, 0.005, 0.003)
    }
  })

  const arms = sides.map((s) => {
    const upper = groupAt(group),
      lower = groupAt(group)
    shapes(upper, ({ oval, rod }) => {
      oval(jacket, 0, 0, 0, 0.084, 0.081, 0.085)
      rod(jacket, v(), v(0, 1, 0), 0.085, 0.069)
      rod(bone, v(0, 0.36, 0), v(0, 0.45, 0), 0.081, 0.079)
      oval(jacket, 0, 1, 0, 0.069, 0.225, 0.069)
    })
    if (!portrait)
      shapes(lower, ({ rod }) => {
        rod(jacket, v(), v(0, 0.83, 0), 0.069, 0.057)
        rod(shade, v(0, 0.83, 0), v(0, 1, 0), 0.058, 0.049)
      })
    const palm = groupAt(group)
    if (!portrait)
      shapes(palm, ({ oval }) => {
        oval(skin, 0, 0, -0.032, 0.051, 0.033, 0.063)
        oval(skin, -s * 0.043, 0, -0.035, 0.022, 0.023, 0.037)
      })
    return { s, upper, lower, palm, shoulder: v(0.168 * s, 0.326, 0), elbow: v() }
  })
  const dir = v(),
    anchor = v()
  function fit(part: T.Group, start: T.Vector3, end: T.Vector3) {
    part.position.copy(start)
    dir.subVectors(end, start)
    part.scale.y = dir.length()
    part.quaternion.setFromUnitVectors(UP, dir.normalize())
  }

  const report = shapes(
    group,
    ({ box, rod }) => {
      box(0xd89b49, 0, 0.105, 0, 0.212, 0.29, 0.024, 0.012)
      box(0xfffcf0, 0, 0.105, 0.015, 0.19, 0.259, 0.009, 0.004)
      box(graphite, 0, 0.235, 0.022, 0.101, 0.033, 0.009, 0.004)
      for (let i = 0; i < 4; i++) box(0x608c7e, 0, 0.155 - i * 0.028, 0.021, 0.133, 0.008, 0.005)
      rod(0x348460, v(-0.043, 0.037, 0.026), v(-0.007, 0.006, 0.026), 0.009)
      rod(0x348460, v(-0.007, 0.006, 0.026), v(0.047, 0.06, 0.026), 0.009)
    },
    false,
  )
  report.rotation.set(-0.16, 0.26, -0.16)
  let last = -1,
    look = 0,
    work = 0,
    wave = 0,
    deliver = 0
  const goal = v(),
    joint = v(),
    toward = v(),
    reach = v()
  function update(
    time: number,
    phase: ScenePerson['status'],
    attending: number,
    still = false,
    bounce = 0,
  ) {
    const dt = last < 0 ? 1 : Math.max(0, Math.min(0.1, time - last))
    last = time
    const t = (still ? 0 : time) + slot * 2.43
    const ease = (from: number, to: number, speed = 7) =>
      still ? to : T.MathUtils.damp(from, to, speed, dt)
    look = ease(look, attending)
    work = ease(work, Number(phase === 'running'), 10)
    wave = ease(wave, Number(phase === 'waiting'))
    deliver = ease(deliver, Number(phase === 'review'))
    const typing = work * (1 - Math.abs(look))
    const bob = 0.005 * Math.sin(t * 2.32)
    torso.position.y = 0.555 + bob + bounce * 0.032
    torso.rotation.y = -0.91 * look
    torso.rotation.x = -0.091 * typing
    head.rotation.y = -1.477 * look + 0.06 * Math.sin(t * 1.47) * (1 - Math.abs(look))
    head.rotation.x =
      (phase === 'error' ? -0.21 : -0.095) * (1 - Math.abs(look)) +
      0.175 * Math.abs(look) +
      0.032 * Math.cos(t * 2.71) +
      bounce * 0.12
    head.rotation.z = (phase === 'review' ? 0.105 : 0) + 0.055 * look
    eyes.scale.y = still ? 1 : Math.max(0.06, Math.min(1, Math.abs((t % 3.95) - 1.73) * 12))
    const sign = look < 0 ? -1 : 1
    report.visible = deliver > 0.08
    for (const { s, upper, lower, palm, shoulder, elbow } of arms) {
      const a = anchor.copy(shoulder).applyQuaternion(torso.quaternion).add(torso.position)
      const tap = typing * (0.5 + 0.5 * Math.sin(16 * t + s * 1.4))
      goal.set(s * (0.103 + 0.018 * typing * Math.cos(t * 2 + s)), 0.831 + 0.023 * tap, -0.369)
      const held = s === sign
      // The near hand settles on the lap. The far hand rests above the desk mat.
      goal.lerp(
        held ? reach.set(0.247 * s, 0.687, -0.074) : reach.set(0.19 * s, 0.863, -0.396),
        Math.abs(look),
      )
      if (held) {
        goal.lerp(reach.set(0.4 * s + 0.051 * Math.sin(t * 7), 1.325, 0.065), wave)
        goal.lerp(reach.set(0.42 * s, 0.969, 0.104), deliver)
        report.position.copy(goal)
        report.position.z -= 0.015
        report.scale.setScalar(deliver)
      }
      // Two-bone IK. The pole keeps each elbow outside the torso, even during a wave.
      const length = toward.subVectors(goal, a).length()
      toward.normalize()
      const span = Math.min(0.539, length)
      palm.position.copy(a).addScaledVector(toward, span)
      palm.rotation.x = held ? wave * 1.4 : 0
      joint.set(s * 0.48, -0.95, 0.37)
      joint.addScaledVector(toward, -joint.dot(toward)).normalize()
      elbow
        .lerpVectors(a, palm.position, 0.5)
        .addScaledVector(joint, Math.sqrt(0.27 ** 2 - (span * 0.5) ** 2))
      fit(upper, a, elbow)
      fit(lower, elbow, palm.position)
    }
  }
  // Avoid sampling a stale pose from the cached sun pass.
  group.traverse((o) => {
    o.receiveShadow = false
  })
  return { group, update }
}
