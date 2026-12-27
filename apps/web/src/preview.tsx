import { useEffect, useState } from 'react'
import {
  ArrowSquareOutIcon,
  CheckCircleIcon,
  DesktopIcon,
  DeviceMobileIcon,
  FloppyDiskIcon,
  GitBranchIcon,
  ImageIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import type { Snapshot } from '../../../packages/shared/index.js'
import {
  type ProjectConfig,
  type ProjectPage,
  type PreviewRun,
  blankPage,
  projectCaseLabel,
  projectNodeImage,
  projectSchema,
} from '../../../packages/shared/project.js'
import { client, pathFor, useAction, useStudio } from './client.js'
import { Modal, Warning } from './ui.js'
import './preview.css'

type Saved = { config: ProjectConfig; run: PreviewRun | null }
type Head = { base: string; dirty: boolean }
const failure = (e: unknown) => (e instanceof Error ? e.message : '无法加载仓库信息，请稍后重试。')

export function Preview({ s, close }: { s: Snapshot; close: () => void }) {
  const roots = s.roots.filter((r) => !r.sample && r.available)
  const [selected, setSelected] = useState('')
  const root = roots.find((r) => r.id === selected) ?? roots.find((r) => r.isPrimary) ?? roots[0]
  return (
    <Modal title="项目预览" close={close} wide>
      <div className="pad stack preview-panel">
        {!root ? (
          <div className="hint">请在仓库设置里连接一个已授权的 Git 仓库。内置样例使用固定的验收条件。</div>
        ) : (
          <>
            <div className="preview-bar">
              <label className="row">
                <GitBranchIcon size={19} />
                仓库
                <select value={root.id} aria-label="预览仓库" onChange={(e) => setSelected(e.target.value)}>
                  {roots.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} · {r.accessMode === 'write' ? '可写' : '只读'}
                    </option>
                  ))}
                </select>
              </label>
              <span className="sub">只检查已提交的内容，预览不写回仓库。</span>
            </div>
            <Editor key={s.workspace.id + root.id} id={root.id} s={s} />
          </>
        )}
      </div>
    </Modal>
  )
}

