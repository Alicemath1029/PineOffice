import { Portrait } from './portrait.js'
import { useEffect, useState } from 'react'
import {
  ArrowClockwiseIcon,
  CheckIcon,
  CaretRightIcon,
  UserPlusIcon,
  UsersThreeIcon,
  PaintBrushIcon,
  RobotIcon,
  UserCircleIcon,
  ArrowRightIcon,
  ArchiveIcon,
} from '@phosphor-icons/react'
import type { Snapshot } from '../../../packages/shared/index.js'
import { teamLimit } from '../../../packages/shared/space.js'
import {
  capabilities,
  capabilityLabel,
  defaults,
  generalMember,
  staffSettings,
  hairColors,
  outfitColors,
  skillLabel,
  providerLabel,
  mcpLabel,
  toolLabel,
  type StaffSettings,
  type StaffList,
  type StaffProfile,
  type Appearance,
} from '../../../packages/shared/staff.js'
import { client, useStudio, useAction } from './client.js'
import { slotName } from './space.js'
import { Modal, Warning, live } from './ui.js'
import './staff.css'

type Template = Pick<StaffSettings, 'abilities' | 'personality' | 'tone' | 'prompt' | 'skills'> & {
  role: string
}
const templates: Template[] = [
  {
    role: generalMember,
    abilities: [capabilityLabel.reasoning, capabilityLabel.synthesis],
    skills: [],
    personality: '先弄清问题，明确哪些信息还需要确认',
    tone: '自然、直接',
    prompt: '根据本轮分工处理需求。简单问题直接答复，材料不足时说明缺口。',
  },
  {
    role: '调研分析师',
    abilities: [capabilityLabel.research, capabilityLabel.analysis, capabilityLabel.checking],
    skills: [],
    personality: '注重证据，善于发现数据矛盾',
    tone: '说明依据和不确定性',
    prompt: '在提供的材料范围内归纳现象，核对数据和结论，标出仍需外部核实的部分。',
  },
  {
    role: '活动策划',
    abilities: [capabilityLabel.planning, capabilityLabel.creative, '预算估算'],
    skills: [],
    personality: '重视参与者体验与可执行性',
    tone: '具体、有条理',
    prompt: '结合参与者、时间和经费提出活动步骤、备选方案和执行清单。',
  },
  {
    role: '内容编辑',
    abilities: [capabilityLabel.writing, capabilityLabel.editing, capabilityLabel.synthesis],
    skills: [],
    personality: '关注读者与表达场合',
    tone: '清楚、简练',
    prompt: '保留原意和关键事实，根据受众调整措辞与篇章结构。',
  },
  {
    role: '开发工程师',
    abilities: ['TypeScript', '接口设计', '缺陷修复'],
    skills: ['typescript', 'review'],
    personality: '注重细节，先复现问题再修改',
    tone: '简洁，先给结论',
    prompt: '实现可验证的小步改动，检查影响范围并说明验证结果。',
  },
  {
    role: '测试工程师',
    abilities: ['探索性测试', '回归测试', '故障分析'],
    skills: ['testing', 'review'],
    personality: '严谨，善于寻找边界条件',
    tone: '清晰，列出复现步骤',
    prompt: '说明测试环境、复现路径、预期和实际结果，区分已验证事实和推测。',
  },
  {
    role: '交付专员',
    abilities: ['交付检查', '版本记录', '风险评估'],
    skills: ['docs', 'testing'],
    personality: '可靠，重视证据和可追溯性',
    tone: '按结论、依据、风险分组',
    prompt: '逐项核对验收要求和证据，标明未完成的检查以及待确认事项。',
  },
  {
    role: '产品经理',
    abilities: ['需求分析', '拆分任务', '验收标准'],
    skills: ['planning', 'docs'],
    personality: '关注用户和业务目标',
    tone: '通俗直接，少用术语',
    prompt: '从用户目标出发，把需求拆分为有明确边界和验收条件的任务。',
  },
  {
    role: '界面设计师',
    abilities: ['响应式布局', '视觉设计', '无障碍'],
    skills: ['frontend', 'testing'],
    personality: '对易用性和视觉层次敏感',
    tone: '友好，给出具体理由',
    prompt: '检查不同尺寸下的布局、对比度、键盘可用性与加载、空白、失败等状态。',
  },
  {
    role: '技术写作者',
    abilities: ['技术文档', '使用指南', '术语校对'],
    skills: ['docs', 'review'],
    personality: '细心，关注读者的知识背景',
    tone: '自然、精炼',
    prompt: '用实际操作步骤解释功能，核对命令和界面文案，避免未经验证的承诺。',
  },
]
const dutyLabel = { test: '研发测试', delivery: '研发交付' }
const hairstyles = { bun: '丸子头', curl: '卷发', short: '短发', bob: '齐耳发' }
const outfits = { shirt: '衬衫', hoodie: '连帽衫', jacket: '夹克' }
const sections = [
  { name: '个人资料', Icon: UserCircleIcon },
  { name: '模型与工具', Icon: RobotIcon },
  { name: '外观', Icon: PaintBrushIcon },
]
const path = (id: string, action: string) => '/staff/' + id + '/' + action
const active = (profile: StaffProfile) => profile.retiredAt === null
const nextSeat = (team: StaffProfile[]) =>
  Array.from({ length: teamLimit }, (_, i) => String(i + 1).padStart(2, '0')).find(
    (key) => !team.some((p) => p.seatKey === key),
  ) ?? '01'
