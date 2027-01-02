import * as T from 'three'
import type { texture } from './shapes.js'

export const lakeWidth = 1920
export const lakeHeight = 560
export const bleed = 232
const imageHeight = lakeHeight + 2 * bleed
type Pane = ReturnType<typeof texture>

function windowView(panel: Pane, crop: number, start: number) {
  const map = panel.material.map!
  map.matrixAutoUpdate = false
  // Keep the homogeneous UV until the fragment. Dividing at the four
  // corners would bend the shore along each window's triangle seam.
  // Beyond the illustration, reflect only the outermost fifth (trees
  // and sky) so the side window never repeats the sun or moon.
  panel.material.onBeforeCompile = (shader) => {
    const varying = 'varying float lakeW;\n'
    shader.vertexShader =
      varying +
      shader.vertexShader.replace(
        '#include <uv_vertex>',
        '#include <uv_vertex>\nlakeW = (mapTransform * vec3(uv, 1.0)).z;',
      )
    shader.fragmentShader =
      varying +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        `vec2 lakeUv = vMapUv / lakeW;
         vec2 edge = clamp(lakeUv, 0.0, 1.0);
         vec2 spill = lakeUv - edge;
         diffuseColor *= texture2D(map, edge - spill / (1.0 + 5.0 * abs(spill)));`,
      )
  }
  const { width, height } = panel.geometry.parameters
  const local = new T.Matrix3().set(width, 0, -width / 2, 0, height, -height / 2, 0, 0, 1)
  const up = lakeHeight / imageHeight
  const walk = new T.Matrix3().set(crop, 0, start, 0, up, (1 - up) / 2, 0, 0, 1)
  panel.updateWorldMatrix(true, false)
  const view = new T.Matrix4()
  return {
    x: 0,
    y: 0,
    w: 1,
    project(camera: T.Camera) {
      // Pan, lens shift and zoom move both panes together. Only clip W
      // changes the relative scale of landmarks at different depths.
      const e = view.multiplyMatrices(camera.matrixWorldInverse, panel.matrixWorld).elements
      const p = camera.projectionMatrix.elements
      this.x = e[12]
      this.y = e[13]
      this.w = p[11] * e[14] + p[15]
      map.matrix
        .set(e[0], e[4], this.x, e[1], e[5], this.y, p[11] * e[2], p[11] * e[6], this.w)
        .multiply(local)
    },
    apply(horizon: T.Matrix3, mix: number) {
      if (!mix) {
        map.matrix.copy(walk)
        return
      }
      const e = map.matrix.premultiply(horizon).elements
      if (mix < 1) for (let i = 0; i < 9; i++) e[i] = T.MathUtils.lerp(walk.elements[i], e[i], mix)
    },
  }
}

export function panorama(rear: Pane, east: Pane) {
  const span = Math.max(9.44, rear.geometry.parameters.width)
  const crop = rear.geometry.parameters.width / span
  const back = windowView(rear, crop, (1 - crop) / 2)
  const side = windowView(east, 0.519, 0.481)
  const horizon = new T.Matrix3()
  return (camera: T.Camera, overview: boolean, overviewMix = Number(overview)) => {
    const mix = T.MathUtils.smoothstep(overviewMix, 0.4, 0.95)
    if (mix) {
      back.project(camera)
      side.project(camera)
      const dx = Math.max(0, camera.matrixWorldInverse.elements[8])
      const dz = Math.max(0, camera.matrixWorldInverse.elements[0])
      const weight = (dx * dx) / (dx * dx + dz * dz || 1)
      // Centre one image across both apertures. Normalising at this
      // common depth preserves the full rear crop in the level home view.
      const x = T.MathUtils.lerp(back.x, side.x, weight)
      const y = T.MathUtils.lerp(back.y, side.y, weight)
      const w = T.MathUtils.lerp(back.w, side.w, weight)
      const scale = lakeWidth / (span * imageHeight)
      horizon.set(1 / span, 0, (0.5 - x / span) / w, 0, scale, (0.5 - y * scale) / w, 0, 0, 1 / w)
    }
    back.apply(horizon, mix)
    side.apply(horizon, mix)
  }
}
