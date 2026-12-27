// Render the six UI portraits directly from the production rigs.
// Add --write to regenerate apps/web/public/portraits. Default mode only compares.
import { chromium } from 'playwright'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const { outputFiles } = await build({
  stdin: {
    contents: `
    import * as T from 'three'
    import {employee} from './people.js'
    import {disposeTree} from './shapes.js'
    const renderer=new T.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true})
    renderer.setSize(384,384,false)
    const scene=new T.Scene()
    const camera=new T.OrthographicCamera(-.39,.39,.39,-.39,.1,6)
    renderer.setClearColor(0x000000,0)
    const hemi=new T.HemisphereLight(0xfff8e9,0xfbc3b3,1.87)
    const sun=new T.DirectionalLight(0xffeed4,1.95)
    sun.position.set(4,6,-4)
    const fill=new T.DirectionalLight(0xdcf8ff,1.66)
    fill.position.set(-4,4,2)
    const bounce=new T.DirectionalLight(0xf9ebe6,.48)
    bounce.position.set(-2,.5,-2)
    scene.add(hemi,sun,fill,bounce)
    const images=[]
    for(let i=0;i<6;i++){
      const p=employee(i,true)
      p.update(1,'idle',0,true)
      const yaw=[-.29,.29,-.09,.31,-.27,.22][i]
      const target=[1.223,1.158,1.134][i%3]
      camera.position.set(yaw*2,1.25,-2)
      camera.lookAt(0,target,0)
      scene.add(p.group)
      renderer.render(scene,camera)
      images.push(renderer.domElement.toDataURL('image/png'))
      scene.remove(p.group)
      disposeTree(p.group)
    }
    window.images=images
    renderer.dispose()
  `,
    resolveDir: fileURLToPath(new URL('../../apps/web/src/scene/', import.meta.url)),
  },
  bundle: true,
  write: false,
  minify: true,
})
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage()
  await page.addScriptTag({ content: outputFiles[0].text })
  const images = await page.evaluate(() => window.images)
  assert.equal(images.length, 6)
  const write = process.argv.includes('--write')
  for (const [index, url] of images.entries()) {
    const filename = new URL('../../apps/web/public/portraits/0' + (index + 1) + '.png', import.meta.url)
    const picture = Buffer.from(url.split(',')[1], 'base64')
    if (write) await writeFile(filename, picture)
    else
      assert.ok(
        picture.equals(await readFile(filename)),
        filename.pathname + ' differs from the current rig',
      )
  }
  console.log(
    write ? 'Updated six transparent portraits.' : 'All six transparent portraits match the current rigs.',
  )
} finally {
  await browser.close()
}
