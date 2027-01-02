import { clearArrival } from './lodge/arrival.js'
import { mergeState, type StatePage } from '../../../packages/shared/state.js'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { eventSchema, type Snapshot, type Lobby } from '../../../packages/shared/index.js'

type AppState = {
  // A navigation intent lives for one project switch. It never goes into a
  // shared URL or storage, and cannot bring an old dialog into a new session.
  destination?: 'room' | { gallery: true; itemId?: string; building: boolean }
  space: string
  office?: StatePage
  paging?: boolean
  missing?: string
  lobby?: Lobby
  network: 'connecting' | 'online' | 'offline' | 'locked'
  error: string
  lastSync: number
}
const err = (e: unknown) => (e instanceof Error ? e.message : '网络连接中断，请重试。')
export const pathFor = (w: string) => '/api/workspaces/' + encodeURIComponent(w)
export const fileUrl = (w: string, id: string) => pathFor(w) + '/artifacts/' + encodeURIComponent(id)
const chosen = () => {
  try {
    return sessionStorage.getItem('pine.office') ?? ''
  } catch {
    return ''
  }
}
class TransportError extends Error {}
class Session {
  private intents = new Map<string, string>()
  private data: AppState = { space: '', network: 'connecting', error: '', lastSync: 0 }
  private key = ''
  private subscribers = new Set<() => void>()
  private stream?: EventSource
  private controller = new AbortController()
  private epoch = 0
  private cursor = 0
  private timer?: ReturnType<typeof setTimeout>
  private retry?: ReturnType<typeof setTimeout>
  private refreshing = false
  private dirty = false
  private focus?: string
  fullHistory = false
  private polling?: ReturnType<typeof setInterval>
  current = () => this.data
  subscribe = (fn: () => void) => {
    this.subscribers.add(fn)
    return () => this.subscribers.delete(fn)
  }
  private update(value: Partial<AppState>) {
    this.data = { ...this.data, ...value }
    this.subscribers.forEach((fn) => fn())
  }
  private async request<T>(
    url: string,
    method = 'GET',
    body?: object,
    signal?: AbortSignal,
    timeoutMs = 20_000,
  ): Promise<T> {
    const headers: Record<string, string> = {}
    if (this.key) headers['X-Pine-Csrf'] = this.key
    if (body) {
      headers['Content-Type'] = 'application/json'
    }
    const timeout = AbortSignal.timeout(timeoutMs)
    let res: Response
    try {
      res = await fetch(url, {
        method,
        headers,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        credentials: 'same-origin',
        cache: 'no-store',
        body: body ? JSON.stringify(body) : undefined,
      })
    } catch {
      throw new TransportError('暂时无法连接工作室，请检查网络和服务状态。')
    }
    const json = await res.json().catch(() => {
      throw new TransportError('未收到完整响应，请重试以核对结果。')
    })
    if (!res.ok) {
      if (res.status === 401 && !signal?.aborted) this.lock(json.message)
      throw new Error(json.message || '请求未完成，请重试。')
    }
    return json
  }
  // Suspend only sync traffic. An in-flight write may already have run.
  private paused = false
  syncVisibility() {
    if (!this.data.lobby?.remote || !this.data.space || this.data.network === 'locked') return
    this.paused = document.hidden || !navigator.onLine
    this.stream?.close()
    this.stream = undefined
    clearTimeout(this.retry)
    if (!navigator.onLine) this.update({ network: 'offline', error: '网络已断开，恢复后会自动同步。' })
    if (!this.paused) {
      this.update({ network: 'connecting', error: '' })
      this.schedule()
    }
  }
  private stop() {
    this.paused = false
    this.epoch++
    this.stream?.close()
    this.stream = undefined
    clearTimeout(this.timer)
    clearTimeout(this.retry)
    clearInterval(this.polling)
    this.controller.abort()
    this.controller = new AbortController()
    this.timer = undefined
    this.refreshing = false
    this.dirty = false
    this.cursor = 0
    this.focus = undefined
  }
  private lock(message: string) {
    clearArrival()
    this.stop()
    this.key = ''
    this.intents.clear()
    this.update({ space: '', network: 'locked', office: undefined, lobby: undefined, error: message })
  }
  async boot(link?: string) {
    this.stop()
    this.key = ''
    const epoch = this.epoch,
      signal = this.controller.signal
    const fragment = new URLSearchParams(location.hash.slice(1))
    if (fragment.has('entry')) history.replaceState(null, '', location.pathname)
    let ticket = fragment.get('entry')
    if (link !== undefined) {
      const input = link.trim()
      const prefix = location.origin + '/#entry='
      if (!input.startsWith(prefix) || !/^(?:pine_)?[A-Za-z0-9_-]{43}$/.test(input.slice(prefix.length))) {
        this.lock('请粘贴本站的完整访问链接。')
        return
      }
      ticket = input.slice(prefix.length)
    }
    this.update({ network: 'connecting', error: '' })
    try {
      const url = '/api/session'
      const auth = ticket
        ? await this.request<{ csrf: string }>(url, 'POST', { ticket }, signal)
        : await this.request<{ csrf: string }>(url, 'GET', undefined, signal)
      if (epoch !== this.epoch) return
      this.key = auth.csrf
      const lobby = await this.request<Lobby>('/api/workspaces', 'GET', undefined, signal)
      if (epoch !== this.epoch) return
      const id = lobby.workspaces.find((item) => item.id === chosen())?.id ?? lobby.workspaces[0]?.id
      this.update({ lobby })
      await this.select(id)
    } catch (e) {
      if (epoch === this.epoch) this.update({ error: err(e), network: 'offline' })
    }
  }
  async signOut() {
    await this.request('/api/session/end', 'POST', {})
    this.lock('已退出登录，请使用新入口或有效的项目访问链接。')
  }
  async select(space: string, destination?: AppState['destination']) {
    this.stop()
    try {
      sessionStorage.setItem('pine.office', space)
    } catch {
      /* memory only */
    }
    this.update({
      space,
      destination,
      office: undefined,
      paging: false,
      missing: undefined,
      network: 'connecting',
      error: '',
    })
    this.polling = setInterval(() => this.schedule(), 20_000)
    await this.refresh()
  }
  private schedule() {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.refresh()
    }, 36)
  }
  private connect(snapshot: Snapshot) {
    const link = new EventSource(pathFor(snapshot.workspace.id) + '/events?after=' + snapshot.cursor)
    this.stream = link
    const active = () => this.stream === link
    link.onopen = () => {
      if (active()) {
        this.update({ network: 'online', error: '' })
        this.schedule()
      }
    }
    link.addEventListener('reset', () => {
      if (active()) {
        link.close()
        this.stream = undefined
        this.schedule()
      }
    })
    link.addEventListener('change', (e) => {
      if (!active()) return
      try {
        const event = eventSchema.parse(JSON.parse(e.data))
        if (event.workspaceId !== this.data.space || event.seq <= this.cursor) return
        this.cursor = event.seq
        this.schedule()
      } catch {
        link.close()
        this.stream = undefined
        this.schedule()
      }
    })
    link.onerror = () => {
      if (!active()) return
      link.close()
      this.stream = undefined
      this.offline('连接已中断，正在重新同步…')
    }
  }
  private offline(message: string) {
    clearTimeout(this.retry)
    this.update({ network: 'offline', error: message })
    this.retry = setTimeout(() => void this.refresh(), 2000)
  }
  more() {
    if (!this.data.office?.sync.before || this.data.paging) return
    this.update({ paging: true })
    void this.refresh()
  }
  watch(id?: string) {
    this.focus = id
    if (id && id !== this.data.office?.sync.detail) {
      this.update({ missing: undefined })
      void this.refresh()
    }
  }
  async refresh() {
    if (this.paused || !this.data.space || this.data.network === 'locked') return
    if (this.refreshing) {
      this.dirty = true
      return
    }
    this.refreshing = true
    const epoch = this.epoch,
      signal = this.controller.signal
    try {
      const previous = this.data.office
      const params = new URLSearchParams({ view: 'recent' })
      const more = this.data.paging && previous?.sync.before
      const focus = this.focus
      if (previous) {
        params.set('generation', previous.sync.generation)
        params.set('after', String(previous.cursor))
        if (more) params.set('before', String(more))
      }
      if (focus) params.set(focus === previous?.sync.detail ? 'watch' : 'detail', focus)
      const [page, lobby] = await Promise.all([
        this.request<StatePage>(pathFor(this.data.space) + '/state?' + params, 'GET', undefined, signal),
        this.request<Lobby>('/api/workspaces', 'GET', undefined, signal),
      ])
      if (this.paused || epoch !== this.epoch || page.workspace.id !== this.data.space) return
      let office = mergeState(previous, page)
      // Rebuild a previously complete panel off-screen on a cursor gap. A
      // partial replacement would unmount editors and discard unsaved inputs.
      if (page.sync.reset && previous?.sync.before === null) {
        while (this.fullHistory && office.sync.before) {
          const query = new URLSearchParams({
            view: 'recent',
            generation: office.sync.generation,
            after: String(office.cursor),
            before: String(office.sync.before),
          })
          if (focus) query.set('watch', focus)
          const older = await this.request<StatePage>(
            pathFor(this.data.space) + '/state?' + query,
            'GET',
            undefined,
            signal,
          )
          if (this.paused || epoch !== this.epoch) return
          if (older.sync.reset) throw new Error('历史记录已变化，正在重新同步。')
          office = mergeState(office, older)
        }
      }
      if (this.focus && this.focus !== focus && office.sync.detail !== this.focus) this.dirty = true
      if (page.sync.reset && previous) {
        this.stream?.close()
        this.stream = undefined
        this.cursor = 0
      }
      clearTimeout(this.retry)
      this.cursor = Math.max(this.cursor, office.cursor)
      this.update({
        office,
        lobby,
        paging: more ? false : this.data.paging,
        missing: focus && focus === this.focus && office.sync.detail !== focus ? focus : undefined,
        lastSync: Date.now(),
        network: 'online',
        error: '',
      })
      if (!this.stream) this.connect(office)
    } catch (e) {
      if (!this.paused && epoch === this.epoch) this.offline(err(e))
    } finally {
      if (epoch === this.epoch) {
        this.refreshing = false
        if (this.dirty) {
          this.dirty = false
          this.schedule()
        }
      }
    }
  }
  async get<T>(path: string, signal?: AbortSignal) {
    const scope = this.controller.signal
    return this.request<T>(
      pathFor(this.data.space) + path,
      'GET',
      undefined,
      signal ? AbortSignal.any([scope, signal]) : scope,
    )
  }
  async post<T>(path: string, body: object, timeoutMs = 20_000) {
    if (this.data.lobby?.readOnly) throw new Error('工作室当前只读。')
    if (this.data.network !== 'online') throw new Error('请等待重新连接。')
    const epoch = this.epoch
    const output = await this.request<T>(
      pathFor(this.data.space) + path,
      'POST',
      body,
      this.controller.signal,
      timeoutMs,
    )
    if (epoch !== this.epoch) throw new Error('已切换办公室，请在原办公室核对操作。')
    return output
  }
  async inspect(root: string) {
    return this.request<{
      base: string
      dirty: boolean
      project?: import('../../../packages/shared/project.js').ProjectConfig
    }>(pathFor(this.data.space) + '/roots/' + root, 'GET', undefined, this.controller.signal)
  }
  async command(path: string, body: object, method = 'POST', commandId = crypto.randomUUID()) {
    if (this.data.lobby?.readOnly) throw new Error('数据升级未完成，目前仅可查看。')
    if (this.data.network !== 'online') throw new Error('请等待重新连接。')
    const epoch = this.epoch,
      space = this.data.space
    const url = path === 'create' ? '/api/workspaces' : pathFor(space) + path
    const fingerprint = JSON.stringify([url, method, body])
    const key = this.intents.get(fingerprint) ?? commandId
    if (this.intents.size >= 64) this.intents.delete(this.intents.keys().next().value!)
    this.intents.set(fingerprint, key)
    try {
      const result = await this.request<{ id: string }>(
        url,
        method,
        { ...body, commandId: key },
        this.controller.signal,
      )
      this.intents.delete(fingerprint)
      if (epoch !== this.epoch) throw new Error('已切换办公室，请在原办公室核对操作。')
      return result.id
    } catch (error) {
      if (!(error instanceof TransportError)) this.intents.delete(fingerprint)
      throw error
    } finally {
      if (epoch === this.epoch) await this.refresh()
    }
  }
}
export const client = new Session()
// A link pasted over an open workspace may be a same-document navigation.
// Restart the UI so the previous identity's dialogs and selections are gone.
if (typeof window !== 'undefined') {
  const sync = () => client.syncVisibility()
  document.addEventListener('visibilitychange', sync)
  window.addEventListener('offline', sync)
  window.addEventListener('online', sync)
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) sync()
  })
  window.addEventListener('hashchange', () => {
    if (new URLSearchParams(location.hash.slice(1)).has('entry')) location.reload()
  })
}
export function useStudio() {
  return useSyncExternalStore(client.subscribe, client.current)
}
// Exactly one detail view is mounted in the studio at a time.
export function useDetail(id?: string) {
  const { office } = useStudio()
  useEffect(() => {
    if (!id) return
    client.watch(id)
    return () => client.watch()
  }, [office?.workspace.id, id])
  return !id || id === office?.sync.detail
}
export function useHistory(required: boolean) {
  const { office, paging, network } = useStudio()
  const before = office?.sync.before
  useEffect(() => {
    if (!required) return
    client.fullHistory = true
    return () => {
      client.fullHistory = false
    }
  }, [required])
  useEffect(() => {
    if (required && before && !paging && network === 'online') client.more()
  }, [before, paging, network, required])
  return required && !!before
}
export function useAction() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  return {
    busy,
    error,
    clear: () => setError(''),
    act: async (action: () => Promise<unknown>) => {
      if (busy) return
      setBusy(true)
      setError('')
      try {
        await action()
      } catch (e) {
        setError(err(e))
      } finally {
        setBusy(false)
      }
    },
  }
}
