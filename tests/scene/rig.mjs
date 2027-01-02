// Offline character study. The app has no dependency on this exporter or GLB.
// Run node tests/scene/rig.mjs --write to keep a copy for Blender.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
import { mkdir, writeFile } from 'node:fs/promises'

async function roundTrip(T, employee, GLTFExporter, GLTFLoader, mergeGeometries, write) {
  const verify = (condition, message) => {
    if (!condition) throw new Error(message)
  }
  const { group, chair, update } = employee(0)
  update(0, 'idle', 1, true)
  group.updateMatrixWorld(true)
  const scene = new T.Scene()
  scene.add(chair)
  // Runtime IK solves in the station frame. Bake its rest pose into one
  // hierarchical, unit-scale armature so a Blender edit propagates to children.
  const bones = []
  const parts = []
  function joint(name, parent, pivot = new T.Vector3()) {
    const source = group.getObjectByName(name)
    verify(source?.isBone, 'Missing joint ' + name)
    const bone = new T.Bone()
    bone.name = name
    bone.position.copy(source.localToWorld(pivot))
    source.getWorldQuaternion(bone.quaternion)
    scene.add(bone)
    if (parent) parent.attach(bone)
    const index = bones.push(bone) - 1
    for (const mesh of source.children.filter((o) => o.isMesh)) {
      const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld)
      const count = geo.attributes.position.count
      const indices = new Uint16Array(4 * count)
      const weights = new Float32Array(4 * count)
      for (let i = 0; i < count; i++) {
        indices[i * 4] = index
        weights[i * 4] = 1
      }
      geo.setAttribute('skinIndex', new T.BufferAttribute(indices, 4))
      geo.setAttribute('skinWeight', new T.BufferAttribute(weights, 4))
      parts.push(geo)
    }
    return bone
  }
  const hips = joint('Hips', null, new T.Vector3(0, group.getObjectByName('Thigh.R').position.y, 0))
  const spine = joint('Spine', hips)
  const head = joint('Head', spine)
  joint('Eyes', head, new T.Vector3(0, 0, -0.208))
  joint('Brows', head, new T.Vector3(0, 0.03, -0.203))
  joint('Mouth', head, new T.Vector3(0, 0, -0.208))
  for (const side of ['.L', '.R']) {
    const elbow = joint('Forearm' + side, joint('UpperArm' + side, spine))
    joint('Hand' + side, elbow)
    const knee = joint('Shin' + side, joint('Thigh' + side, hips))
    joint('Foot' + side, knee)
  }
  const mesh = new T.SkinnedMesh(mergeGeometries(parts), new T.MeshStandardMaterial({ vertexColors: true }))
  mesh.name = 'Xiaoyu'
  scene.add(mesh)
  scene.updateMatrixWorld(true)
  mesh.bind(new T.Skeleton(bones))
  const glb = await new GLTFExporter().parseAsync(scene, { binary: true, onlyVisible: true, trs: true })
  verify(glb.byteLength < 2 * 1024 * 1024, 'Character study exceeds 2 MiB')
  const loader = new GLTFLoader()
  let rejected = false
  try {
    await loader.parseAsync(glb.slice(0, 16), '')
  } catch {
    rejected = true
  }
  verify(rejected, 'Truncated sample must not load')
  const loaded = await loader.parseAsync(glb, '')
  const { skins, nodes, accessors } = loaded.parser.json
  const skin = skins?.[0]
  verify(skins?.length === 1 && skin.joints.length === bones.length, 'Invalid skin')
  verify(
    skin.skeleton === skin.joints[0] && accessors[skin.inverseBindMatrices]?.count === bones.length,
    'Missing root or inverse bind matrices',
  )
  for (const [index, id] of skin.joints.entries())
    verify(nodes[id].name === bones[index].name, 'Serialized joint mismatch at ' + index)

  loaded.scene.updateMatrixWorld(true)
  const body = loaded.scene.getObjectByName('Xiaoyu')
  verify(
    body?.isSkinnedMesh && body.geometry.index.count === mesh.geometry.index.count,
    'Missing triangles',
  )
  const { position, skinIndex, skinWeight } = body.geometry.attributes
  verify(
    position.count > 0 && position.count === mesh.geometry.attributes.position.count,
    'Missing vertices',
  )
  const point = new T.Vector3(),
    bind = new T.Vector3()
  const first = new Map()
  for (let i = 0; i < position.count; i++) {
    const index = skinIndex.getX(i)
    verify(
      index === mesh.geometry.attributes.skinIndex.getX(i) && skinWeight.getX(i) === 1,
      'Invalid weights',
    )
    body.getVertexPosition(i, point)
    bind.fromBufferAttribute(mesh.geometry.attributes.position, i)
    verify(point.distanceTo(bind) < 1e-5, 'Skin moved a bind-pose vertex')
    if (!first.has(index)) first.set(index, i)
  }
  verify(first.size === bones.length - 1, 'Every joint except the hips must drive visible geometry')
  // Exercise deformation, not just the existence of JOINTS_0 in the JSON.
  const elbow = bones.findIndex((b) => b.name === 'Forearm.R')
  const hand = first.get(bones.findIndex((b) => b.name === 'Hand.R'))
  body.getVertexPosition(hand, bind)
  body.skeleton.bones[elbow].rotation.z += 0.25
  loaded.scene.updateMatrixWorld(true)
  body.getVertexPosition(hand, point)
  verify(point.distanceTo(bind) > 0.01, 'Elbow did not move its hand')
  const result = { bytes: glb.byteLength, joints: bones.length, vertices: position.count }
  if (write) {
    const reader = new FileReader()
    result.url = await new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(new Blob([glb]))
    })
  }
  return result
}

const write = process.argv.includes('--write')
const { outputFiles } = await build({
  stdin: {
    contents: `
      import * as T from 'three'
      import { employee } from './people.js'
      import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
      import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
      import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
      window.checkRig = () => (${roundTrip})(T,employee,GLTFExporter,GLTFLoader,mergeGeometries,${write})
    `,
    resolveDir: fileURLToPath(new URL('../../apps/web/src/scene/', import.meta.url)),
  },
  bundle: true,
  write: false,
  minify: true,
})
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ offline: true })
  await page.addScriptTag({ content: outputFiles[0].text })
  // A broken texture or decoder must not hang the offline build.
  const { url, ...stats } = await page.evaluate(async () => {
    let watchdog
    try {
      return await Promise.race([
        window.checkRig(),
        new Promise((_, fail) => {
          watchdog = setTimeout(() => fail(Error('Offline GLB verification timed out')), 10000)
        }),
      ])
    } finally {
      clearTimeout(watchdog)
    }
  })
  if (write) {
    const output = new URL('../../output/', import.meta.url)
    await mkdir(output, { recursive: true })
    await writeFile(new URL('PineOffice-Xiaoyu.glb', output), Buffer.from(url.split(',')[1], 'base64'))
  }
  console.log('Verified Xiaoyu GLB', stats)
} finally {
  await browser.close()
}
