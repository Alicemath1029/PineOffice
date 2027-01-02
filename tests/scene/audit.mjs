import { build } from 'esbuild'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'

// Render the production scene in isolation. All data and resources are local.
// No office server, user working tree, model call or authenticated session is needed.
export async function fixture({
  width = 1440,
  height = 900,
  webgl = true,
  touch = false,
  metrics = false,
  basic = false,
} = {}) {
  const bundle = await build({
    stdin: {
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import OfficeScene from './OfficeScene.js'
      const employees=['小屿','阿青','小麦','禾苗','琉璃','乐乐'].map((name,i)=>({
        name,role:['开发','测试','文档'][i%3],seatKey:'0'+(i+1),id:'seat'+i,status:i===0?'running':i===1?'error':'idle',
        task:i===0?'修复商品页标题':i===1?'检查网页布局':'',bug:i===1,defects:i===1?['mobile','desktop']:[]
      }))
      const app=createRoot(document.getElementById('mount'))
      window.picks=[]
      const callbacks={
        onFallback:()=>window.fallback=true,
        onPick:(...pick)=>window.picks.push(pick),
        onExit:()=>window.render({view:'overview'})
      }
      let state={...callbacks,view:'overview',people:employees.slice(0,3),selectedId:null,paused:false,reducedMotion:false,muted:true}
      window.render=(props={})=>{
        state={...state,...props}
        if(props.seats)state.people=employees.slice(0,props.seats)
        window.sceneState=state
        flushSync(()=>app.render(<>
          <OfficeScene {...state}/>
          {state.people.map(p=><button type="button" key={p.id} data-seat-id={p.id}>{p.name} · {p.role}</button>)}
        </>))
      }
      window.unmount=()=>app.unmount()
      window.render()
    `,
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('../../apps/web/src/scene/', import.meta.url)),
    },
    format: 'iife',
    bundle: true,
    write: false,
    minify: true,
    jsx: 'automatic',
    outdir: 'dist/scene-audit',
  })
  const args = webgl
    ? process.platform === 'darwin'
      ? ['--use-angle=metal', '--enable-gpu']
      : ['--enable-unsafe-swiftshader']
    : ['--disable-webgl']
  const browser = await chromium.launch({ args })
  try {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 1,
      hasTouch: touch,
    })
    const failures = [],
      requests = []
    page.on('pageerror', (e) => failures.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error' || /INVALID_OPERATION|INVALID_VALUE|CONTEXT_LOST_WEBGL/.test(m.text()))
        failures.push(m.text())
    })
    page.on('request', (request) => requests.push(request.url()))
    await page.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
      body{margin:0}
      #mount{width:100vw;height:100vh;position:relative;overflow:hidden}
      button{position:absolute;transform:translate(-50%,-100%);white-space:nowrap;max-width:25%;min-height:30px}
      input{position:absolute;top:1px;left:1px;width:110px}
    </style><div id="mount"></div><input aria-label="输入测试"></html>`)
    if (basic)
      await page.evaluate(() => {
        const get = WebGL2RenderingContext.prototype.getExtension
        WebGL2RenderingContext.prototype.getExtension = function (name) {
          if (name === 'EXT_color_buffer_float') return null
          return get.call(this, name)
        }
      })
    if (metrics)
      await page.evaluate(() => {
        // The depth and color passes may both clear. Count just one displayed
        // submission per browser animation frame, excluding idle callbacks.
        let current = 0,
          submitted = 0
        const request = window.requestAnimationFrame.bind(window)
        window.requestAnimationFrame = (cb) =>
          request((now) => {
            current = now
            cb(now)
          })
        const clear = WebGL2RenderingContext.prototype.clear
        window.frames3D = []
        WebGL2RenderingContext.prototype.clear = function (mask) {
          if (submitted !== current) {
            submitted = current
            window.frames3D.push(current)
          }
          clear.call(this, mask)
        }
      })
    for (const output of bundle.outputFiles.filter((o) => o.path.endsWith('.css')))
      await page.addStyleTag({ content: output.text })
    for (const output of bundle.outputFiles.filter((o) => o.path.endsWith('.js')))
      await page.addScriptTag({ content: output.text })
    if (webgl) {
      await page.waitForFunction(
        () => document.querySelector('[data-seat-id]').style.visibility === 'visible' || window.fallback,
      )
      if (await page.evaluate(() => window.fallback)) throw Error('WebGL fallback triggered')
    } else await page.waitForFunction(() => window.fallback)
    return { browser, page, failures, requests }
  } catch (error) {
    await browser.close()
    throw error
  }
}
