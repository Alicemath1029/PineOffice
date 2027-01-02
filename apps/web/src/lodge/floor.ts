import { Mesh, Vector3, WebGLRenderTarget, type WebGLRenderer, type Texture } from 'three'
import type { Room } from '../../../../packages/shared/room.js'
import type { ScenePerson } from '../scene/types.js'
import { occupied } from '../space.js'
import { Lens } from '../scene/camera.js'
import { portraitLayout } from '../scene/layout.js'
import type { OfficeSceneProps } from '../scene/types.js'
import { complete, prepareWorld } from '../scene/world.js'
import { lodgeLens } from './lens.js'
import type { Elevation } from './geometry.js'

type Orbit = NonNullable<NonNullable<OfficeSceneProps['orbitControl']>['current']>
export type RoomCamera = ReturnType<Orbit['getCamera']>

// Window dimensions control the crop only. The plan, furniture, stations,
// poses, sky and lights belong to the full device-sized project world.
export type FloorData = {
  id: string
  area?: number
  people: ScenePerson[]
  room: Room
  meeting: readonly string[]
}

export function createFloor(...args: Parameters<typeof prepareFloor>) {
  return complete(prepareFloor(...args))
}

export function* prepareFloor(
  data: FloorData,
  width: number,
  height: number,
  invalidate: () => void,
  returning?: WebGLRenderer,
) {
  const portrait = portraitLayout(data.people.length, width, height)
  const { world, release, retain, resumed } = yield* prepareWorld(
    data.id,
    data.people,
    data.room,
    portrait,
    invalidate,
    data.area,
    returning,
  )
  const { scene, plan, agents } = world
  // The fresh feed can replace an occupant while the room was idle.
  // Pose any new rig before the flight freezes it, without advancing time.
  if (resumed) world.animate(data.people, data.meeting, world.time, 0, false, performance.now())
  const lens = new Lens(plan)
  let meeting = data.meeting.length > 0
  let seats = occupied(data.people)
  lens.setOccupied(seats, meeting)
  let track = lodgeLens(plan, meeting, seats)
  const heads = data.people.map((p) => ({ id: p.id, x: 0, y: 0 }))
  const mark = new Vector3()
  let previous = 0
  let nextLighting = 0
  function resize(w: number, h: number) {
    lens.resize(w, h)
  }
  resize(width, height)
  function update(room: FloorData) {
    data = room
    world.refresh(room.people)
    const discussing = room.meeting.length > 0
    const next = occupied(room.people)
    if (meeting !== discussing || next.join() !== seats.join()) {
      seats = next
      meeting = discussing
      lens.setOccupied(seats, meeting)
      track = lodgeLens(plan, meeting, seats)
    }
  }
  let target: RoomCamera | undefined
  function aim(camera?: RoomCamera) {
    target = camera
    previous = 0
  }
  // Submit shaders first so the driver can compile while the next textures
  // are uploaded. This does not move the camera or advance a person's pose.
  function* warm(renderer: WebGLRenderer) {
    renderer.compile(scene, lens.overview())
    yield
    const maps = new Set<Texture>()
    scene.traverseVisible((node) => {
      if (!(node instanceof Mesh)) return
      for (const material of Array.isArray(node.material) ? node.material : [node.material])
        if (material.map) maps.add(material.map)
    })
    for (const map of maps) {
      renderer.initTexture(map)
      yield
    }
  }
  // Compile the linear-colour variant used by indoor indirect lighting.
  // A tiny temporary target selects the right shader without drawing a frame.
  function warmIndoor(renderer: WebGLRenderer) {
    if (!renderer.extensions.has('EXT_color_buffer_float') || renderer.capabilities.maxSamples < 2) return
    const target = new WebGLRenderTarget(1, 1)
    const previous = renderer.getRenderTarget()
    try {
      renderer.setRenderTarget(target)
      renderer.compile(scene, lens.overview())
    } finally {
      renderer.setRenderTarget(previous)
      target.dispose()
    }
  }
  function draw(
    renderer: WebGLRenderer,
    now: number,
    w: number,
    h: number,
    travel: number,
    moving: boolean,
    reduced: boolean,
    portal?: Elevation,
  ) {
    const camera = track.frame(
      w,
      h,
      travel,
      target?.camera ?? lens.overview(),
      target?.distance ?? lens.focusDistance,
      portal,
    )
    let animated = false
    if (!moving) {
      if (now >= nextLighting) {
        world.syncTime()
        nextLighting = now + 60000
      }
      const dt = previous && !reduced ? Math.min(0.2, (now - previous) / 1000) : 0
      previous = now
      animated = world.animate(data.people, data.meeting, world.time + dt, dt, reduced, now)
    }
    if (world.cutaway(camera, true, 1)) renderer.shadowMap.needsUpdate = true
    world.prepare(renderer, 768)
    renderer.render(scene, camera)
    if (!moving) {
      for (const [i, actor] of agents.entries()) {
        const { x, z } = actor.position
        mark.set(x, 1.68 + actor.pose.rise * 0.4, z).project(camera)
        heads[i].id = data.people[i].id
        heads[i].x = (1 + mark.x) / 2
        heads[i].y = (1 - mark.y) / 2
      }
    }
    return animated
  }
  return {
    id: scene.uuid,
    resumed,
    retain,
    update,
    warm,
    warmIndoor,
    draw,
    resize,
    aim,
    anchors: () => heads,
    dispose: release,
  }
}
