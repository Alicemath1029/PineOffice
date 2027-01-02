import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

export type Paint = T.ColorRepresentation
export const v = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
export const UP = v(0, 1, 0)
const sphere = new T.SphereGeometry(1, 19, 13)
const cube = new T.BoxGeometry()
const leaf = new T.SphereGeometry(1, 8, 5)
const axis = new T.Quaternion()

export function groupAt(parent: T.Object3D, x = 0, y = 0, z = 0) {
  const g = new T.Group()
  parent.add(g)
  g.position.set(x, y, z)
  return g
}

interface Shapes {
  oval: (
    c: Paint,
    x: number,
    y: number,
    z: number,
    rx: number,
    ry: number,
    rz: number,
    a?: number,
    b?: number,
    d?: number,
    faceted?: boolean,
  ) => void
  box: (
    c: Paint,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    l: number,
    r?: number,
    a?: number,
    b?: number,
    d?: number,
  ) => void
  rod: (c: Paint, start: T.Vector3, end: T.Vector3, r: number, r2?: number, n?: number) => void
  ring: (
    c: Paint,
    x: number,
    y: number,
    z: number,
    r: number,
    w: number,
    sx?: number,
    sy?: number,
    a?: number,
    b?: number,
    arc?: number,
  ) => void
}

// Only dimensioned, unpainted primitives are shared. They never reach the GPU
// or retain a character, a material, or a project. Bound custom dimensions too.
const templates = new Map<string, T.BufferGeometry>()
function primitive(key: string, create: () => T.BufferGeometry) {
  const saved = templates.get(key)
  if (saved) return saved
  if (templates.size >= 384) templates.delete(templates.keys().next().value!)
  const geometry = create()
  templates.set(key, geometry)
  return geometry
}

// A single geometry per articulated part keeps tiny details cheap to draw.
// Source meshes are CPU templates only. The result owns all of its buffers.
export function shapes(parent: T.Object3D, draw: (shapes: Shapes) => void, shadow = true) {
  const parts: { source: T.BufferGeometry; matrix: T.Matrix4; color: T.Color }[] = []
  let vertices = 0,
    elements = 0
  const add = (
    geo: T.BufferGeometry,
    paint: Paint,
    x: number,
    y: number,
    z: number,
    sx = 1,
    sy = 1,
    sz = 1,
    rotation = axis,
  ) => {
    const matrix = new T.Matrix4().compose(v(x, y, z), rotation, v(sx, sy, sz))
    parts.push({ source: geo, matrix, color: new T.Color(paint) })
    vertices += geo.attributes.position.count
    elements += geo.index?.count ?? geo.attributes.position.count
  }
  const rot = (a: number, b: number, c: number) =>
    new T.Quaternion().setFromEuler(new T.Euler(a, b, c, 'YXZ'))
  draw({
    oval: (c, x, y, z, rx, ry, rz, a = 0, b = 0, d = 0, faceted = false) =>
      add(faceted ? leaf : sphere, c, x, y, z, rx, ry, rz, rot(a, b, d)),
    box: (c, x, y, z, w, h, l, r = 0, a = 0, b = 0, d = 0) => {
      if (!r) add(cube, c, x, y, z, w, h, l, rot(a, b, d))
      else
        add(
          primitive(`box:${w},${h},${l},${r}`, () => new RoundedBoxGeometry(w, h, l, 1, r)),
          c,
          x,
          y,
          z,
          1,
          1,
          1,
          rot(a, b, d),
        )
    },
    rod: (c, start, end, r, r2 = r, ns = 12) => {
      const dir = end.clone().sub(start),
        m = start.clone().lerp(end, 0.5),
        length = dir.length()
      add(
        primitive(`rod:${r2},${r},${length},${ns}`, () => new T.CylinderGeometry(r2, r, length, ns)),
        c,
        m.x,
        m.y,
        m.z,
        1,
        1,
        1,
        new T.Quaternion().setFromUnitVectors(UP, dir.normalize()),
      )
    },
    ring: (c, x, y, z, r, w, sx = 1, sy = 1, a = 0, b = 0, arc = Math.PI * 2) =>
      add(
        primitive(`ring:${r},${w},${arc}`, () => new T.TorusGeometry(r, w, 6, 25, arc)),
        c,
        x,
        y,
        z,
        sx,
        sy,
        1,
        rot(a, b, 0),
      ),
  })
  // Allocate the final buffers once instead of growing and then copying
  // four JS arrays for every wall, desk and joint on the way to the lobby.
  const pos = new T.BufferAttribute(new Float32Array(vertices * 3), 3)
  const norm = new T.BufferAttribute(new Float32Array(vertices * 3), 3)
  const colors = new T.BufferAttribute(new Float32Array(vertices * 3), 3)
  const indices = vertices >= 65535 ? new Uint32Array(elements) : new Uint16Array(elements)
  const normals = new T.Matrix3(),
    point = v()
  let offset = 0,
    index = 0
  for (const { source, matrix, color } of parts) {
    normals.getNormalMatrix(matrix)
    const { position, normal } = source.attributes
    for (let j = 0; j < position.count; j++) {
      point.fromBufferAttribute(position, j).applyMatrix4(matrix)
      pos.setXYZ(offset + j, point.x, point.y, point.z)
      point.fromBufferAttribute(normal, j).applyNormalMatrix(normals)
      norm.setXYZ(offset + j, point.x, point.y, point.z)
      colors.setXYZ(offset + j, color.r, color.g, color.b)
    }
    const count = source.index?.count ?? position.count
    for (let j = 0; j < count; j++) indices[index++] = offset + (source.index?.getX(j) ?? j)
    offset += position.count
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', pos)
  geo.setAttribute('normal', norm)
  geo.setAttribute('color', colors)
  geo.setIndex(new T.BufferAttribute(indices, 1))
  const mesh = new T.Mesh(geo, new T.MeshLambertMaterial({ vertexColors: true }))
  mesh.castShadow = shadow
  mesh.receiveShadow = true
  parent.add(mesh)
  return mesh
}

export function canvas(
  w: number,
  h: number,
  render?: (g: CanvasRenderingContext2D, w: number, h: number) => void,
) {
  const source = document.createElement('canvas')
  source.width = w
  source.height = h
  const g = source.getContext('2d')
  if (!g) throw new Error('无法创建工作室贴图')
  render?.(g, w, h)
  return source
}

// Identical, immutable artwork can share one upload per renderer. Keep each
// room's texture handle (UVs and disposal) separate. Never cache screens or
// other canvases whose contents can change with the project or the time.
const artwork = new Map<string, WeakRef<T.CanvasTexture['source']>>()
export function staticTexture(key: string, draw: () => HTMLCanvasElement) {
  const source = artwork.get(key)?.deref()
  if (source) {
    const map = new T.CanvasTexture()
    map.source = source
    return map
  }
  const map = new T.CanvasTexture(draw())
  if (artwork.size >= 32) artwork.delete(artwork.keys().next().value!)
  artwork.set(key, new WeakRef(map.source))
  return map
}

export function texture(
  parent: T.Object3D,
  source: HTMLCanvasElement | T.CanvasTexture,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  yaw = 0,
  tilt = 0,
) {
  const map = source instanceof T.CanvasTexture ? source : new T.CanvasTexture(source)
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 4
  const panel = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ map }))
  panel.position.set(x, y, z)
  panel.rotation.set(tilt, yaw, 0, 'YXZ')
  parent.add(panel)
  return panel
}

