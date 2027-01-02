import { useEffect, useState } from 'react'
import {
  ArrowSquareOutIcon,
  CheckCircleIcon,
  CodeIcon,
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
  defaultProject,
  engineeringConfig,
  projectCaseLabel,
  projectNodeImage,
  projectSchema,
} from '../../../packages/shared/project.js'
import { client, pathFor, useAction, useStudio } from './client.js'
import { Modal, Warning } from './ui.js'
import { EngineeringSummary } from './engineering.js'
import './preview.css'

type Saved = { config: ProjectConfig; run: PreviewRun | null }
type Head = { base: string; dirty: boolean }
const failure = (e: unknown) => (e instanceof Error ? e.message : '无法加载仓库信息，请稍后重试。')

function parseBundle(json: string) {
  if (!json.trim()) return
  try {
    const parsed = engineeringConfig.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : undefined
  } catch {
    // A partial paste must never fall back to the previous configuration.
  }
}

export function Preview({ s, close }: { s: Snapshot; close: () => void }) {
  const roots = s.roots.filter((r) => !r.sample && r.available)
  const [selected, setSelected] = useState('')
  const root = roots.find((r) => r.id === selected) ?? roots.find((r) => r.isPrimary) ?? roots[0]
  return (
    <Modal title="项目预览" close={close} wide>
      <div className="pad stack preview-panel">
        {!root ? (
          <div className="hint">请在仓库设置里连接一个已授权的项目。内置样例使用固定的验收条件。</div>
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
  const [engineering, selectEngineering] = useState(false)
  const [savedEngineering, setSavedEngineering] = useState(false)
  const [bundle, editBundle] = useState('')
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
        const setup = saved.config.engineering
        setConfig(setup ? { ...defaultProject(), version: saved.config.version } : saved.config)
        selectEngineering(!!setup)
        setSavedEngineering(!!setup)
        editBundle(setup ? JSON.stringify(setup, null, 2) : '')
        setTrusted(false)
        setNotice('')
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
  const local = studio.lobby?.storage === 'layerfs' && !studio.lobby.remote && studio.lobby.planningEnabled
  const candidate = engineering ? parseBundle(bundle) : undefined
  const requiresTrust = engineering || savedEngineering
  const locked =
    (savedEngineering && !local) ||
    !!studio.lobby?.account ||
    !!studio.lobby?.readOnly ||
    studio.network !== 'online' ||
    s.workspace.status === 'archived'
  const busy = !!pending || action.busy,
    scripts = c.build || c.test || !!c.renderScripts
  function resetTrust() {
    action.clear()
    setNotice('')
    setTrusted(false)
  }
  function patch(next: Partial<ProjectConfig>) {
    resetTrust()
    const config = { ...c, ...next }
    if (!config.build && !config.test) delete config.npmLockDigest
    if (!config.pages.length) delete config.renderScripts
    setConfig(config)
  }
  function page(index: number, next: Partial<ProjectPage>) {
    patch({ pages: c.pages.map((p, i) => (i === index ? { ...p, ...next } : p)) })
  }
  function submit(preview: boolean, base: string) {
    void action.act(async () => {
      setNotice('')
      const value = projectSchema.safeParse(
        engineering
          ? { ...defaultProject(), version: c.version, enabled: true, pages: [], engineering: candidate }
          : { ...c, enabled: preview || c.enabled },
      )
      if (!value.success) throw new Error(value.error.issues[0].message)
      if ((requiresTrust || (scripts && value.data.enabled)) && !trusted)
        throw new Error('请先确认信任此仓库并允许隔离执行。')
      const input = {
        config: value.data,
        confirmContainer: trusted,
        ...(requiresTrust ? { expectedBase: base } : {}),
        ...(value.data.npmLockDigest ? { confirmNpmCache: true, expectedBase: base } : {}),
      }
      if (preview) {
        const next = await client.command(path + '/run', { ...input, expectedBase: base })
        setRun(null)
        setPending(next)
      } else {
        await client.command(path, input)
        setConfig({ ...(engineering ? c : value.data), version: c.version + 1 })
        setSavedEngineering(engineering)
        if (requiresTrust) setTrusted(false)
        setNotice(
          '已保存方案 v' +
            (c.version + 1) +
            (value.data.enabled ? '，后续派单采用新条件。' : '，自动验收已关闭。'),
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
        <fieldset className="stack" hidden={!local && !engineering} disabled={busy || locked}>
          {local && (
            <div className="segmented" role="group" aria-label="验收类型">
              {[false, true].map((useEngineeringChecks) => (
                <button
                  key={String(useEngineeringChecks)}
                  type="button"
                  aria-pressed={engineering === useEngineeringChecks}
                  onClick={() => {
                    if (engineering === useEngineeringChecks) return
                    resetTrust()
                    selectEngineering(useEngineeringChecks)
                  }}
                >
                  {useEngineeringChecks ? '工程验收' : '常规验收'}
                </button>
              ))}
            </div>
          )}
          {engineering && (
            <>
              <div className="stack tight">
                <strong>Node.js 工程 · 断网容器</strong>
                <p className="sub">
                  用可信基线准备依赖镜像。验收时只使用本机固定镜像，在隔离副本中运行检查。
                </p>
                <p className="sub">
                  自动写入前，在「项目隔离」选择「容器快照与提议试写」。建议 2 核 CPU、2048 MiB 内存、384
                  MiB 工作区和 180 秒超时。
                </p>
                {local && (
                  <details className="sub">
                    <summary>如何准备工程配置？</summary>
                    <p>
                      在 PineOffice
                      源码目录运行以下命令，将路径替换为已审核的项目副本，按项目脚本调整检查项。工程验收须包含构建与测试。
                    </p>
                    <code>
                      node --import tsx scripts/prepare-engineering.mjs ./trusted-snapshot --checks
                      typecheck,build,test [--web web-checks.json]
                    </code>
                    <p>
                      如需先运行指定的基线测试，再运行新增 Node.js 测试，请追加
                      <code> --test tests/example.test.ts --include-new-tests</code>
                      ，并替换为基线中的实际测试路径。
                    </p>
                    <p>准备时可能访问公开 npm 源。只粘贴脚本输出的配置，不要粘贴凭据。</p>
                  </details>
                )}
              </div>
              {local ? (
                <label>
                  工程配置 JSON
                  <textarea
                    rows={5}
                    maxLength={16384}
                    spellCheck={false}
                    value={bundle}
                    placeholder="粘贴包含 image、digest 和 checks 的配置"
                    onChange={(e) => {
                      resetTrust()
                      editBundle(e.target.value)
                    }}
                  />
                </label>
              ) : (
                <p className="notice">请在本机查看和修改工程验收方案。</p>
              )}
              {candidate ? (
                <EngineeringSummary config={candidate} />
              ) : (
                bundle.trim() && (
                  <Warning text="配置无效，请核对镜像 ID、摘要和检查项。须包含构建与测试，不能重复。" />
                )
              )}
            </>
          )}
        </fieldset>
        <fieldset className="stack" hidden={engineering} disabled={engineering || busy || locked}>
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
              {!savedEngineering && (
                <label className="check">
                  <input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
                  信任此仓库并允许隔离执行
                </label>
              )}
            </div>
          )}
        </fieldset>
        {requiresTrust && local && (
          <div className="hint stack tight engineering-summary">
            <p>
              基线版本 <code>{head.base}</code>
            </p>
            <p>
              {engineering
                ? '预览将运行基线代码。保存后，后续工单会在固定环境中执行候选代码和测试。'
                : '保存将停用工程验收并替换为当前方案。已安排的任务可能需要重新授权。'}
            </p>
            <label className="check">
              <input
                type="checkbox"
                checked={trusted}
                disabled={locked || busy || (engineering && !candidate)}
                onChange={(e) => setTrusted(e.target.checked)}
              />
              {engineering ? '已核对基线和镜像，信任并允许隔离执行' : '同意替换工程验收方案并授权所选检查'}
            </label>
          </div>
        )}
        <Warning text={action.error} />
        {notice && (
          <span className="preview-pass" role="status">
            {notice}
          </span>
        )}
        <div className="actions">
          <button
            className="secondary"
            disabled={locked || busy || (requiresTrust && !trusted)}
            onClick={() => submit(false, head.base)}
          >
            <FloppyDiskIcon />
            保存方案
          </button>
          <button
            className="primary"
            disabled={locked || busy || (requiresTrust && !trusted) || s.workspace.status !== 'active'}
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
            {engineering ? (
              <CodeIcon size={47} weight="duotone" />
            ) : (
              <ImageIcon size={47} weight="duotone" />
            )}
            <strong>还没有预览记录</strong>
            <p>按当前方案运行一次预览。你可以先看结果，再决定是否保存到后续工单。</p>
            {!engineering && (
              <span>
                <DesktopIcon />
                1440 × 900 <DeviceMobileIcon />
                390 × 844
              </span>
            )}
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
        {run.config.engineering && <EngineeringSummary config={run.config.engineering} />}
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
