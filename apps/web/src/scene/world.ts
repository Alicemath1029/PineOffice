import * as T from 'three'
import type { Room } from '../../../../packages/shared/room.js'
import { interiorView } from './framing.js'
import { layout, localToWorld, type Plan } from './layout.js'
import { motion } from './motion.js'
import { scenery } from './scenery.js'
import { canvas as paintCanvas, disposeTree } from './shapes.js'
import { station } from './station.js'
import type { ScenePerson } from './types.js'
import { weather, daylightMix } from './weather.js'
import { parkWorld, resumeWorld, type WorldEntry } from './standby.js'

function daylight(scene: T.Scene, plan: Plan, decor: Room) {
  const depth = 3.35 * (plan.rows - 1)
  const desks = plan.studio ? plan.seats : []
  const backdrop = new T.CanvasTexture(paintCanvas(256, 256))
  backdrop.colorSpace = T.SRGBColorSpace
  scene.background = backdrop
  // Start beyond the back wall, including the longer portrait lens.
  const horizon = Math.max(29, interiorView(plan).distance + depth / 2 - plan.back + 0.5)
  scene.fog = new T.Fog(0xf4efdb, horizon, horizon + 24)
  const hemi = new T.HemisphereLight(0xf6f9ff, 0xe6d9ca, 1.62)
  const sun = new T.DirectionalLight(0xffedd5, 2.12)
  sun.position.set(-5, 5.6, -7)
  sun.target.position.set(0, 0, depth / 2)
  sun.castShadow = true
  const range = Math.max(6.9, 4.95 + depth / 2)
  Object.assign(sun.shadow.camera, {
    left: -range,
    right: range,
    bottom: -range,
    top: range,
    near: 0.24,
    far: 25 + depth,
  })
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.normalBias = 0.009
  sun.shadow.bias = -0.00006
  sun.shadow.radius = 4
  const fill = new T.DirectionalLight(0xe0f5ff, 1.05)
  fill.position.set(2.5, 4.5, 6)
  const ambient = new T.PointLight(0xffd5a5, 0, 9, 1.42)
  ambient.position.set(0.45, 3.13, depth * 0.5 + 0.31)
  scene.add(hemi, sun, sun.target, fill, ambient)
  // Three close, short-range sources for the lake studio. The small reading
  // desk gets reflected light. Other layouts use the ceiling light.
  const taskLights = desks.map((seat, i) => {
    const target = localToWorld(seat, i === 2 ? -0.33 : 0.77, -0.703)
    const lamp = new T.PointLight(0xffb567, 0, 2.25, 1.69)
    lamp.position.set(target.x, 1.544, target.z)
    scene.add(lamp)
    return lamp
  })

  // Keep the same lights and shadow camera at dusk and dawn. Interpolate in
  // linear space using exactly the weights that colour the window panorama.
  const temp = new T.Color()
  const color = new T.Color()
  const sky = (backdrop.image as HTMLCanvasElement).getContext('2d')!
  const illuminate = ({ day, dawn, sunset, night }: ReturnType<typeof daylightMix>) => {
    const blend = (a: number, b: number, c: number, d: number) => {
      color.set(a).multiplyScalar(day)
      color.add(temp.set(b).multiplyScalar(dawn))
      color.add(temp.set(c).multiplyScalar(sunset))
      return color.add(temp.set(d).multiplyScalar(night))
    }
    const halo = sky.createRadialGradient(128, 118, 0, 128, 118, 195)
    halo.addColorStop(0, blend(0xf4f4ef, 0xffebd7, 0xfff3cb, 0x5f7591).getStyle())
    halo.addColorStop(1, blend(0xb7c6cb, 0xbbc9db, 0xdfad99, 0x182435).getStyle())
    sky.fillStyle = halo
    sky.fillRect(0, 0, 256, 256)
    backdrop.needsUpdate = true
    hemi.color.copy(blend(0xfff8ef, 0xffe7dd, 0xffdfce, 0x8da8e0))
    hemi.groundColor.copy(blend(0xc0c6c6, 0xffd5c1, 0xd9a398, 0x677396))
    hemi.intensity = 1.46 * day + 1.46 * dawn + 1.47 * sunset + 0.82 * night
    sun.position.set(-5 + night, 5.6 * day + 4.15 * dawn + 3.85 * sunset + 6.7 * night, -7 + 3.5 * night)
    sun.color.copy(blend(0xffdaa1, 0xffc99d, 0xffae65, 0x91affe))
    sun.intensity = 3.12 * day + 2.72 * dawn + 3.22 * sunset + 0.86 * night
    fill.color.copy(blend(0xe6f2ff, 0xffe5e0, 0xffdfbc, 0x9db9f5))
    fill.intensity = 0.91 - 0.32 * night
    ambient.intensity = (taskLights.length ? 0.62 : 5.5) * night
    taskLights.forEach((lamp, i) => {
      lamp.intensity = (i === 2 ? 1.86 : 3.79) * night + 0.46 * sunset
    })
    if (decor.weather !== 'clear') {
      sun.intensity *= decor.weather === 'rain' ? 0.39 : 0.65
      hemi.color.lerp(temp.set(0xcde4ff), 0.38)
      fill.intensity *= 1.11
    }
  }
  return { illuminate, sun }
}
// Rooms own their meshes and motion. Each view supplies a camera, renderer
// and invalidation callback for as long as it is looking into the room.
function* createWorld(initial: ScenePerson[], decor: Room, portrait: boolean, notify: () => void) {
  const plan = layout(initial.length, portrait, decor)
  const scene = new T.Scene()
  // Agent paths reserve future desk clearances. Visitors can walk through
  // unused positions while no desk is there.
  const walkPlan = { ...plan }
  const agents = motion(plan)
  const { illuminate, sun } = daylight(scene, plan, decor)
  const { walls, backWall, cutaway: trim, updateSky } = yield* scenery(scene, plan, decor)
  const precipitation = weather(backWall, plan, decor)
  // Synchronous screen paint is already followed by a frame in both hosts.
  // Only an image that arrives later needs to wake the current view.
  let refreshing = false
  const onScreen = () => {
    if (!refreshing) notify()
  }
  // Empty anchor coordinates need neither a character rig nor a monitor texture.
  function makeStation(p: ScenePerson, i: number) {
    return p.vacancy === 'hidden' ? undefined : station(scene, plan.seats[i], i, onScreen, p)
  }
  const stations: ReturnType<typeof makeStation>[] = []
  for (const [index, person] of initial.entries()) {
    yield
    stations.push(makeStation(person, index))
  }
  const received = stations.map(() => -Infinity)
  let previous = initial
  let layoutChanged = true
  let stationRevision = 0
  let time = 0
  let lighting = decor.time
  let lightMix: ReturnType<typeof daylightMix> | undefined
  let shadowDirty = true
  let shadowOwner: T.WebGLRenderer | undefined

  function syncTime(next = lighting) {
    lighting = next
    const current = daylightMix({ ...decor, time: lighting })
    if (
      lightMix &&
      current.day === lightMix.day &&
      current.night === lightMix.night &&
      current.dawn === lightMix.dawn &&
      current.sunset === lightMix.sunset
    )
      return false
    lightMix = current
    updateSky(current)
    illuminate(current)
    shadowDirty = true
    return true
  }
  function cutaway(camera: T.Camera, overview: boolean, mix: number) {
    const changed = trim(camera, overview, mix)
    if (changed) shadowDirty = true
    return changed
  }
  // WebGLRenderer.dispose releases textures and geometry, but each material
  // retains a listener closing over the renderer. Release its shader programs
  // as the canvas goes away. The material, geometry and pose stay in the room.
  function detach() {
    if (!shadowOwner) return
    scene.traverse((node) => {
      if (node instanceof T.Mesh || node instanceof T.Points || node instanceof T.LineSegments) {
        if (Array.isArray(node.material)) node.material.forEach((m) => m.dispose())
        else node.material.dispose()
      }
    })
    sun.shadow.dispose()
    sun.shadow.map = null
    shadowOwner = undefined
  }
  function prepare(renderer: T.WebGLRenderer, size = 2048) {
    const shadow = sun.shadow
    // A WebGL depth attachment belongs to the context that rendered it.
    if (shadowOwner !== renderer) {
      shadow.dispose()
      shadow.map = null
      shadowOwner = renderer
      shadowDirty = true
    }
    if (!renderer.shadowMap.enabled) return
    if (shadow.mapSize.x !== size) {
      shadow.mapSize.set(size, size)
      shadowDirty = true
    }
    if (shadowDirty) renderer.shadowMap.needsUpdate = true
    shadowDirty = false
  }
  function stopActions() {
    received.fill(-Infinity)
  }
  function refresh(people: ScenePerson[], lighting?: Room['time'], suspended = false, arriving = false) {
    syncTime(lighting)
    refreshing = true
    try {
      stations.forEach((desk, i) => {
        const p = people[i]
        const old = previous[i]
        const changed = p.id !== old.id
        if (old.vacancy !== p.vacancy) layoutChanged = true
        if (
          changed ||
          old.vacancy !== p.vacancy ||
          p.seatKey !== old.seatKey ||
          JSON.stringify(p.appearance) !== JSON.stringify(old.appearance)
        ) {
          if (desk) {
            desk.display.dispose()
            desk.group.removeFromParent()
            disposeTree(desk.group)
          }
          desk = stations[i] = makeStation(p, i)
          if (changed) {
            agents[i].reset()
            if (arriving && !suspended && !p.vacancy && !p.stopped) agents[i].arrive()
          }
          desk?.person.shadow(agents[i].pose.rise > 0)
          received[i] = -Infinity
          stationRevision++
          shadowDirty = true
        }
        if (!desk) return
        desk.person.group.visible = !p.vacancy
        if (p.vacancy) {
          // Empty desks never run the pose loop. Initialise interactive props
          // once so no hammer, net or hand shadow appears on the shared desk.
          desk.objects.update(time, true, i)
          desk.finish(false, true)
        }
        if (suspended || p.stopped || !p.action || !p.actionAt || p.runId !== old.runId)
          received[i] = -Infinity
        else if (p.actionAt !== old.actionAt) received[i] = performance.now()
        desk.display.update(p)
        desk.objects.showDefects(p.defects, p.bug)
      })
      if (layoutChanged) {
        layoutChanged = false
        walkPlan.obstacles = plan.obstacles.filter(
          (box) => box.station === undefined || !!stations[box.station],
        )
      }
      previous = people
    } finally {
      refreshing = false
    }
  }

  // Advance paths before the desk camera follows a visitor. Then update
  // joints once, after the camera has established the direction of gaze.
  function advance(
    people: ScenePerson[],
    meeting: readonly string[] | undefined,
    t: number,
    elapsed: number,
    reduced: boolean,
    paused = false,
  ) {
    time = t
    let animated = precipitation(reduced ? 0 : t, reduced || paused)
    let returned = false
    agents.forEach((agent, index) => {
      const state = people[index]
      const desk = stations[index]
      if (!desk || state.vacancy) return
      const wasAway = agent.pose.rise > 0
      const moving = agent.advance(
        t,
        paused ? 0 : Math.min(0.098, elapsed),
        !!meeting?.includes(state.id),
        reduced || !!state.stopped,
      )
      animated ||= !reduced && !paused && moving
      const away = agent.pose.rise > 0
      if (wasAway !== away) {
        desk.person.shadow(away)
        shadowDirty = true
        if (!away) returned = true
      }
      if (wasAway || away) {
        const { group } = desk.person
        group.position.set(agent.local.x, 0, agent.local.z)
        group.rotation.y = agent.local.yaw
      }
    })
    return { animated, returned }
  }
  function pose(
    index: number,
    state: ScenePerson,
    still: boolean,
    now: number,
    attention = 0,
    glance?: number,
    light = false,
    quiet = still,
  ) {
    const desk = stations[index]
    if (!desk || state.vacancy) return false
    const { person, objects, finish } = desk
    const agent = agents[index]
    const move = objects.update(time, still || !!state.stopped, index)
    const acting = person.update(time, state.status, attention, quiet, move.bounce, agent.pose, {
      glance,
      action: state.action,
      actionAge: (now - received[index]) / 1000,
      stopped: state.stopped,
    })
    finish(light, agent.pose.rise > 0)
    return !still && (acting || move.active)
  }
  function animate(
    people: ScenePerson[],
    meeting: readonly string[] | undefined,
    t: number,
    elapsed: number,
    reduced: boolean,
    now: number,
  ) {
    let { animated } = advance(people, meeting, t, elapsed, reduced)
    people.forEach((p, i) => {
      if (pose(i, p, reduced, now)) animated = true
    })
    return animated
  }
  // Neighbouring floors may first become visible during the outbound
  // camera flight. Initialise their monitors and rig before movement stops.
  refresh(initial)
  animate(initial, undefined, 0, 0, false, 0)
  return {
    scene,
    plan,
    walkPlan,
    get stationRevision() {
      return stationRevision
    },
    agents,
    stations,
    walls,
    precipitation,
    cutaway,
    prepare,
    detach,
    syncTime,
    refresh,
    stopActions,
    advance,
    pose,
    animate,
    get time() {
      return time
    },
    set time(value: number) {
      time = value
    },
    dispose() {
      stations.forEach((s) => s?.display.dispose())
      if (scene.background instanceof T.Texture) scene.background.dispose()
      disposeTree(scene)
    },
  }
}
// The room already on screen is acquired synchronously. Neighbouring
// rooms can spread the very same construction work over animation frames.
type Completed<T> = T extends Generator<void, infer R> ? R : never
export type World = Completed<ReturnType<typeof createWorld>>
export function complete<T>(work: Generator<void, T>): T {
  let step = work.next()
  while (!step.done) step = work.next()
  return step.value
}
// A room exists only while an indoor view, visible floor or in-progress
// transfer owns it. A flight carries a reference across the Studio remount.
const rooms = new Map<string, WorldEntry>()
export function worldKey(
  workspaceId: string | undefined,
  people: ScenePerson[],
  decor: Room,
  portrait: boolean,
  area?: number,
) {
  if (area !== undefined) return JSON.stringify([workspaceId, portrait, decor, area, people.length])
  return JSON.stringify([workspaceId, portrait, decor, people.map((p) => [p.id, p.seatKey, p.appearance])])
}

