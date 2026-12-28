import * as T from 'three'
import type { OfficeSceneProps } from './types.js'
import { layout, localToWorld } from './layout.js'
import { Lens, walk } from './camera.js'
import { picking, controls } from './controls.js'
import { canvas as paintCanvas, disposeTree } from './shapes.js'
import { scenery } from './scenery.js'
import { station } from './station.js'
import { Effects } from './props.js'
import { defaultRoom, type Room } from '../../../../packages/shared/room.js'
import { motion } from './motion.js'
import { weather, daylightMix } from './weather.js'

function daylight(scene: T.Scene, depth: number, decor: Room) {
  const backdrop = new T.CanvasTexture(paintCanvas(256, 256))
  backdrop.colorSpace = T.SRGBColorSpace
  scene.background = backdrop
  scene.fog = new T.Fog(0xf4efdb, 20, 44)
  const hemi = new T.HemisphereLight(0xfff8ef, 0xffe5d1, 1.88)
  const sun = new T.DirectionalLight(0xffecbe, 2.27)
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
  sun.shadow.normalBias = 0.011
  sun.shadow.bias = -0.00016
  sun.shadow.radius = 3
  const fill = new T.DirectionalLight(0xe0f5ff, 1.21)
  fill.position.set(2.5, 4.5, 6)
  const ambient = new T.PointLight(0xffbd76, 0, 9, 1.42)
  ambient.position.set(0.45, 3.13, depth * 0.5 + 0.31)
  scene.add(hemi, sun, sun.target, fill, ambient)

  // Keep the same lights and shadow camera at dusk and dawn. Interpolate in
  // linear space using exactly the weights that colour the window panorama.
  const temp = new T.Color()
  const color = new T.Color()
  const sky = (backdrop.image as HTMLCanvasElement).getContext('2d')!
  return ({ day, dawn, sunset, night }: ReturnType<typeof daylightMix>) => {
    const blend = (a: number, b: number, c: number, d: number) => {
      color.set(a).multiplyScalar(day)
      color.add(temp.set(b).multiplyScalar(dawn))
      color.add(temp.set(c).multiplyScalar(sunset))
      return color.add(temp.set(d).multiplyScalar(night))
    }
    const halo = sky.createRadialGradient(128, 118, 0, 128, 118, 195)
    halo.addColorStop(0, blend(0xf1f2d9, 0xffebd7, 0xfff3cb, 0x5f7591).getStyle())
    halo.addColorStop(1, blend(0xa7c9c0, 0xbbc9db, 0xdfad99, 0x243447).getStyle())
    sky.fillStyle = halo
    sky.fillRect(0, 0, 256, 256)
    backdrop.needsUpdate = true
    hemi.color.copy(blend(0xfff8ef, 0xffe0ce, 0xf9d2ae, 0xaec3ff))
    hemi.groundColor.copy(blend(0xffe5d1, 0xffd5c1, 0xffe5d1, 0xfead80))
    hemi.intensity = 1.88 * day + 1.56 * dawn + 1.57 * sunset + 1.22 * night
    sun.position.set(-5 + night, 5.6 * day + 4.15 * dawn + 3.85 * sunset + 6.7 * night, -7 + 3.5 * night)
    sun.color.copy(blend(0xffecbe, 0xffc99d, 0xffb875, 0xa6bcff))
    sun.intensity = 2.27 * day + 2.2 * dawn + 2.57 * sunset + 0.8 * night
    fill.color.copy(blend(0xe0f5ff, 0xffe5e0, 0xffdfd2, 0xffcf94))
    fill.intensity = 1.21 + 0.27 * night
    ambient.intensity = 9 * night
    if (decor.weather !== 'clear') {
      sun.intensity *= decor.weather === 'rain' ? 0.39 : 0.65
      hemi.color.lerp(temp.set(0xcde4ff), 0.38)
      fill.intensity *= 1.11
    }
  }
}

// Only reposition anchored HTML controls when projection, labels or viewport change.
function labels(host: HTMLElement) {
  const anchor = new T.Vector3()
  const entries = new Map<string, HTMLElement>()
  const scan = () => {
    entries.clear()
    host
      .querySelectorAll<HTMLElement>('[data-seat-id]')
      .forEach((el) => entries.set(el.dataset.seatId!, el))
  }
  scan()
  function hide() {
    for (const element of entries.values()) element.style.visibility = 'hidden'
  }
  function place(
    id: string,
    camera: T.Camera,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    edge = 0,
  ) {
    const el = entries.get(id)
    if (!el) return
    anchor.set(x, y, z).project(camera)
    const px = ((1 + anchor.x) * width) / 2 + edge,
      py = ((1 - anchor.y) * height) / 2
    const margin = Math.min(62, width * 0.113) * (edge ? 2 : 1)
    const align = edge < 0 ? 'left' : edge > 0 ? 'right' : ''
    if (el.dataset.edge !== align) el.dataset.edge = align
    const visible =
      anchor.z >= -1 && anchor.z < 1 && px >= margin && px <= width - margin && py > 43 && py < height - 12
    el.style.visibility = visible ? 'visible' : 'hidden'
    if (visible) {
      el.style.left = Math.round(px) + 'px'
      el.style.top = Math.round(py) + 'px'
    }
  }
  return { scan, hide, place }
}

