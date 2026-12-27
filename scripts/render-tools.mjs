// Regenerate the three transparent toolbar illustrations with node scripts/render-tools.mjs.
import { chromium } from 'playwright'
import { build } from 'esbuild'
import { writeFile } from 'node:fs/promises'

// The browser draws the actual geometry at 4x resolution for clean edges at toolbar scale.
function renderTools(T) {
  const vector = (...xyz) => new T.Vector3(...xyz)
  const cream = '#fff0bc',
    coral = '#f25937',
    pine = '#178975',
    brass = '#f6af3a'
  function mesh(parent, geometry, paint, x = 0, y = 0, z = 0, props = {}) {
    const m = new T.Mesh(
      geometry,
      new T.MeshStandardMaterial({
        color: paint,
        roughness: 0.61,
        ...props,
      }),
    )
    parent.add(m)
    m.position.set(x, y, z)
    return m
  }
  function lathe(parent, paint, points, y = 0) {
    const profile = points.map(([r, h]) => new T.Vector2(r, h))
    return mesh(parent, new T.LatheGeometry(profile, 64), paint, 0, y)
  }
  function tube(parent, paint, radius, points, props) {
    const path = new T.CatmullRomCurve3(points)
    return mesh(parent, new T.TubeGeometry(path, 36, radius, 10), paint, 0, 0, 0, props)
  }
  function ring(parent, paint, y, r, thickness, arc = Math.PI * 2) {
    const m = mesh(parent, new T.TorusGeometry(r, thickness, 12, 64, arc), paint, 0, y)
    m.rotation.x = -Math.PI / 2
    return m
  }
  function badge(parent, paint, shape, x, y, z) {
    const m = mesh(
      parent,
      new T.ExtrudeGeometry(shape, {
        depth: 0.013,
        bevelSize: 0.013,
        bevelThickness: 0.01,
        bevelSegments: 3,
      }),
      paint,
      x,
      y,
      z,
    )
    return m
  }

  function coffee() {
    const mug = new T.Group()
    mug.rotation.set(0.42, -0.14, -0.04)
    const handle = ring(mug, coral, -0.046, 0.283, 0.079)
    handle.rotation.x = 0
    handle.position.x = 0.556
    lathe(mug, coral, [
      [0, -0.61],
      [0.38, -0.61],
      [0.436, -0.591],
      [0.486, -0.537],
      [0.518, -0.447],
      [0.537, -0.327],
      [0.572, 0.29],
      [0.565, 0.32],
      [0.5, 0.32],
      [0.49, 0.155],
    ])
    ring(mug, cream, 0.303, 0.539, 0.039)
    mesh(mug, new T.CylinderGeometry(0.51, 0.51, 0.065, 64), '#522e22', 0, 0.223)
    ring(mug, '#bc7544', 0.254, 0.474, 0.017)
    ring(mug, '#f3ad66', 0.256, 0.403, 0.018, 1.1).rotation.z = 1.76
    const heart = new T.Shape()
    heart.moveTo(0, -0.15)
    heart.bezierCurveTo(0.36, 0.066, 0.119, 0.212, 0, 0.079)
    heart.bezierCurveTo(-0.119, 0.212, -0.36, 0.066, 0, -0.15)
    badge(mug, cream, heart, 0.04, -0.095, 0.541).rotation.x = -0.065
    for (const i of [-1, 0, 1]) {
      const top = i === 0 ? 1.022 : 0.895
      const x = i * 0.225
      const points = [
        vector(x, 0.52, 0),
        vector(x + 0.033, 0.61, 0),
        vector(x - 0.031, top - 0.12, 0),
        vector(x + 0.009, top, 0),
      ]
      tube(mug, '#ffbe78', 0.037, points)
      for (const p of [points[0], points.at(-1)])
        mesh(mug, new T.SphereGeometry(0.037), '#ffbe78', p.x, p.y, p.z)
    }
    return mug
  }

  function handle(parent, cap, top) {
    lathe(parent, '#d88a47', [
      [0, -1.48],
      [0.147, -1.48],
      [0.143, -1.13],
      [0.112, -0.7],
      [0.125, top],
      [0, top],
    ])
    lathe(parent, cap, [
      [0, -1.56],
      [0.104, -1.56],
      [0.163, -1.544],
      [0.176, -1.507],
      [0.168, -1.34],
      [0.148, -1.31],
      [0, -1.34],
    ])
    ring(parent, brass, -1.29, 0.14, 0.027)
    lathe(parent, cap, [
      [0, -0.48],
      [0.134, -0.48],
      [0.143, -0.448],
      [0.143, -0.285],
      [0, -0.285],
    ])
    ring(parent, brass, -0.48, 0.119, 0.027)
  }

  function net() {
    const root = new T.Group()
    root.rotation.z = -0.617
    handle(root, pine, -0.31)
    const hoop = new T.Group()
    root.add(hoop)
    hoop.position.y = 0.329
    hoop.rotation.y = 0.848
    mesh(hoop, new T.TorusGeometry(0.694, 0.081, 16, 64), pine)
    // Build a loose, swept pocket extending behind the hoop. The strands spiral
    // in opposite directions over the same surface to leave diamond openings.
    function pocket(angle, t) {
      const r = 0.692 * Math.sqrt(1 - t ** 4) * (1 - 0.22 * t)
      return vector(Math.cos(angle) * r, Math.sin(angle) * r - 0.93 * t * t, -t * 1.31)
    }
    const verts = [],
      indices = []
    for (let y = 0; y <= 24; y++)
      for (let x = 0; x <= 48; x++) {
        const p = pocket((Math.PI * x) / 24, y / 24)
        verts.push(p.x, p.y, p.z)
        const k = 49 * y + x
        if (x * y) indices.push(k - 50, k - 49, k, k - 50, k, k - 1)
      }
    const cloth = new T.BufferGeometry()
    cloth.setAttribute('position', new T.Float32BufferAttribute(verts, 3))
    cloth.setIndex(indices)
    cloth.computeVertexNormals()
    mesh(hoop, cloth, '#b5efcf', 0, 0, 0, {
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      side: T.DoubleSide,
    })
    for (let j = 0; j < 9; j++)
      for (const s of [-1, 1]) {
        const points = Array.from({ length: 25 }, (_, k) =>
          pocket((2 * Math.PI * j) / 9 + s * k * 0.077, Math.sin((k * Math.PI) / 48)),
        )
        tube(hoop, '#5db58c', 0.018, points, { transparent: true, opacity: 0.83, depthWrite: false })
      }
    return root
  }

  function hammer() {
    const root = new T.Group()
    root.rotation.z = -0.506
    handle(root, '#148673', 0)
    const head = new T.Group()
    root.add(head)
    head.rotation.set(0.12, 0.62, Math.PI / 2, 'YXZ')
    lathe(head, '#ffb13e', [
      [0, -0.462],
      [0.282, -0.462],
      [0.289, -0.25],
      [0.301, 0],
      [0.289, 0.25],
      [0.282, 0.462],
      [0, 0.462],
    ])
    for (const side of [1, -1]) {
      const part = new T.Group()
      head.add(part)
      if (side === -1) part.rotation.x = Math.PI
      ring(part, cream, 0.284, 0.29, 0.028)
      lathe(part, '#c83a26', [
        [0, 0.325],
        [0.323, 0.325],
        [0.361, 0.362],
        [0.361, 0.56],
        [0, 0.56],
      ])
      lathe(part, coral, [
        [0, 0.412],
        [0.373, 0.412],
        [0.408, 0.456],
        [0.422, 0.52],
        [0.422, 0.758],
        [0.408, 0.813],
        [0.365, 0.856],
        [0.302, 0.864],
        [0, 0.864],
      ])
      ring(part, '#ff8a50', 0.846, 0.32, 0.021)
      const star = new T.Shape()
      for (let k = 0; k < 10; k++) {
        const angle = (k * Math.PI) / 5,
          r = k % 2 ? 0.105 : 0.208
        const x = r * Math.sin(angle),
          y = r * Math.cos(angle)
        if (!k) star.moveTo(x, y)
        else star.lineTo(x, y)
      }
      star.closePath()
      badge(part, cream, star, 0, 0.864, 0).rotation.x = -Math.PI / 2
    }
    return root
  }

  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true })
  renderer.setClearColor(0, 0)
  renderer.setSize(576, 576, false)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 144
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  const scene = new T.Scene()
  scene.add(new T.HemisphereLight(0xfff6ed, 0xffc5af, 1.52))
  for (const [color, power, x, y, z] of [
    [0xffedda, 2.37, -4, 6, 4],
    [0xdafaff, 1.91, 4, 4, -2],
    [0xffeede, 0.53, 2, 1, 3],
  ]) {
    const light = new T.DirectionalLight(color, power)
    light.position.set(x, y, z)
    scene.add(light)
  }
  const frames = {}
  for (const [name, object] of Object.entries({ coffee: coffee(), net: net(), hammer: hammer() })) {
    const bounds = new T.Box3().setFromObject(object, true)
    const { x, y } = bounds.getSize(vector())
    const r = Math.max(x, y) * 0.533
    const camera = new T.OrthographicCamera(-r, r, r, -r, 0.1, 12)
    bounds.getCenter(camera.position)
    camera.position.z = 5
    scene.add(object)
    renderer.render(scene, camera)
    ctx.clearRect(0, 0, 144, 144)
    ctx.drawImage(renderer.domElement, 0, 0, 144, 144)
    frames[name] = canvas.toDataURL('image/png')
    scene.remove(object)
    object.traverse((child) => {
      child.geometry?.dispose()
      child.material?.dispose()
    })
  }
  renderer.dispose()
  return frames
}

const { outputFiles } = await build({
  stdin: {
    contents: `import * as T from 'three'; window.tools=(${renderTools.toString()})(T)`,
    resolveDir: import.meta.dirname,
  },
  bundle: true,
  write: false,
  minify: true,
})
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage()
  await page.addScriptTag({ content: outputFiles[0].text })
  const frames = await page.evaluate(() => window.tools)
  for (const name of ['coffee', 'net', 'hammer']) {
    const url = new URL('../apps/web/public/portraits/' + name + '.png', import.meta.url)
    await writeFile(url, Buffer.from(frames[name].split(',')[1], 'base64'))
  }
} finally {
  await browser.close()
}