export function acquireWorld(...args: Parameters<typeof prepareWorld>) {
  return complete(prepareWorld(...args))
}

export function* prepareWorld(
  workspaceId: string | undefined,
  people: ScenePerson[],
  decor: Room,
  portrait: boolean,
  invalidate: () => void,
  area?: number,
  returning?: T.WebGLRenderer,
) {
  const key = worldKey(workspaceId, people, decor, portrait, area)
  let entry = workspaceId ? rooms.get(key) : undefined
  const rested = !entry && returning && workspaceId ? resumeWorld(returning, key) : undefined
  if (rested) {
    // A dynamic area's key deliberately excludes membership and task data.
    // Reconcile the fresh roster before its first visible frame.
    try {
      rested.world.refresh(people, decor.time, true)
    } catch (error) {
      rested.world.dispose()
      throw error
    }
    entry = rested
    rooms.set(key, entry)
  }
  if (!entry) {
    const subscribers = new Set<() => void>()
    const world = yield* createWorld(people, decor, portrait, () => subscribers.forEach((fn) => fn()))
    // An indoor resize can have finished the same room between two steps.
    // Never replace a live world or publish a partially built one.
    const live = workspaceId ? rooms.get(key) : undefined
    if (live) {
      world.dispose()
      entry = live
    } else {
      entry = { world, subscribers }
      if (workspaceId) rooms.set(key, entry)
    }
  }
  const current = entry
  function subscribe(notify: () => void, view: boolean) {
    const listener = () => notify()
    current.subscribers.add(listener)
    return (keepRenderer = false, standby?: T.WebGLRenderer) => {
      if (!current.subscribers.delete(listener)) return
      if (!current.subscribers.size) {
        if (rooms.get(key) === current) rooms.delete(key)
        if (standby && workspaceId && parkWorld(standby, key, current)) return
        current.world.dispose()
      } else if (view && !keepRenderer) current.world.detach()
    }
  }
  return {
    world: current.world,
    resumed: !!rested,
    release: subscribe(invalidate, true),
    retain: () => subscribe(() => {}, false),
  }
}