function Editor({ s, id }: { s: Snapshot; id: string }) {
  const studio = useStudio(),
    action = useAction()
  const path = '/roots/' + encodeURIComponent(id) + '/preview'
  const [config, setConfig] = useState<ProjectConfig>()
  const [head, setHead] = useState<Head>()
  const [run, setRun] = useState<PreviewRun | null>(null)
  const [trusted, setTrusted] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [pending, setPending] = useState('')
  useEffect(() => {
    let active = true
    Promise.all([client.get<Saved>(path), client.inspect(id)])
      .then(([saved, baseline]) => {
        if (!active) return
        setHead(baseline)
        setConfig(saved.config)
        setRun(saved.run)
        setPending(saved.run?.status === 'running' ? saved.run.id : '')
        setError('')
      })
      .catch((e) => {
        if (active) setError(failure(e))
      })
    return () => {
      active = false
    }
  }, [id, path, reload])
  useEffect(() => {
    if (!pending) return
    let active = true,
      timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const { run } = await client.get<Saved>(path)
        if (!active) return
        setRun(run)
        if (run?.status === 'running') timer = setTimeout(poll, 950)
        else setPending('')
      } catch (e) {
        if (active) {
          setError(failure(e))
          setPending('')
        }
      }
    }
    void poll()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [path, pending])
  if (error)
    return (
      <div className="stack tight">
        <Warning text={error} />
        <button
          className="secondary"
          onClick={() => {
            setError('')
            setReload((n) => n + 1)
          }}
        >
          重新加载
        </button>
      </div>
    )
  if (!config || !head)
    return (
      <p className="hint" role="status">
        正在读取仓库基线…
      </p>
    )

  const c = config
  const locked =
    !!studio.lobby?.account ||
    !!studio.lobby?.readOnly ||
    studio.network !== 'online' ||
    s.workspace.status === 'archived'
  const busy = !!pending || action.busy,
    scripts = c.build || c.test || !!c.renderScripts
  function patch(next: Partial<ProjectConfig>) {
    action.clear()
    setNotice('')
    const config = { ...c, ...next }
    if (!config.build && !config.test) delete config.npmLockDigest
    if (!config.pages.length) delete config.renderScripts
    setConfig(config)
    setTrusted(false)
  }
  function page(index: number, next: Partial<ProjectPage>) {
    patch({ pages: c.pages.map((p, i) => (i === index ? { ...p, ...next } : p)) })
  }
  function submit(preview: boolean, base: string) {
    void action.act(async () => {
      setNotice('')
      const value = projectSchema.safeParse({ ...c, enabled: preview || c.enabled })
      if (!value.success) throw new Error(value.error.issues[0].message)
      if (scripts && value.data.enabled && !trusted) throw new Error('请先确认信任此仓库并允许隔离执行。')
      const input = {
        config: value.data,
        confirmContainer: trusted,
        ...(value.data.npmLockDigest ? { confirmNpmCache: true, expectedBase: base } : {}),
      }
      if (preview) {
        const next = await client.command(path + '/run', { ...input, expectedBase: base })
        setRun(null)
        setPending(next)
      } else {
        await client.command(path, input)
        setConfig({ ...value.data, version: c.version + 1 })
        setNotice(
          '已保存方案 v' + (c.version + 1) + (c.enabled ? '，后续派单采用新条件。' : '，自动验收已关闭。'),
        )
      }
    })
  }
  return (
    <div className="preview-workbench">
      <div className="stack preview-editor">
        <div className="preview-bar">
          <h3>验收方案</h3>
          <span className="sub">{c.version ? 'v' + c.version : '未保存'}</span>
        </div>
        <fieldset className="stack" disabled={busy || locked}>
          <div className="stack tight">
            <div className="row preview-tools">
              <label className="check">
                <input
                  type="checkbox"
                  checked={c.build}
                  onChange={(e) => {
                    const build = e.target.checked
                    patch({ build, directory: build && c.directory === '.' ? 'dist' : c.directory })
                  }}
                />
                npm run build
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={c.test}
                  onChange={(e) => patch({ test: e.target.checked })}
                />
                npm test
              </label>
            </div>
            {!!c.pages.length && (
              <label>
                静态目录
                <input
                  value={c.directory}
                  maxLength={150}
                  placeholder="根目录填 . 或填写 dist 等相对路径"
                  onChange={(e) => patch({ directory: e.target.value })}
                />
              </label>
            )}
          </div>
          {!!c.pages.length && (
            <>
              <label className="check">
                <input
                  type="checkbox"
                  checked={!!c.renderScripts}
                  onChange={(e) => patch({ renderScripts: e.target.checked })}
                />
                允许在离线浏览器执行本地页面脚本
              </label>
              <p className="sub">
                默认只渲染本地
                HTML、样式、图片与字体。动态页面可开启脚本，外部资源、后端接口和服务工作线程仍受限。
              </p>
            </>
          )}
          {c.pages.map((p, i) => (
            <div key={i} className="preview-page stack tight">
              <div className="preview-bar">
                <strong>页面 {i + 1}</strong>
                <button
                  type="button"
                  className="icon"
                  aria-label={'移除页面 ' + (i + 1)}
                  onClick={() =>
                    patch({
                      pages: c.pages.filter((_, n) => n !== i),
                      directory: c.directory.trim() || '.',
                    })
                  }
                >
                  <TrashIcon size={17} />
                </button>
              </div>
              <div className="preview-fields">
                <label>
                  页面路径
                  <input
                    aria-label={'页面路径 ' + (i + 1)}
                    value={p.route}
                    maxLength={200}
                    placeholder="/about/"
                    onChange={(e) => page(i, { route: e.target.value })}
                  />
                </label>
                <label>
                  目标元素
                  <input
                    aria-label={'目标元素 ' + (i + 1)}
                    value={p.selector}
                    maxLength={180}
                    placeholder="h1 或 .title"
                    onChange={(e) => page(i, { selector: e.target.value })}
                  />
                </label>
              </div>
              <label>
                包含文案
                <input
                  aria-label={'包含文案 ' + (i + 1)}
                  value={p.text}
                  maxLength={180}
                  placeholder="选填，检查目标元素内的可见文本"
                  onChange={(e) => page(i, { text: e.target.value })}
                />
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={p.noOverflow}
                  onChange={(e) => page(i, { noOverflow: e.target.checked })}
                />
                检查页面和目标元素水平溢出
              </label>
            </div>
          ))}
          {c.pages.length < 4 && (
            <button className="link" onClick={() => patch({ pages: [...c.pages, blankPage()] })}>
              <PlusIcon />
              添加页面
            </button>
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={c.enabled}
              onChange={(e) => patch({ enabled: e.target.checked })}
            />
            后续工单启用这套验收条件
          </label>
          {scripts && (
            <div className="hint stack tight">
              {c.renderScripts && (
                <p>
                  本次预览或启用后的自动验收会运行页面中的脚本，包括工单改动后的版本。只允许你信任的代码。
                </p>
              )}
              {(c.build || c.test) && (
                <>
                  <p>
                    使用本机 Docker 中的 Node
                    24，断网执行所选脚本。默认只安装仓库内锁定的本地依赖。预览和自动验收均可运行仓库中的代码。
                  </p>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!c.npmLockDigest}
                      onChange={(e) => {
                        if (!e.target.checked) {
                          patch({ npmLockDigest: undefined })
                          return
                        }
                        void action.act(async () => {
                          const lock = await client.post<{ digest: string; count: number }>(
                            path + '/npm-lock',
                            { expectedBase: head.base },
                          )
                          patch({ npmLockDigest: lock.digest })
                          setNotice('锁文件含 ' + lock.count + ' 个安装包，运行时将逐包核验。')
                        })
                      }}
                    />
                    允许从本机 npm 缓存读取锁定依赖
                  </label>
                  {c.npmLockDigest && (
                    <p className="sub">
                      已绑定 package-lock.json · {c.npmLockDigest.slice(0, 12)}
                      。修改锁文件后须重新勾选授权。
                    </p>
                  )}
                  <details>
                    <summary>缓存范围与隐私</summary>
                    <p>
                      仅按已提交的 v2 或 v3 锁文件，从 ~/.npm 只读提取 npm 官方源的 SHA-512 安装包。
                      项目脚本可读取容器内安装的依赖。不会挂载缓存目录、发送登录凭据或联网补包。
                      安装时禁用生命周期脚本。保存并启用方案后，后续工单验证也会沿用该授权。
                    </p>
                    <p>
                      最多 512 个包，单包 16 MiB，合计 32
                      MiB。请先在本机准备好完整缓存。暂不支持私有源、别名或工作区链接。
                    </p>
                  </details>
                  <details>
                    <summary>准备固定版本镜像</summary>
                    <code>docker pull {projectNodeImage}</code>
                  </details>
                </>
              )}
              <label className="check">
                <input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
                信任此仓库并允许隔离执行
              </label>
            </div>
          )}
        </fieldset>
        <Warning text={action.error} />
        {notice && (
          <span className="preview-pass" role="status">
            {notice}
          </span>
        )}
        <div className="actions">
          <button className="secondary" disabled={locked || busy} onClick={() => submit(false, head.base)}>
            <FloppyDiskIcon />
            保存方案
          </button>
          <button
            className="primary"
            disabled={locked || busy || s.workspace.status !== 'active'}
            onClick={() => submit(true, head.base)}
          >
            <PlayIcon weight="fill" />
            {pending ? '预览中…' : '运行预览'}
          </button>
        </div>
        {s.workspace.status !== 'active' && <p className="sub">办公室恢复派单后可运行预览。</p>}
      </div>
      <section className="preview-results stack">
        <div className="preview-bar">
          <h3>基线预览</h3>
          <code>HEAD · {head.base.slice(0, 8)}</code>
        </div>
        {head.dirty && <p className="sub">工作区有未提交的修改，本次预览不包含这些修改。</p>}
        {pending ? (
          <p className="hint" role="status">
            正在检查隔离副本。关闭面板后仍会继续运行。
          </p>
        ) : run ? (
          <Report key={run.id} prefix={pathFor(s.workspace.id) + path + '/' + run.id + '/'} run={run} />
        ) : (
          <div className="preview-empty">
            <ImageIcon size={47} weight="duotone" />
            <strong>还没有预览记录</strong>
            <p>按当前方案运行一次预览。你可以先看结果，再决定是否保存到后续工单。</p>
            <span>
              <DesktopIcon />
              1440 × 900 <DeviceMobileIcon />
              390 × 844
            </span>
          </div>
        )}
      </section>
    </div>
  )
}