// Rounded ambient shadows are batched separately from the sun's shadow map.
export function contacts(
  parent: T.Object3D,
  draw: (spot: (x: number, y: number, z: number, w: number, d: number, opacity?: number) => void) => void,
  floor?: { halfWidth: number; back: number; front: number },
) {
  const pos: number[] = [],
    uv: number[] = [],
    tint: number[] = [],
    indices: number[] = []
  draw((x, y, z, w, d, opacity = 0.27) => {
    const offset = pos.length / 3
    for (const [u, t] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ]) {
      const px = x + (u - 0.5) * w,
        pz = z + (0.5 - t) * d
      if (floor) {
        // At a cutaway edge, trim the decal without stretching its gradient.
        const cx = T.MathUtils.clamp(px, -floor.halfWidth, floor.halfWidth)
        const cz = T.MathUtils.clamp(pz, floor.back, floor.front)
        pos.push(cx, y, cz)
        uv.push(u + (cx - px) / w, t - (cz - pz) / d)
      } else {
        pos.push(px, y, pz)
        uv.push(u, t)
      }
      tint.push(0.018, 0.01, 0.003, opacity)
    }
    indices.push(offset, offset + 1, offset + 2, offset, offset + 2, offset + 3)
  })
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.setAttribute('color', new T.Float32BufferAttribute(tint, 4))
  geo.setIndex(indices)
  const source = canvas(96, 96, (g) => {
    const glow = g.createRadialGradient(48, 48, 0, 48, 48, 48)
    glow.addColorStop(0, 'white')
    glow.addColorStop(0.52, 'rgba(255,255,255,.44)')
    glow.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = glow
    g.fillRect(0, 0, 96, 96)
  })
  const decal = new T.Mesh(
    geo,
    new T.MeshBasicMaterial({
      map: new T.CanvasTexture(source),
      transparent: true,
      vertexColors: true,
      depthWrite: false,
    }),
  )
  parent.add(decal)
  return decal
}

export function disposeTree(root: T.Object3D) {
  root.traverse((o) => {
    if (o instanceof T.Mesh || o instanceof T.LineSegments || o instanceof T.Points) {
      o.geometry.dispose()
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        m.map?.dispose()
        m.dispose()
      }
    }
    if (o instanceof T.DirectionalLight) o.shadow.dispose()
  })
  root.clear()
}
export type { Shapes }
