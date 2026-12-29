import { useState, useEffect } from 'react'
import { client, useAction } from './client.js'
import { accountRoles, type Access } from '../../../packages/shared/access.js'
import type { Snapshot, Lobby } from '../../../packages/shared/index.js'
import { Modal, Warning, prettyTime } from './ui.js'

type List = { accounts: Access[]; recent: { name: string; route: string; at: number; status: number }[] }
export function Accounts({ s, lobby, close }: { s: Snapshot; lobby: Lobby; close: () => void }) {
  const [data, set] = useState<List>({ accounts: [], recent: [] })
  const [name, identify] = useState('')
  const [role, choose] = useState<Access['role']>('viewer')
  const [days, expire] = useState(7)
  const [link, share] = useState('')
  const [copied, done] = useState(false)
  const [message, warn] = useState('')
  const { act, busy, error } = useAction()
  useEffect(() => {
    if (lobby.account) return
    let closed = false
    void client.get<List>('/accounts').then(
      (x) => {
        if (!closed) set(x)
      },
      (e) => {
        if (!closed) warn(e.message)
      },
    )
    return () => {
      closed = true
    }
  }, [s.cursor, lobby.account])
  return (
    <Modal title="访问权限" close={close}>
      <div className="pad stack">
        {lobby.account ? (
          <>
            <h2>
              {lobby.account.name} · {accountRoles[lobby.account.role]}
            </h2>
            <p>
              你可以查看本项目的工单、员工、交付文件与讨论。
              {role === 'editor' || lobby.account.role === 'editor'
                ? '还可以新建、编辑和分配草稿，记录项目笔记和留言。'
                : ''}
            </p>
            <p className="sub">到期时间 {new Date(lobby.account.expiresAt).toLocaleString()}</p>
            <button className="secondary" onClick={() => act(() => client.signOut())}>
              退出登录
            </button>
          </>
        ) : (
          <>
            {lobby.remote && (
              <>
                <strong>所有者 · {location.host}</strong>
                <button className="secondary" disabled={busy} onClick={() => act(() => client.signOut())}>
                  退出此设备
                </button>
              </>
            )}
            <p className="hint">
              账号仅能访问「{s.workspace.name}
              」，包括项目代码、记录与交付物。协作者还可以管理草稿、添加笔记和留言。仅所有者能调用模型、审批、管理仓库或更改权限。
            </p>
            <form
              className="stack tight"
              onSubmit={(e) => {
                e.preventDefault()
                void act(async () => {
                  const issued = await client.post<{ key: string }>('/accounts', {
                    commandId: crypto.randomUUID(),
                    name: name.trim(),
                    role,
                    days,
                  })
                  share(location.origin + '/#entry=' + issued.key)
                  done(false)
                  identify('')
                  await client.refresh()
                })
              }}
            >
              <label>
                账号名称
                <input required maxLength={32} value={name} onChange={(e) => identify(e.target.value)} />
              </label>
              <div className="usage-fields">
                <label>
                  权限
                  <select value={role} onChange={(e) => choose(e.target.value as Access['role'])}>
                    <option value="viewer">访客 · 只读</option>
                    <option value="editor">协作者 · 编辑草稿</option>
                  </select>
                </label>
                <label>
                  有效天数
                  <input
                    type="number"
                    required
                    min={1}
                    max={365}
                    value={days}
                    onChange={(e) => expire(Number(e.target.value))}
                  />
                </label>
              </div>
              <button
                className="primary"
                disabled={busy || !name.trim() || s.workspace.status === 'archived'}
              >
                创建访问链接
              </button>
            </form>
            {link && (
              <div className="box stack tight">
                <strong>保密链接仅显示一次</strong>
                <p className="sub">
                  持有链接的人可在到期前登录。
                  {lobby.remote ? '仅发给受信任成员。' : '当前仅限本机，服务重启后域名或端口可能变化。'}
                </p>
                <input
                  type="password"
                  aria-label="访问链接"
                  readOnly
                  value={link}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <div className="actions">
                  <button className="link" onClick={() => share('')}>
                    隐藏
                  </button>
                  <button
                    className="secondary"
                    onClick={() =>
                      act(async () => {
                        await navigator.clipboard.writeText(link)
                        done(true)
                      })
                    }
                  >
                    {copied ? '已复制' : '复制链接'}
                  </button>
                </div>
              </div>
            )}
            {data.accounts.length > 0 && <h3>有效账号</h3>}
            {data.accounts.map((a) => (
              <div key={a.id} className="row">
                <span className="grow">
                  <strong>{a.name}</strong> · {accountRoles[a.role]}
                  <br />
                  <small className="sub">{new Date(a.expiresAt).toLocaleDateString()} 到期</small>
                </span>
                <button
                  className="link"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await client.command('/accounts/' + a.id + '/disable', {})
                      share('')
                    })
                  }
                >
                  撤销访问
                </button>
              </div>
            ))}
            {data.recent.length > 0 && <h3>最近写入请求</h3>}
            {data.recent.map((r, i) => (
              <small key={i} className="sub">
                {prettyTime(r.at)} · {r.name} · {r.route.split('/').at(-1)} ·{' '}
                {r.status < 400 ? '完成' : '未完成'}
              </small>
            ))}
          </>
        )}
        <Warning text={message || error} />
      </div>
    </Modal>
  )
}