function Report({ run, prefix }: { run: PreviewRun; prefix: string }) {
  const [selected, setSelected] = useState(''),
    [missing, setMissing] = useState(false)
  const item =
    run.results.find((r) => r.screenshot && r.name === selected) ?? run.results.find((r) => r.screenshot)
  return (
    <div className="stack tight">
      <div role="status">
        <strong>{run.message}</strong>
        <small>
          {new Date(run.createdAt).toLocaleString('zh-CN')} · 提交 {run.base.slice(0, 8)}
        </small>
      </div>
      {item && (
        <a
          className="preview-image"
          href={prefix + item.name}
          target="_blank"
          rel="noreferrer"
          aria-label="查看原图"
        >
          {missing ? (
            <span>截图不可用，请重新预览。</span>
          ) : (
            <img
              alt={projectCaseLabel(item.name) + '截图'}
              src={prefix + item.name}
              onError={() => setMissing(true)}
            />
          )}
          <span>
            <ArrowSquareOutIcon />
            查看原图
          </span>
        </a>
      )}
      {run.results.map((r) => {
        const passed = r.status === 'passed',
          Icon = passed ? CheckCircleIcon : WarningCircleIcon
        const label = (
          <>
            <Icon className={passed ? 'preview-pass' : 'preview-fail'} size={19} weight="fill" />
            <span>
              {projectCaseLabel(r.name)} · {passed ? '通过' : r.status === 'error' ? '异常' : '未通过'}
              <small>{r.message.replace(/^\d+ × \d+ · /, '')}</small>
            </span>
          </>
        )
        return r.screenshot ? (
          <button
            key={r.name}
            className="preview-result"
            aria-pressed={item?.name === r.name}
            onClick={() => {
              setSelected(r.name)
              setMissing(false)
            }}
          >
            {label}
          </button>
        ) : (
          <div key={r.name} className="preview-result">
            {label}
          </div>
        )
      })}
      <details className="sub">
        <summary>本次检查的条件</summary>
        <p>
          目录 {run.config.directory}
          {run.config.build ? ' · npm run build' : ''}
          {run.config.test ? ' · npm test' : ''}
          {run.config.renderScripts ? ' · 本地页面脚本' : ''}
        </p>
        {run.config.pages.map((p, i) => (
          <p key={i}>
            {i + 1}. {p.route} · {p.selector}
            {p.text ? ' · 含“' + p.text + '”' : ''}
            {p.noOverflow ? ' · 检查溢出' : ''}
          </p>
        ))}
      </details>
    </div>
  )
}
