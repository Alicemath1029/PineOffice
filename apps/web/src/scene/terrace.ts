import * as T from 'three'
import { canvas, staticTexture, texture } from './shapes.js'
import type { roomEnvelope } from './framing.js'
import type { Daylight } from './weather.js'

// The interior floor is y=0. The timber threshold steps straight down
// onto paving. Neither the paving nor its shadows affect picking or fit.
export function terrace(scene: T.Scene, shell: ReturnType<typeof roomEnvelope>) {
  const width = 2 * shell.halfWidth,
    depth = shell.front - shell.back
  const centerZ = (shell.front + shell.back) / 2
  const span = Math.max(32, Math.hypot(width, depth) + 14)
  const paving = () =>
    canvas(1536, 1536, (g, w) => {
      let seed = 7169
      const random = () => (seed = (16807 * seed) % 2147483647) / 2147483647
      const unit = w / span
      g.translate(w / 2, w / 2)
      g.scale(unit, unit)
      const r = span / 2
      g.fillStyle = '#7f8982'
      g.fillRect(-r, -r, span, span)
      // Running bond, with subdued variation between the individual stones.
      const stone = ['#b6bcb1', '#adb6ad', '#b9bfb5', '#b4bab0', '#b2b7ad']
      for (let z = -r; z < r; z += 0.88) {
        for (let x = -r - random() * 1.75; x < r;) {
          const length = 1.36 + random() * 0.62
          g.fillStyle = stone[Math.floor(random() * stone.length)]
          g.fillRect(x + 0.009, z + 0.009, length - 0.018, 0.862)
          g.fillStyle = '#f6fff528'
          g.fillRect(x + 0.013, z + 0.013, length - 0.027, 0.017)
          x += length
        }
      }
      // Broad patches of shade break up the paving beyond the room.
      for (let i = 0; i < 170; i++) {
        const x = (random() - 0.5) * span,
          z = (random() - 0.5) * span
        const shade = g.createRadialGradient(x, z, 0, x, z, 1.1 + random() * 2.4)
        shade.addColorStop(0, i % 4 ? '#35484044' : '#fcf0c95c')
        shade.addColorStop(1, i % 4 ? '#35484000' : '#fcf0c900')
        g.fillStyle = shade
        g.fillRect(x - 3.5, z - 3.5, 7, 7)
      }
      for (let i = 0; i < 32000; i++) {
        g.fillStyle = i % 2 ? '#38483e13' : '#fafff318'
        g.fillRect((random() - 0.5) * span, (random() - 0.5) * span, random() * 0.085, 0.026)
      }

      // Bake the shadow into the receiving surface in world coordinates.
      // Keep a narrow contact core on all four edges even on low-end GPUs.
      function shadow(dx: number, dz: number, spread: number, ink: string) {
        g.fillStyle = ink
        for (let i = 1; i <= 16; i++) {
          const d = spread * (i / 16) ** 2
          g.beginPath()
          g.roundRect(dx - width / 2 - d, dz - depth / 2 - d, width + 2 * d, depth + 2 * d, d + 0.012)
          g.fill()
        }
      }
      shadow(0.03, 0.04, 0.52, '#18252805')
      shadow(0, 0, 0.2, '#131f2209')
      shadow(0, 0, 0.065, '#0c191e15')
      // Blend to the backdrop before either the edge or a clipping plane
      // can enter the shot on a very tall or wide display.
      const fade = g.createRadialGradient(0, 0, r - 7, 0, 0, r - 0.25)
      fade.addColorStop(0, 'white')
      fade.addColorStop(1, '#ffffff00')
      g.globalCompositeOperation = 'destination-in'
      g.fillStyle = fade
      g.fillRect(-r, -r, span, span)
    })
  const surface = staticTexture(`paving:${width}:${depth}`, paving)
  const mesh = texture(scene, surface, 0, shell.floor, centerZ, span, span, 0, -Math.PI / 2)
  mesh.material.transparent = true
  mesh.material.depthWrite = false
  mesh.material.fog = false
  mesh.renderOrder = -2
  const morning = new T.Color(0xf1dcc4)
  const dusk = new T.Color(0xffc89f)
  const moonlight = new T.Color(0x536b85)
  const tint = new T.Color()
  return {
    mesh,
    light({ day, dawn, sunset, night }: Daylight) {
      mesh.material.color
        .setScalar(day)
        .add(tint.copy(morning).multiplyScalar(dawn))
        .add(tint.copy(dusk).multiplyScalar(sunset))
        .add(tint.copy(moonlight).multiplyScalar(night))
    },
  }
}
