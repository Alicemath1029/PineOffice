import * as T from 'three'
import { shapes, groupAt, v } from './shapes.js'
import type { OfficeSceneProps } from './types.js'

type Tool = NonNullable<OfficeSceneProps['reaction']>['kind']
const coral = 0xf35444,
  ink = 0x382833,
  honey = 0xffb543,
  cream = 0xfffbe0

export function props(group: T.Group) {
  const bug = groupAt(group, 0.61, 1.602, -0.19)
  shapes(
    bug,
    ({ oval, rod }) => {
      oval(coral, 0, 0, 0, 0.147, 0.117, 0.109)
      oval(ink, 0, -0.015, 0.057, 0.119, 0.081, 0.097)
      for (const s of [-1, 1]) {
        oval(cream, s * 0.05, 0.017, 0.144, 0.039, 0.039, 0.023)
        oval(ink, s * 0.043, 0.022, 0.161, 0.017, 0.024, 0.012)
        rod(ink, v(s * 0.043, 0.062, 0.061), v(s * 0.09, 0.164, 0.051), 0.009)
        oval(honey, s * 0.09, 0.164, 0.051, 0.024, 0.024, 0.024)
        for (let i = 0; i < 3; i++)
          rod(
            ink,
            v(s * 0.079, 0.01 - i * 0.032, 0.015),
            v(s * (0.186 - i * 0.024), 0.028 - i * 0.06, 0.031),
            0.012,
          )
        oval(0xffcab8, 0.134 * s, 0.041, 0.019, 0.037, 0.079, 0.049, 0, 0, -s * 0.39)
      }
      oval(cream, 0, -0.046, 0.156, 0.022, 0.009, 0.01)
    },
    false,
  )
  // A bounded pool prevents a large imported history from allocating a mesh per
  // check. The task panel retains full evidence even when a workstation is full.
  const bugs = Array.from({ length: 6 }, (_, i) => {
    const model = i === 0 ? bug : bug.clone()
    if (i !== 0) group.add(model)
    model.visible = false
    return { model, id: undefined as string | undefined }
  })
  let count = 0
  function showDefects(ids: readonly string[] | undefined, fallback: boolean) {
    const unique = ids ? Array.from(new Set(ids)) : fallback ? [undefined] : []
    count = Math.min(unique.length, bugs.length)
    for (let i = 0; i < bugs.length; i++) {
      bugs[i].id = unique[i]
      bugs[i].model.visible = i < count
    }
  }
  const cup = shapes(
    group,
    ({ oval, rod, ring }) => {
      rod(cream, v(0, 0, 0), v(0, 0.193, 0), 0.071, 0.084, 20)
      ring(cream, 0.076, 0.106, 0, 0.049, 0.012, 1, 1.08)
      rod(0x634235, v(0, 0.19, 0), v(0, 0.195, 0), 0.073, 0.074, 20)
      ring(cream, 0, 0.194, 0, 0.079, 0.005, 1, 1, Math.PI / 2)
      for (let i = 0; i < 3; i++) oval(honey, (i - 1) * 0.024, 0.096, 0.08, 0.009, 0.008, 0.006)
    },
    false,
  )
  const hammer = groupAt(group, -0.497, 0.804, -0.314)
  shapes(
    hammer,
    ({ rod, oval }) => {
      rod(0x335552, v(), v(0, 0.56, 0), 0.032, 0.046)
      rod(coral, v(-0.148, 0.568, 0), v(0.148, 0.568, 0), 0.104)
      for (const s of [-1, 1]) {
        oval(coral, s * 0.163, 0.568, 0, 0.055, 0.121, 0.121)
        rod(honey, v(s * 0.07, 0.568, 0), v(s * 0.104, 0.568, 0), 0.108)
      }
    },
    false,
  )
  const net = groupAt(group)
  shapes(
    net,
    ({ ring, rod }) => {
      rod(0xcd8553, v(0, -0.262, 0), v(0, -0.816, 0), 0.029)
      ring(0xfda73d, 0, 0, 0, 0.27, 0.017)
      for (let i = 0; i < 12; i++) {
        const a = (i * Math.PI) / 6
        rod(cream, v(0.262 * Math.sin(a), 0.262 * Math.cos(a), 0), v(0, -0.085, -0.285), 0.005)
      }
      ring(cream, 0, -0.037, -0.112, 0.152, 0.005)
    },
    false,
  )
  const stars = groupAt(group)
  shapes(
    stars,
    ({ oval }) => {
      for (let i = 0; i < 9; i++) {
        const a = (i * Math.PI * 2) / 9
        oval(
          i % 2 ? honey : cream,
          0.315 * Math.sin(a),
          0.315 * Math.cos(a),
          0,
          0.021,
          0.081,
          0.022,
          0,
          0,
          -a,
          true,
        )
      }
    },
    false,
  )
  let action: Tool | undefined,
    start = -100
  function trigger(kind: Tool, t: number) {
    start = t
    action = kind
  }
  function update(t: number, still: boolean, slot: number) {
    const phase = still ? 0 : t + slot * 1.739
    const size = count >= 5 ? 0.676 : count >= 3 ? 0.81 : 1
    for (let i = 0; i < count; i++) {
      const insect = bugs[i].model
      const x = (i % 2 ? -1 : 1) * 0.63
      const y = 1.613 - 0.356 * size * Math.floor(i / 2)
      insect.position.set(x, y + 0.024 * Math.sin(phase * 2.6 + i), -0.19)
      insect.scale.setScalar(size)
      insect.rotation.z = 0.12 * Math.sin(phase * 2.11 + i)
    }
    const interval = action === 'coffee' ? 1.47 : 0.94
    const progress = T.MathUtils.clamp((t - start) / interval, 0, 1)
    const pulse = still ? 0 : Math.sin(Math.PI * progress) ** 2
    const active = progress < 1
    const lift = action === 'coffee' ? pulse : 0
    cup.position.set(0.739 - 0.144 * lift, 0.762 + 0.441 * lift, -0.48 + 0.491 * lift)
    cup.rotation.z = 0.17 * lift
    cup.scale.setScalar(1 + 0.64 * lift)
    hammer.visible = action === 'hammer' && active
    hammer.rotation.z = -0.343 + 1.77 * pulse
    hammer.rotation.y = -0.349
    hammer.scale.setScalar(still ? 1 : Math.min(1, pulse * 6))
    const sweep = still ? 0.5 : progress
    net.visible = action === 'net' && active
    net.position.set(0.72 + Math.sin((sweep - 0.5) * Math.PI) * 0.603, 1.52 + 0.38 * (1 - pulse), -0.19)
    net.rotation.z = 0.72
    net.scale.setScalar(still ? 1 : Math.min(1, pulse * 5))
    stars.visible = active
    stars.position.set(action === 'hammer' ? -0.831 : 0.699, action === 'hammer' ? 1.021 : 1.444, 0.047)
    stars.scale.setScalar(still ? 1 : pulse)
    return { active: active || (count > 0 && !still), bounce: pulse }
  }
  return { bugs, showDefects, trigger, update, cup }
}

