import { MathUtils } from 'three'
import type { ScenePerson } from './types.js'

/** A short-lived visual cue from a new, visible monitor step. Times are in seconds. */
export interface GestureCue extends Pick<ScenePerson, 'action' | 'stopped'> {
  glance?: number
  actionAge?: number
}

const ease = MathUtils.smootherstep
function pulse(time: number, start: number, crest: number, release: number, end: number) {
  return ease(time, start, crest) - ease(time, release, end)
}

const keys = [
  [0.19, 0.43, 0.64, 0.83, 1.12, 1.41, 1.72],
  [0.1, 0.31, 0.91, 1.27, 1.54, 1.78],
]
function strike(age: number, hand: number) {
  for (const beat of keys[hand]) {
    if (age >= beat - 0.067 && age < beat + 0.089) return pulse(age, beat - 0.067, beat, beat, beat + 0.089)
  }
  return 0
}

// Each joint starts from its in-flight angle, even on an interrupted turn.
// A small change in camera yaw can steer the gaze without replaying a greeting.
function turnChannels() {
  return { eyes: 0, head: 0, shoulders: 0, seat: 0, hand: 0, smile: 0, pause: 0 }
}
type Phase = ScenePerson['status']
export function gestures(slot: number) {
  const from = turnChannels()
  const face = turnChannels()
  const result = {
    face,
    glance: 0,
    nod: 0,
    blink: 0,
    wave: 0,
    report: 0,
    signalSide: 1,
    type: 0,
    read: 0,
    scan: 0,
    rest: 0,
    lookOut: 0,
    mouse: 0,
    left: 0,
    right: 0,
    active: false,
  }
  let side = 0,
    direction = 0,
    rest = 0,
    restFrom = 0,
    restTo = 0,
    glance = 0,
    hovering = false,
    disconnected = false,
    previous: Phase | undefined
  let visitAt = -Infinity,
    greetingAt = -Infinity,
    leftAt = -Infinity,
    glanceAt = -Infinity,
    signalAt = -Infinity,
    restAt = -Infinity,
    last = -Infinity
  return (time: number, phase: Phase, attending: number, still: boolean, cues?: GestureCue, rise = 0) => {
    const frozen = still || !!cues?.stopped
    // Don't leave a hand suspended halfway between lap and keyboard while
    // orbiting through the centreline. Hysteresis also avoids seat chatter.
    const amount = rise > 0 ? 0 : Math.min(1, Math.abs(attending))
    const next = amount > 0.32 ? Math.sign(attending) : amount < 0.12 ? 0 : side
    if (frozen || next !== side) {
      // Crossing the centreline or rapidly orbiting around the desk is
      // still one visit. Only a fresh arrival receives a nod.
      greetingAt = !frozen && next && !side && time - leftAt > 0.5 ? time : -Infinity
      if (side && !next) leftAt = time
      Object.assign(from, face)
      side = next
      direction = amount
      visitAt = frozen ? -Infinity : time
    }
    const dt = Math.max(0, time - last)
    direction = MathUtils.damp(direction, amount, 18, dt)
    last = time
    // Getting up takes less than half a second. Finish the turn in that
    // window rather than resetting the entire chair in one frame.
    const t = Math.max(time - visitAt, 1.04 * rise)
    const target = direction * side
    const follow = (
      key: keyof typeof face,
      a: number,
      b: number,
      outA: number,
      outB: number,
      end = target,
    ) => MathUtils.lerp(from[key], end, side ? ease(t, a, b) : ease(t, outA, outB))
    face.eyes = follow('eyes', 0, 0.12, 0, 0.18)
    face.head = follow('head', 0.06, 0.57, 0.07, 0.66)
    face.shoulders = follow('shoulders', 0.18, 0.83, 0.21, 0.81)
    face.seat = follow('seat', 0.33, 1.05, 0.28, 0.93)
    face.hand = follow('hand', 0.14, 0.79, 0.26, 1.04, side)
    face.smile = follow('smile', 0.37, 0.87, 0, 0.46, Math.abs(side))
    face.pause = follow('pause', 0, 0.12, 0.81, 1.04, Math.abs(side))
    const greeting = time - greetingAt
    result.nod =
      side && phase !== 'error'
        ? pulse(greeting, 1.08, 1.29, 1.29, 1.62) - 0.15 * pulse(greeting, 1.52, 1.59, 1.59, 1.7)
        : 0

    const hovered = !!cues?.glance
    if (hovered && !hovering && !side) {
      glanceAt = time
      glance = Math.sign(cues?.glance ?? 0)
    }
    if (frozen || side || rise > 0) glanceAt = -Infinity
    hovering = hovered
    const glanceAge = time - glanceAt
    result.glance = glance * pulse(glanceAge, 0, 0.135, 0.31, 0.66)

    // Initial snapshots, reconnects and reduced motion never replay a signal.
    const signalHand = phase === 'waiting' || phase === 'error'
    if (previous !== phase || frozen || rise > 0) {
      const pending = rise === 0 && (signalHand || phase === 'review')
      signalAt = previous && pending && !frozen && !disconnected ? time : -Infinity
      result.signalSide = side || Math.sign(face.hand) || 1
      previous = phase
    }
    disconnected = !!cues?.stopped
    const elapsed = time - signalAt
    const signal = pulse(elapsed, 0, 0.46, 0.88, 1.38)
    result.wave = signalHand ? signal : 0
    result.report = phase === 'review' ? signal : 0

    const age = cues?.actionAge ?? Infinity
    const focus = 1 - face.pause
    const relaxed = phase === 'idle' || phase === 'queued' || phase === 'review'
    if (frozen || restTo !== Number(relaxed)) {
      restFrom = rest
      restTo = Number(relaxed)
      restAt = frozen || !Number.isFinite(dt) ? -Infinity : time
    }
    rest = MathUtils.lerp(restFrom, restTo, ease(time - restAt, 0, 0.54))
    result.rest = rest * (1 - Math.abs(face.hand)) * (1 - rise)
    // Stagger the quiet window glances without keeping the renderer awake.
    const pause = (time + slot * 5.37) % (19.7 + 0.47 * slot)
    const look = relaxed && !hovered && !result.report ? pulse(pause, 6.1, 7.2, 8.4, 9.8) : 0
    result.lookOut = frozen ? 0 : MathUtils.damp(result.lookOut, look * result.rest * focus, 11, dt)
    const work =
      !!cues?.action && age >= 0 && age < 2 && phase === 'running' && !frozen && focus > 0 && rise === 0
    const typing = work && cues.action === 'change'
    result.type = typing ? pulse(age, 0, 0.17, 1.79, 2) * focus : 0
    const rhythm = age * (1 + 0.018 * (slot % 4))
    result.left = typing ? strike(rhythm, 0) * focus : 0
    result.right = typing ? strike(rhythm, 1) * focus : 0
    result.read = work && !typing ? pulse(age, 0, 0.43, 1.24, 1.94) * focus : 0
    result.scan = result.read * (pulse(age, 0, 0.26, 0.49, 0.92) - pulse(age, 0.53, 1, 1.26, 1.88))
    result.mouse = work && cues.action === 'check' ? pulse(age, 0.12, 0.53, 1.26, 1.83) * focus : 0

    const cycle = (time + slot * 2.43) % (11.45 + 0.17 * slot)
    const blink = Math.max(
      pulse(cycle, 2.18, 2.235, 2.24, 2.35),
      pulse(cycle, 5.26, 5.31, 5.32, 5.423),
      pulse(cycle, 9.45, 9.52, 9.53, 9.64),
    )
    result.blink = frozen ? 0 : t < 1.7 ? pulse(t, 0.14, 0.2, 0.205, 0.31) : blink
    result.active =
      !frozen &&
      (t < 1.05 ||
        greeting < 1.7 ||
        glanceAge < 0.66 ||
        elapsed < 1.38 ||
        time - restAt < 0.54 ||
        work ||
        result.blink > 0 ||
        (side !== 0 && Math.abs(direction - amount) > 0.001))
    return result
  }
}
