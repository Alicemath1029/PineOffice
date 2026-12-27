import {readFile,writeFile} from 'node:fs/promises'
import {build} from 'esbuild'
const bundle = await build({entryPoints:['src/main.js'],write:false,minify:true,format:'iife',bundle:true,target:'es2020'})
const license = await readFile('node_modules/three/LICENSE','utf8')
const base = await readFile('src/base.html','utf8')
const css = await readFile('src/style.css','utf8')
await writeFile('index.html',base.replace('/*CSS*/',()=>css).replace('/*JS*/',()=> '/*! '+license+' */\n'+bundle.outputFiles[0].text))