function settingsOf(p: StaffProfile): StaffSettings {
  const { abilities, skills, personality, tone, prompt, provider, model, tools, mcp, appearance } = p
  return { abilities, skills, personality, tone, prompt, provider, model, tools, mcp, appearance }
}
function Toggles<T extends string>({
  label,
  labels,
  selected,
  set,
}: {
  label: string
  labels: Record<T, string>
  selected: T[]
  set: (keys: T[]) => void
}) {
  return (
    <div className="crew-toggles" role="group" aria-label={label}>
      <strong>{label}</strong>
      <div>
        {(Object.keys(labels) as T[]).map((key) => {
          const checked = selected.includes(key)
          return (
            <button
              key={key}
              type="button"
              aria-pressed={checked}
              disabled={key === 'read'}
              onClick={() => set(checked ? selected.filter((k) => k !== key) : [...selected, key])}
            >
              {checked && <CheckIcon weight="bold" />}
              {labels[key]}
            </button>
          )
        })}
      </div>
    </div>
  )
}
function Colors({
  name,
  palette,
  value,
  change,
}: {
  name: string
  palette: string[]
  value: string
  change: (color: string) => void
}) {
  return (
    <div className="crew-palette">
      <strong>{name}</strong>
      <div>
        {palette.map((c, i) => (
          <button
            key={c}
            type="button"
            style={{ background: c }}
            aria-label={name + '配色 ' + (i + 1)}
            aria-pressed={c === value}
            onClick={() => change(c)}
          />
        ))}
        <input
          type="color"
          aria-label={'自定义' + name}
          value={value}
          onChange={(e) => change(e.target.value)}
        />
      </div>
    </div>
  )
}
type Shared = { s: Snapshot; team: StaffProfile[]; writable: boolean; saved: (newId?: string) => void }
function Duties({ s, team, writable, saved }: Shared) {
  const { act, busy, error } = useAction()
  const [version] = useState(s.workspace.version)
  const [test, chooseTest] = useState(team.find((p) => p.duties.includes('test'))?.id ?? '')
  const [delivery, chooseDelivery] = useState(team.find((p) => p.duties.includes('delivery'))?.id ?? '')
  const stale = version !== s.workspace.version
  const changed =
    !team.find((p) => p.id === test)?.duties.includes('test') ||
    !team.find((p) => p.id === delivery)?.duties.includes('delivery')
  const names = team.map((p) => (
    <option value={p.id} key={p.id}>
      {p.name} · {p.role}
    </option>
  ))
  return (
    <section className="crew-panel stack">
      <h2>协作分工</h2>
      <p className="sub">
        这里仅配置研发任务的测试和交付负责人，可由同一人兼任。已派发的步骤保留原负责人。通用任务按本次需求和成员能力分工。
      </p>
      <label>
        测试负责人
        <select value={test} onChange={(e) => chooseTest(e.target.value)}>
          {names}
        </select>
      </label>
      <label>
        交付负责人
        <select value={delivery} onChange={(e) => chooseDelivery(e.target.value)}>
          {names}
        </select>
      </label>
      <Warning text={stale ? '团队已更新，请重新打开分工。' : error} />
      <button
        className="primary"
        disabled={!writable || busy || stale || !changed}
        onClick={() =>
          void act(async () => {
            await client.command('/staff/duties', {
              workspaceVersion: version,
              testId: test,
              deliveryId: delivery,
            })
            saved()
          })
        }
      >
        保存分工
      </button>
    </section>
  )
}
type EditorProps = Shared & { profile?: StaffProfile; reload: () => void }
function ProfileEditor({ s, team, writable, saved, profile, reload }: EditorProps) {
  const { act, busy, error, clear } = useAction()
  const [initial] = useState(() => ({ profile, version: s.workspace.version }))
  const member = initial.profile
  const seat = member?.seatKey ?? nextSeat(team)
  const location = s.space
    ? slotName(s.space.slots.find((slot) => slot.employeeId === member?.id))
    : '工位 ' + seat
  const [section, show] = useState(0)
  const [name, rename] = useState(member?.name ?? '')
  const [role, setRole] = useState(member?.role ?? '')
  const displayRole = role.trim() || generalMember
  const [settings, edit] = useState(() => (member ? settingsOf(member) : defaults(seat)))
  const [abilities, setAbilities] = useState(settings.abilities.join('，'))
  const [template, pick] = useState('')
  const [successor, choose] = useState('')
  const [retiring, confirm] = useState(false)
  const stale = initial.version !== s.workspace.version || member?.version !== profile?.version
  const retired = member?.retiredAt != null
  const tasks = s.tasks.filter((t) => t.employeeId === member?.id)
  const running =
    !!member &&
    (s.runs.some((r) => r.employeeId === member.id && live(r)) || tasks.some((t) => t.status === 'active'))
  const open = tasks.some((t) => t.status === 'changes_requested' || t.status === 'in_review')
  const blocked = retired || running || busy || stale || !writable
  const draftCount = tasks.filter((t) => t.status === 'draft').length
  const tags = [
    ...new Set(
      abilities
        .split(/[,，、\n]/)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ]
  const selected = capabilities.filter((key) => tags.includes(capabilityLabel[key]))
  const parsed = staffSettings.safeParse({ ...settings, abilities: tags })
  const modified =
    !member ||
    member.name !== name.trim() ||
    member.role !== displayRole ||
    (parsed.success &&
      JSON.stringify(parsed.data) !== JSON.stringify(staffSettings.parse(settingsOf(member))))
  const appearance = settings.appearance
  function change(fields: Partial<StaffSettings>) {
    edit({ ...settings, ...fields })
  }
  function look(fields: Partial<Appearance>) {
    change({ appearance: { ...appearance, ...fields } })
  }
  function apply(value: string) {
    pick(value)
    if (value === '') return
    const { role, ...preset } = templates[Number(value)]
    setRole(role)
    setAbilities(preset.abilities.join('，'))
    change(preset)
  }
  function save() {
    if (blocked || !parsed.success || !modified || !name.trim()) return
    void act(async () => {
      const changes = {
        workspaceVersion: initial.version,
        name: name.trim(),
        role: displayRole,
        settings: parsed.data,
      }
      if (member) {
        await client.command(path(member.id, 'update'), { ...changes, expectedVersion: member.version })
        saved()
      } else saved(await client.command('/staff/hire', changes))
    })
  }
  return (
    <section className="crew-panel stack">
      <div className="crew-heading">
        <Portrait appearance={appearance} seat={seat} />
        <div>
          <small>{retired ? '离职档案' : member ? location : '招聘新成员'}</small>
          <h2>{name || '新员工'}</h2>
          <p>{displayRole}</p>
          {member?.duties.map((d) => (
            <span key={d}>{dutyLabel[d]}负责人</span>
          ))}
        </div>
      </div>
      {running && <p className="hint">有尚未完成的运行，结束后可以修改档案。</p>}
      {retired && member?.retiredAt && (
        <p className="hint">
          {new Date(member.retiredAt).toLocaleDateString('zh-CN')} 已离职。保留档案、历史工单和运行记录。
        </p>
      )}
      {stale && (
        <div className="stack tight">
          <Warning text="团队已更新，请重新载入后再修改。" />
          <button className="secondary" onClick={reload}>
            <ArrowClockwiseIcon />
            重新载入档案
          </button>
        </div>
      )}
      {retiring && member ? (
        <div className="stack">
          <h3>办理离职</h3>
          <p>
            将 {draftCount}{' '}
            张草稿和现有的职责交给接任者。已结束的工单、运行和个人记忆继续保留在原员工名下，工位将重新开放。
          </p>
          <label>
            接任者
            <select value={successor} onChange={(e) => choose(e.target.value)}>
              <option value="">请选择在职成员</option>
              {team
                .filter((p) => p.id !== member.id)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.role}
                  </option>
                ))}
            </select>
          </label>
          {open && <Warning text="请先处理待修改和待验收的工单。" />}
          <div className="actions">
            <button
              className="secondary"
              onClick={() => {
                confirm(false)
                clear()
              }}
            >
              返回档案
            </button>
            <button
              className="danger"
              disabled={blocked || open || !successor}
              onClick={() =>
                void act(async () => {
                  await client.command(path(member.id, 'retire'), {
                    workspaceVersion: initial.version,
                    expectedVersion: member.version,
                    successorId: successor,
                    confirmed: true,
                  })
                  saved()
                })
              }
            >
              确认离职并交接
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="crew-sections">
            {sections.map(({ name, Icon }, i) => (
              <button key={name} aria-pressed={section === i} onClick={() => show(i)}>
                <Icon />
                {name}
              </button>
            ))}
          </div>
          <fieldset disabled={blocked} className="crew-fields stack">
            {section === 0 && (
              <>
                <div className="crew-pair">
                  <label>
                    姓名
                    <input
                      maxLength={12}
                      placeholder="成员姓名"
                      value={name}
                      onChange={(e) => rename(e.target.value)}
                    />
                  </label>
                  <label>
                    {member ? '换岗模板' : '招聘模板'}
                    <select value={template} onChange={(e) => apply(e.target.value)}>
                      <option value="">自行设置</option>
                      {templates.map((t, i) => (
                        <option key={t.role} value={i}>
                          {t.role}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {member && !retired && (
                  <small>选择模板会替换岗位、能力、人格、语气、提示词和 Skills。保存后生效。</small>
                )}
                <div className="crew-pair">
                  <label>
                    岗位
                    <input
                      value={role}
                      maxLength={18}
                      placeholder="可选，默认通用成员"
                      onChange={(e) => setRole(e.target.value)}
                    />
                  </label>
                  <label>
                    能力
                    <input
                      value={abilities}
                      onChange={(e) => setAbilities(e.target.value)}
                      placeholder="用逗号分隔，最多 12 项"
                    />
                  </label>
                </div>
                <Toggles
                  label="通用任务专长"
                  labels={capabilityLabel}
                  selected={selected}
                  set={(keys) => {
                    const removed = selected.find((key) => !keys.includes(key))
                    const added = keys.find((key) => !selected.includes(key))
                    if (removed)
                      setAbilities(tags.filter((tag) => tag !== capabilityLabel[removed]).join('，'))
                    if (added) setAbilities([...tags, capabilityLabel[added]].join('，'))
                  }}
                />
                <small>
                  可直接填写其他能力。通用任务按专长、经验和当前负载分工，岗位名称和专长不会授予工具权限。
                </small>
                <div className="crew-pair">
                  <label>
                    人格
                    <input
                      value={settings.personality}
                      maxLength={160}
                      onChange={(e) => change({ personality: e.target.value })}
                    />
                  </label>
                  <label>
                    语气
                    <input
                      value={settings.tone}
                      maxLength={120}
                      onChange={(e) => change({ tone: e.target.value })}
                    />
                  </label>
                </div>
                <label>
                  工作提示词
                  <textarea
                    rows={3}
                    maxLength={2400}
                    value={settings.prompt}
                    placeholder="说明工作方式或交付要求，不要填写令牌和密码"
                    onChange={(e) => change({ prompt: e.target.value })}
                  />
                </label>
              </>
            )}
            {section === 1 && (
              <>
                <div className="crew-pair">
                  <label>
                    执行器
                    <select
                      value={settings.provider}
                      onChange={(e) =>
                        change({ provider: e.target.value as StaffSettings['provider'], model: '' })
                      }
                    >
                      {Object.entries(providerLabel).map(([id, label]) => (
                        <option key={id} value={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    模型
                    <input
                      maxLength={120}
                      placeholder="留空使用默认模型"
                      value={settings.model}
                      onChange={(e) => change({ model: e.target.value })}
                    />
                  </label>
                </div>
                <Toggles
                  label="Skills · 工作指引"
                  labels={skillLabel}
                  selected={settings.skills}
                  set={(skills) => change({ skills })}
                />
                <Toggles
                  label="工具权限"
                  labels={toolLabel}
                  selected={settings.tools}
                  set={(tools) => change({ tools })}
                />
                <small>读取项目为基础权限。执行时仍受工作室授权、仓库范围和审批约束。</small>
                <Toggles
                  label="MCP · 项目只读工具"
                  labels={mcpLabel}
                  selected={settings.mcp}
                  set={(mcp) => change({ mcp })}
                />
              </>
            )}
            {section === 2 && (
              <>
                <div className="crew-looks">
                  <Portrait appearance={appearance} seat={seat} />
                  <div className="stack">
                    <label>
                      发型
                      <select
                        value={appearance.hair}
                        onChange={(e) => look({ hair: e.target.value as Appearance['hair'] })}
                      >
                        {Object.entries(hairstyles).map(([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Colors
                      name="发色"
                      palette={hairColors}
                      value={appearance.hairColor}
                      change={(hairColor) => look({ hairColor })}
                    />
                    <label>
                      服装
                      <select
                        value={appearance.outfit}
                        onChange={(e) => look({ outfit: e.target.value as Appearance['outfit'] })}
                      >
                        {Object.entries(outfits).map(([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Colors
                      name="衣服颜色"
                      palette={outfitColors}
                      value={appearance.clothesColor}
                      change={(clothesColor) => look({ clothesColor })}
                    />
                  </div>
                </div>
                <button className="link" onClick={() => change({ appearance: defaults(seat).appearance })}>
                  <ArrowClockwiseIcon />
                  恢复默认外观
                </button>
              </>
            )}
          </fieldset>
          {!parsed.success && (
            <Warning
              text={
                parsed.error.issues.some((i) => i.path[0] === 'abilities')
                  ? '能力最多填写 12 项，每项不超过 38 个字符。'
                  : '请检查模型名称和输入内容。模型名称可用英文、数字、点、下划线和短横线。'
              }
            />
          )}
          {!retired && (
            <div className="crew-footer">
              {member && (
                <button
                  className="link"
                  disabled={blocked || team.length === 1}
                  title={team.length === 1 ? '至少保留一名员工' : '离职交接'}
                  onClick={() => {
                    confirm(true)
                    clear()
                  }}
                >
                  离职交接
                </button>
              )}
              <button
                className="primary"
                disabled={blocked || !name.trim() || !parsed.success || !modified}
                onClick={save}
              >
                {member ? <CheckIcon /> : <UserPlusIcon />}
                {member ? '保存档案' : '确认招聘'}
              </button>
            </div>
          )}
        </>
      )}
      <Warning text={error} />
    </section>
  )
}

type View = { mode: 'hire' | 'duties' } | { mode: 'member'; id: string }
export function Staff({ s, close, initialId }: { s: Snapshot; close: () => void; initialId?: string }) {
  const { network, lobby } = useStudio()
  const [people, store] = useState<StaffList>()
  const [view, navigate] = useState<View>({ mode: 'member', id: initialId ?? s.employees[0]?.id ?? '' })
  const [history, expand] = useState(false)
  const [revision, refresh] = useState(0)
  const [error, report] = useState('')
  const [notice, notify] = useState('')
  const w = s.workspace.id
  useEffect(() => {
    let active = true
    report('')
    void client.get<StaffList>('/staff').then(
      (list) => {
        if (active) store(list)
      },
      (e) => {
        if (active) report(e instanceof Error ? e.message : '读取员工档案失败。')
      },
    )
    return () => {
      active = false
    }
  }, [w, s.workspace.version, revision, network])
  const team = people?.profiles.filter(active) ?? []
  const limit = lobby?.dynamicEnabled ? teamLimit : 6
  const alumni = people?.profiles.filter((p) => !active(p)) ?? []
  const profile = view.mode === 'member' ? people?.profiles.find((p) => p.id === view.id) : undefined
  const writable =
    network === 'online' &&
    !lobby?.readOnly &&
    s.workspace.status !== 'archived' &&
    !error &&
    people?.workspaceVersion === s.workspace.version
  const select = (next: View) => {
    notify('')
    navigate(next)
  }
  const reload = () => {
    store(undefined)
    refresh(revision + 1)
  }
  const saved = (newId?: string) => {
    if (newId) navigate({ mode: 'member', id: newId })
    notify(
      view.mode === 'hire'
        ? '新成员已加入办公室'
        : view.mode === 'duties'
          ? '已更新分工'
          : '员工档案已更新',
    )
    reload()
  }
  const row = (p: StaffProfile) => (
    <button
      key={p.id}
      className="crew-member"
      aria-label={'查看档案 · ' + p.name}
      aria-pressed={p.id === profile?.id}
      onClick={() => select({ mode: 'member', id: p.id })}
    >
      <Portrait appearance={p.appearance} seat={p.seatKey} />
      <span>
        <strong>{p.name}</strong>
        <small>{p.role}</small>
      </span>
      <CaretRightIcon />
    </button>
  )
  return (
    <Modal title="员工档案" close={close} wide>
      {error && (
        <div className="pad stack">
          <Warning text={error} />
          <button className="link" onClick={reload}>
            重新载入
          </button>
        </div>
      )}
      {!people ? (
        !error && <p className="pad">正在读取员工档案…</p>
      ) : (
        <div className="crew-layout">
          <nav className="crew-list" aria-label="办公室成员">
            <div className="crew-caption">
              <strong>{s.workspace.name}</strong>
              <small>
                {team.length} / {limit} 在职
              </small>
            </div>
            <div className="crew-nav">{team.map(row)}</div>
            <div className="crew-actions">
              <button
                className="secondary"
                disabled={!writable || team.length >= limit}
                onClick={() => select({ mode: 'hire' })}
              >
                <UserPlusIcon />
                招聘员工
              </button>
              <button
                className="secondary"
                disabled={!team.length}
                onClick={() => select({ mode: 'duties' })}
              >
                <UsersThreeIcon />
                协作分工
              </button>
            </div>
            {!!alumni.length && (
              <>
                <button
                  className="link crew-history"
                  aria-expanded={history}
                  onClick={() => expand(!history)}
                >
                  <ArchiveIcon />
                  离职档案 · {alumni.length}
                  <ArrowRightIcon />
                </button>
                {history && <div className="crew-nav">{alumni.map(row)}</div>}
              </>
            )}
          </nav>
          <div>
            {notice && (
              <div className="crew-notice" role="status">
                <CheckIcon />
                {notice}
              </div>
            )}
            {view.mode === 'duties' ? (
              <Duties key={revision} s={s} team={team} writable={writable} saved={saved} />
            ) : view.mode === 'hire' || profile ? (
              <ProfileEditor
                key={(profile?.id ?? 'new') + revision}
                profile={profile}
                team={team}
                s={s}
                writable={writable}
                saved={saved}
                reload={reload}
              />
            ) : !team.length ? (
              <p className="pad">项目还没有成员。可以在这里招聘，或从新任务开始按需组队。</p>
            ) : (
              <p className="pad">成员不存在，请重新选择。</p>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
