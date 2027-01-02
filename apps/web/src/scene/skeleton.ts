import * as T from 'three'
import { UP, v } from './shapes.js'

/** Rigid meshes ride named joints. IK solves in the employee's local frame,
 * so neither station rotation nor a moving camera can change limb lengths. */
export function boneAt(parent: T.Object3D, name: string, x = 0, y = 0, z = 0) {
  const bone = new T.Bone()
  bone.name = name
  bone.position.set(x, y, z)
  parent.add(bone)
  return bone
}

export function limb(root: T.Object3D, side: number, upper: string, lower: string, tip: string) {
  const suffix = side > 0 ? '.R' : '.L'
  const first = boneAt(root, upper + suffix)
  const second = boneAt(root, lower + suffix)
  const end = boneAt(root, tip + suffix)
  const bend = v(),
    axis = v(),
    normal = v(),
    segment = v()
  function fit(part: T.Bone, a: T.Vector3, b: T.Vector3) {
    part.position.copy(a)
    segment.subVectors(b, a)
    part.scale.y = segment.length()
    part.quaternion.setFromUnitVectors(UP, segment.normalize())
  }
  function reach(origin: T.Vector3, destination: T.Vector3, pole: T.Vector3, length: number) {
    const distance = axis.subVectors(destination, origin).length()
    axis.normalize()
    const span = Math.min(2 * length - 0.001, distance)
    end.position.copy(origin).addScaledVector(axis, span)
    // The two segments form an isosceles triangle. Project the pole onto the
    // plane normal to the reach to keep elbows out and knees pointing forward.
    normal.copy(pole).addScaledVector(axis, -pole.dot(axis))
    if (normal.lengthSq() < 1e-10) {
      // A pole parallel to the reach cannot define the bend plane.
      normal.set(0, 0, -1)
      if (Math.abs(axis.z) > 0.9) normal.copy(UP)
      normal.addScaledVector(axis, -normal.dot(axis))
    }
    bend
      .lerpVectors(origin, end.position, 0.5)
      .addScaledVector(normal.normalize(), Math.sqrt(length ** 2 - (span * 0.5) ** 2))
    fit(first, origin, bend)
    fit(second, bend, end.position)
  }
  return { first, second, end, reach }
}

// Ground contact consumes half a step cycle. During that half the foot moves
// backwards exactly as far as the character root moves forward.
export function stepFoot(cycle: number, side: number, stride: number, rise: number, target: T.Vector3) {
  const phase = (cycle / Math.PI + (side < 0 ? 1 : 0) + 1.5) % 2
  const lift = phase < 1 ? 0 : Math.sin(Math.PI * (phase - 1))
  const sweep = phase < 1 ? phase - 0.5 : 0.5 - T.MathUtils.smoothstep(phase, 1, 2)
  target.set(0.11 * side, 0.067 + 0.108 * lift * stride, -0.35 * (1 - rise) + 0.455 * stride * sweep)
  return lift * stride
}