export function engine(
  canvas: HTMLCanvasElement,
  joystick: HTMLDivElement,
  initial: OfficeSceneProps,
  portrait: boolean,
) {
  let settings = initial
  const host = canvas.parentElement!
  const decor = initial.room ?? defaultRoom()
  const plan = layout(initial.people.length, portrait, decor)
  const agents = motion(plan)
  const lens = new Lens(plan)
  const context = canvas.getContext('webgl2', {
    antialias: true,
    alpha: false,
    powerPreference: 'low-power',
  })
  if (!context) throw Error('无法启动 WebGL 2')
  const renderer = new T.WebGLRenderer({
    canvas,
    context,
    antialias: true,
    alpha: false,
    powerPreference: 'low-power',
  })
  // Cache the sun pass. Furniture and pose changes share the same soft contact shadows.
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  renderer.shadowMap.needsUpdate = true
  const scene = new T.Scene()
  const illuminate = daylight(scene, 3.35 * (plan.rows - 1), decor)
  const { walls, backWall, cutaway, updateSky } = scenery(scene, plan, decor)
  let lightMix = daylightMix(decor)
  illuminate(lightMix)
  updateSky(lightMix)
  const precipitation = weather(backWall, plan, decor)
  const overlay = labels(host)
  const effects = new Effects()
  const stations = initial.people.map((p, i) => station(scene, plan.seats[i], i, invalidate, p))
  const choose = picking(stations, walls)
  const facing = new T.Vector3()
  let camera: T.Camera = lens.ortho
  let width = 0,
    height = 0,
    light = false
  let dirty = true,
    raf = 0,
    disposed = false,
    failed = false,
    visible = true
  let t = 0,
    then = 0,
    slow = 0
  let reaction = initial.reaction?.nonce
  let hovered = -1,
    settle = 0,
    approach = 0
  function focus(index: number) {
    if (hovered === index) return
    hovered = index
    settle = t + 0.66
    canvas.style.cursor = hovered >= 0 ? 'pointer' : ''
    invalidate()
  }
  function schedule() {
    if (!disposed && !failed && !raf && !document.hidden && visible) raf = requestAnimationFrame(frame)
  }
  function invalidate() {
    dirty = true
    schedule()
  }
  function fail() {
    if (disposed || failed) return
    failed = true
    overlay.hide()
    settings.onFallback()
  }
  function resize() {
    width = canvas.clientWidth
    height = canvas.clientHeight
    if (width < 1 || height < 1) return
    const density = Math.min(
      devicePixelRatio || 1,
      light ? 1 : 1.65,
      Math.sqrt((light ? 960000 : 2400000) / (width * height)),
    )
    renderer.setDrawingBufferSize(width, height, density)
    lens.resize(width, height)
    invalidate()
  }
  const zoomControl = initial.zoomControl
  let lastZoom = 0,
    lastOrbit = false
  const allowOrbit = () => !settings.paused && settings.view !== 'walk' && !disposed && !failed
  function rotate(radians: number) {
    if (!allowOrbit()) return
    input.reset()
    if (settings.view === 'desk') lens.rotateDesk(radians)
    else lens.rotate(radians)
    invalidate()
  }
  function resetView() {
    if (!allowOrbit()) return
    input.reset()
    if (settings.view === 'desk') lens.resetDesk()
    else lens.resetView()
    invalidate()
  }
  const adjust = (action: 'in' | 'out' | 'fit') => {
    if (!allowOrbit()) return
    if (action === 'fit') return resetView()
    const value = lens.ortho.zoom
    const next = value + (action === 'in' ? 0.2 : -0.2)
    if (settings.view === 'desk') lens.deskZoom += action === 'in' ? 0.15 : -0.15
    else lens.zoom(next / value)
    invalidate()
  }
  if (zoomControl) zoomControl.current = adjust
  const input = controls(canvas, joystick, {
    settings: () => settings,
    lens,
    invalidate,
    hover: (x, y) => {
      if (failed || !width || !height || x === undefined || y === undefined) return focus(-1)
      const match = choose(camera, settings.view, x, y)
      focus(match?.index ?? -1)
    },
    pick: (x, y, keyboard) => {
      if (failed || !width || !height) return
      const match = choose(camera, settings.view, x, y, keyboard)
      if (match) settings.onPick(settings.people[match.index].id, match.kind, match.defectId)
    },
  })
  function refresh(next: OfficeSceneProps) {
    if (next.people.length !== stations.length) return
    if (next.view !== settings.view || next.paused !== settings.paused) input.reset()
    if (next.view !== settings.view) lastZoom = 0
    if (next.view === 'desk' && (settings.view !== 'desk' || settings.selectedId !== next.selectedId)) {
      lens.resetDesk()
      approach = next.reducedMotion ? 0 : 0.31
    }
    if (next.view !== 'desk' || next.reducedMotion || next.paused) approach = 0
    settings = next
    overlay.scan()
    stations.forEach((desk, i) => {
      const p = next.people[i]
      desk.display.update(p)
      desk.objects.showDefects(p.defects, p.bug)
    })
    const r = next.reaction
    if (r && r.nonce !== reaction) {
      reaction = r.nonce
      const index = next.people.findIndex((p) => p.id === r.id)
      if (index >= 0) {
        if (r.kind === 'coffee' && !next.reducedMotion) agents[index].breakTime()
        else stations[index].objects.trigger(r.kind, t)
        if (!next.muted) effects.play(r.kind)
      }
    }
    invalidate()
  }
  function render(now: number) {
    if (!width || !height) return
    const elapsed = then ? (now - then) / 1000 : 0
    then = now
    const { people, view, selectedId, paused, reducedMotion } = settings
    const still = paused || reducedMotion
    if (!paused) t += Math.min(0.098, elapsed)
    const driving = view === 'walk' && !paused && walk(plan, lens.pose, input.keys, input.stick, elapsed)
    const chosen = people.findIndex((p) => p.id === selectedId)
    const desk = view === 'desk' && chosen >= 0
    const wide = !desk && view !== 'walk'
    const aligning = wide && !paused && lens.advanceAlignment(Math.min(0.04, elapsed), reducedMotion)
    if (dirty || driving || approach > 0 || aligning) {
      approach = Math.max(0, approach - Math.min(0.045, elapsed))
      camera = wide
        ? lens.overview()
        : desk
          ? lens.desk(plan.seats[chosen], (approach / 0.31) ** 3)
          : lens.firstPerson()
      if (cutaway(camera, wide)) renderer.shadowMap.needsUpdate = true
      // A steep view projects the last row under the usual bottom toolbar.
      canvas.toggleAttribute('data-overhead', wide && -camera.rotation.x > 0.94)
      if (wide || desk) {
        const orbit = desk ? lens.deskChanged() : lens.hasOrbit()
        if (orbit !== lastOrbit) settings.onOrbitChange?.(orbit)
        lastOrbit = orbit
        camera.getWorldDirection(facing)
        facing.y = 0
        facing.normalize()
      }
      const percent = Math.round((wide ? lens.ortho.zoom : desk ? lens.deskZoom : 0) * 100)
      if (lastZoom !== percent) {
        if (wide || desk) settings.onZoom?.(percent)
        lastZoom = percent
      }
      if (desk) overlay.hide()
      else
        stations.forEach(({ seat }, i) => {
          // Seen side-on, rows project into columns. Place names beside the
          // chairs, clear of the other desks and the camera toolbar.
          if (wide && Math.abs(facing.x) > 0.95 && plan.columns > 1) {
            const gap = (0.7 * width * lens.ortho.zoom) / (lens.ortho.right - lens.ortho.left)
            overlay.place(
              people[i].id,
              camera,
              seat.x,
              1.26,
              seat.z,
              width,
              height,
              Math.sign(facing.x) * gap,
            )
            return
          }
          const anchor = localToWorld(seat, 0, -0.421)
          // Keep labels above heads even when the back of each monitor faces us.
          const side = wide ? 1 - Math.max(0, -facing.z) : 0
          if (wide) {
            anchor.x = T.MathUtils.lerp(anchor.x, seat.x, side) + facing.x * 0.421
            anchor.z = T.MathUtils.lerp(anchor.z, seat.z, side) + Math.max(0, facing.z) * 0.421
          }
          overlay.place(people[i].id, camera, anchor.x, 2.075 - side * 0.263, anchor.z, width, height)
        })
    }
    dirty = false
    let animated = precipitation(reducedMotion ? 0 : t, still)
    stations.forEach(({ seat, person, objects }, index) => {
      const state = people[index]
      const agent = agents[index]
      const wasAway = agent.pose.rise > 0
      const moving = agent.advance(
        t,
        paused ? 0 : Math.min(0.098, elapsed),
        !!settings.meeting?.includes(state.id),
        reducedMotion,
      )
      const away = agent.pose.rise > 0
      if (away || wasAway) {
        person.group.position.set(agent.local.x, 0, agent.local.z)
        person.group.rotation.y = agent.local.yaw
        if (!desk) overlay.place(state.id, camera, agent.position.x, 2.075, agent.position.z, width, height)
      }
      if (away !== wasAway) {
        person.shadow(away)
        renderer.shadowMap.needsUpdate = true
      }
      const dx = camera.position.x - seat.x,
        dz = camera.position.z - seat.z
      const near = view === 'walk' && Math.hypot(dx, dz) < 2.09
      const lateral = dx * Math.cos(seat.yaw) - dz * Math.sin(seat.yaw)
      const direction = desk
        ? T.MathUtils.clamp(lateral / 0.72, -1, 1) *
          T.MathUtils.clamp((1 + dz / Math.max(0.001, Math.hypot(dx, dz))) * 0.82, 0, 1)
        : Math.sign(lateral) || 1
      const attending = (desk && chosen === index) || near || (wide && hovered === index)
      const attention =
        attending ||
        state.status === 'waiting' ||
        state.status === 'review' ||
        (wide && hovered < 0 && index === Math.floor(people.length / 2) && state.status === 'idle')
      const move = objects.update(t, still, index)
      const active =
        moving ||
        move.active ||
        attending ||
        t < settle ||
        state.status === 'waiting' ||
        state.status === 'running'
      const idle = still || !active || (light && view === 'walk' && Math.hypot(dx, dz) > 4.2)
      person.update(t, state.status, attention ? direction : 0, idle, move.bounce, agent.pose)
      animated ||= !still && (!idle || move.active || moving)
    })
    renderer.render(scene, camera)
    if (!light && (animated || driving)) {
      slow = elapsed > 0.041 && elapsed < 0.35 ? slow + 1 : Math.max(0, slow - 1)
      if (slow >= 14) {
        light = true
        renderer.shadowMap.enabled = false
        resize()
      }
    }
    if (!paused && (animated || driving || approach > 0 || aligning)) schedule()
  }
  function frame(now: number) {
    raf = 0
    if (disposed || failed || !visible || document.hidden) return
    try {
      render(now)
    } catch {
      fail()
    }
  }
  function syncTime() {
    if (disposed || failed || document.hidden || decor.time !== 'local') return
    const mix = daylightMix(decor)
    if (
      mix.day === lightMix.day &&
      mix.night === lightMix.night &&
      mix.dawn === lightMix.dawn &&
      mix.sunset === lightMix.sunset
    )
      return
    lightMix = mix
    updateSky(mix)
    illuminate(mix)
    renderer.shadowMap.needsUpdate = true
    invalidate()
  }
  const clock = decor.time === 'local' ? window.setInterval(syncTime, 60000) : undefined
  window.addEventListener('focus', syncTime)
  document.addEventListener('visibilitychange', syncTime)
  const sizeObserver = new ResizeObserver(resize)
  const viewObserver = new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1].isIntersecting
    if (visible) invalidate()
    else input.reset()
  })
  sizeObserver.observe(canvas)
  viewObserver.observe(canvas)
  window.addEventListener('resize', resize)
  document.addEventListener('visibilitychange', invalidate)
  canvas.addEventListener('webglcontextlost', fail)
  resize()
  refresh(initial)
  return {
    refresh,
    rotate,
    align() {
      if (!allowOrbit()) return
      input.reset()
      lens.align(true)
      invalidate()
    },
    resetView,
    hasOrbit: () => (settings.view === 'desk' ? lens.deskChanged() : lens.hasOrbit()),
    dispose() {
      disposed = true
      if (zoomControl?.current === adjust) zoomControl.current = null
      overlay.hide()
      if (raf) cancelAnimationFrame(raf)
      input.dispose()
      sizeObserver.disconnect()
      viewObserver.disconnect()
      window.clearInterval(clock)
      window.removeEventListener('focus', syncTime)
      document.removeEventListener('visibilitychange', syncTime)
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', invalidate)
      canvas.removeEventListener('webglcontextlost', fail)
      stations.forEach((s) => s.display.dispose())
      effects.dispose()
      if (scene.background instanceof T.Texture) scene.background.dispose()
      disposeTree(scene)
      renderer.resetState()
      renderer.dispose()
    },
  }
}