export class Effects {
  private audio?: AudioContext
  private effect?: OscillatorNode

  play(tool: Tool) {
    if (!window.AudioContext || !navigator.userActivation?.hasBeenActive) return
    try {
      this.audio ??= new AudioContext()
      const audio = this.audio
      if (audio.state === 'suspended') void audio.resume().catch(() => {})
      this.effect?.stop()
      const source = audio.createOscillator()
      const envelope = audio.createGain()
      this.effect = source
      const start = audio.currentTime
      const [high, low] = tool === 'coffee' ? [490, 1380] : tool === 'hammer' ? [240, 46] : [920, 141]
      source.frequency.setValueAtTime(high, start)
      source.frequency.exponentialRampToValueAtTime(low, start + 0.125)
      envelope.gain.setValueAtTime(0.0001, start)
      envelope.gain.exponentialRampToValueAtTime(0.042, start + 0.012)
      envelope.gain.exponentialRampToValueAtTime(0.0001, start + 0.15)
      source.connect(envelope)
      envelope.connect(audio.destination)
      source.start(start)
      source.stop(start + 0.159)
      source.onended = () => {
        if (this.effect === source) this.effect = undefined
        source.disconnect()
        envelope.disconnect()
      }
    } catch {
      // Browsers can keep the audio context locked. Visual actions are still available.
    }
  }
  dispose() {
    if (this.audio) void this.audio.close().catch(() => {})
    this.audio = undefined
  }
}
