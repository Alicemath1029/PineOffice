import { Component, lazy, Suspense, useEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowsClockwiseIcon } from '@phosphor-icons/react'
import { useStudio, client } from './client.js'
import { Logo, Warning } from './ui.js'
import './style.css'
import './mobile.css'

const Studio = lazy(() => import('./main.js'))

function App() {
  const state = useStudio()
  useEffect(() => {
    void client.boot()
  }, [])
  if (!state.office || !state.lobby)
    return (
      <div className="welcome">
        <section>
          <Logo />
          {state.error ? (
            <>
              <h1>{state.network === 'locked' ? '需要登录入口' : '连接未完成'}</h1>
              <Warning text={state.error} />
              {location.protocol === 'https:' ? (
                <form
                  className="stack"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const field = event.currentTarget.elements.namedItem('link') as HTMLInputElement
                    const link = field.value
                    field.value = ''
                    void client.boot(link)
                  }}
                >
                  <p>向管理员申请一次性入口，或使用项目所有者提供的访问链接。</p>
                  <label>
                    本站访问链接
                    <input
                      name="link"
                      type="password"
                      autoComplete="off"
                      required
                      maxLength={512}
                      placeholder={location.host + ' 的完整链接'}
                    />
                  </label>
                  <button className="primary">打开工作室</button>
                </form>
              ) : (
                <p>
                  在项目目录执行 <code>pnpm start --open</code>，或返回已连接的浏览器窗口。
                </p>
              )}
              <button className="primary" onClick={() => void client.boot()}>
                <ArrowsClockwiseIcon />
                重新连接
              </button>
            </>
          ) : (
            <p>正在打开办公室…</p>
          )}
        </section>
      </div>
    )
  return (
    <Suspense
      fallback={
        <div className="boot">
          <Logo /> 正在加载工作台…
        </div>
      }
    >
      <Studio key={state.space} s={state.office} lobby={state.lobby} />
    </Suspense>
  )
}
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <div className="welcome">
        <section>
          <Logo />
          <h2>界面暂时无法加载</h2>
          <p>重新载入可以恢复工作台。运行中的任务会继续执行。</p>
          <button className="primary" onClick={() => location.reload()}>
            重新载入
          </button>
        </section>
      </div>
    ) : (
      this.props.children
    )
  }
}
createRoot(document.getElementById('root')!).render(
  <Guard>
    <App />
  </Guard>,
)
