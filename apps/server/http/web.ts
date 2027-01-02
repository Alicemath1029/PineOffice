import type { FastifyInstance } from 'fastify'
import { join, extname } from 'node:path'
import { readFileSync, readdirSync, lstatSync } from 'node:fs'
import { ensure } from '../store/index.js'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}
// The URL never selects a path on disk. Only public build files are registered,
// and a running instance retains a consistent copy if another build occurs.
export function registerWeb(server: FastifyInstance, web: string) {
  const register = (file: string) => {
    const path = join(web, file),
      type = types[extname(file)]
    const stat = lstatSync(path)
    ensure(type && stat.isFile() && stat.nlink === 1 && stat.size < 8 * 1024 * 1024, '无效的前端产物。')
    const bytes = readFileSync(path)
    const pathName = '/' + file
    for (const route of file === 'index.html' ? ['/', pathName] : [pathName]) {
      server.get(route, async (_, res) => {
        if (file.startsWith('assets/')) res.header('Cache-Control', 'private,max-age=31536000,immutable')
        res.type(type)
        return bytes
      })
    }
  }
  // Installed shortcuts always start at the origin, never at an entry fragment.
  server.get('/app.webmanifest', async (_, res) =>
    res.type('application/manifest+json').send({
      id: '/',
      start_url: '/',
      scope: '/',
      name: '松屿工作室 · Pine Office',
      short_name: '松屿工作室',
      lang: 'zh-CN',
      display: 'standalone',
      theme_color: '#f6f7f1',
      background_color: '#f6f7f1',
      icons: [{ src: '/mark.svg', type: 'image/svg+xml', sizes: 'any' }],
    }),
  )
  register('index.html')
  register('mark.svg')
  for (const folder of ['assets', 'portraits']) {
    const path = join(web, folder)
    ensure(lstatSync(path).isDirectory(), '网页产物目录无效。')
    for (const name of readdirSync(path)) {
      // Shared icon modules emitted by Vite use names like Check.es-<hash>.js.
      if (
        (folder === 'assets' && /^(?:\w+\.es-[\w-]{8}\.js|[\w-]+\.webp)$/.test(name)) ||
        /^[A-Za-z0-9_-]+\.(?:js|css|woff2|png|svg)$/.test(name)
      )
        register(folder + '/' + name)
    }
  }
}
