import { useStudio } from './client.js'
import { lazy, Suspense, type ComponentType } from 'react'
import {
  DatabaseIcon,
  FlaskIcon,
  TargetIcon,
  ShieldCheckIcon,
  KeyIcon,
  TrophyIcon,
  ChalkboardTeacherIcon,
  UsersThreeIcon,
  ArmchairIcon,
  CalendarDotsIcon,
  ChartLineUpIcon,
  BookOpenTextIcon,
  IdentificationCardIcon,
  GitBranchIcon,
  BrowsersIcon,
  KanbanIcon,
  FolderOpenIcon,
  CaretRightIcon,
} from '@phosphor-icons/react'
import type { Lobby, Snapshot } from '../../../packages/shared/index.js'
import { Modal } from './ui.js'

type FeatureProps = {
  s: Snapshot
  lobby: Lobby
  close: () => void
  open: (id: string) => void
  create: () => void
  initialId?: string
  initialTaskId?: string
  initialGoalId?: string
  halted?: boolean
}
type Module = {
  name: string
  description: string
  icon: typeof KanbanIcon
  view: ComponentType<FeatureProps>
}
const modules = {
  learning: {
    name: '策略改进',
    description: '评估验收顺序、限次试用与撤回',
    icon: FlaskIcon,
    view: lazy(() => import('./learning.js').then((m) => ({ default: m.Learning }))),
  },
  goals: {
    name: '研发目标',
    description: '规划依赖、授权执行与复核交付',
    icon: TargetIcon,
    view: lazy(() => import('./goals.js').then((m) => ({ default: m.Goals }))),
  },
  staff: {
    name: '员工档案',
    description: '招聘、换岗与执行权限',
    icon: IdentificationCardIcon,
    view: lazy(() => import('./staff.js').then((m) => ({ default: m.Staff }))),
  },
  experience: {
    name: '员工经验',
    description: '检索工作记录与交付经验',
    icon: BookOpenTextIcon,
    view: lazy(() => import('./usage.js').then((m) => ({ default: m.ExperienceLog }))),
  },
  usage: {
    name: '用量与预算',
    description: '模型用量、费用与调用限制',
    icon: ChartLineUpIcon,
    view: lazy(() => import('./usage.js').then((m) => ({ default: m.Usage }))),
  },
  schedule: {
    name: '定时任务',
    description: '安排一次性或周期性工单',
    icon: CalendarDotsIcon,
    view: lazy(() => import('./schedule.js').then((m) => ({ default: m.SchedulePanel }))),
  },
  decor: {
    name: '办公室装修',
    description: '家具、天气与灯光',
    icon: ArmchairIcon,
    view: lazy(() => import('./scene/Decorate.js').then((m) => ({ default: m.Decorate }))),
  },
  collab: {
    name: '团队协作',
    description: '拆单、分工与方案比选',
    icon: UsersThreeIcon,
    view: lazy(() => import('./collab.js').then((m) => ({ default: m.Collab }))),
  },
  meeting: {
    name: '会议室',
    description: '团队讨论、白板与决策',
    icon: ChalkboardTeacherIcon,
    view: lazy(() => import('./meeting.js').then((m) => ({ default: m.MeetingRoom }))),
  },
  growth: {
    name: '工作室年鉴',
    description: '晨报、成长与作品展厅',
    icon: TrophyIcon,
    view: lazy(() => import('./growth.js').then((m) => ({ default: m.Growth }))),
  },
  access: {
    name: '访问权限',
    description: '协作者、访客与登录链接',
    icon: KeyIcon,
    view: lazy(() => import('./access.js').then((m) => ({ default: m.Accounts }))),
  },
  isolation: {
    name: '项目隔离',
    description: '容器保护与资源限制',
    icon: ShieldCheckIcon,
    view: lazy(() => import('./isolation.js').then((m) => ({ default: m.Isolation }))),
  },
  maintenance: {
    name: '数据管理',
    description: '本地备份、恢复与清理',
    icon: DatabaseIcon,
    view: lazy(() => import('./maintenance.js').then((m) => ({ default: m.Maintenance }))),
  },
  versions: {
    name: '版本中心',
    description: '新建项目、下载源码与发布',
    icon: GitBranchIcon,
    view: lazy(() => import('./versions.js').then((m) => ({ default: m.Versions }))),
  },
  git: {
    name: 'Git 管理',
    description: '分支、提交与合并请求',
    icon: GitBranchIcon,
    view: lazy(() => import('./gitdesk.js').then((m) => ({ default: m.GitDesk }))),
  },
  preview: {
    name: '项目预览',
    description: '工程验收、构建与多页面截图',
    icon: BrowsersIcon,
    view: lazy(() => import('./preview.js').then((m) => ({ default: m.Preview }))),
  },
  board: {
    name: '工单看板',
    description: '优先级、子任务与成员工作量',
    icon: KanbanIcon,
    view: lazy(() => import('./board.js').then((m) => ({ default: m.Board }))),
  },
} satisfies Record<string, Module>
export type Panel = keyof typeof modules | 'center'
function panelAccess(lobby: Lobby) {
  const accountLinks: Partial<Record<Panel | 'manage', string>> = {
    access: '账号信息与退出登录',
    board: modules.board.description,
    collab: lobby.account?.role === 'viewer' ? '查阅工单讨论与执行组' : '讨论工单与委派成员',
    meeting: '查阅会议记录与决策',
    growth: modules.growth.description,
    experience: modules.experience.description,
  }
  const allowed = (id: Panel | 'manage') =>
    (id !== 'learning' || lobby.learningEnabled === true) &&
    (id !== 'goals' || (lobby.storage === 'layerfs' && !lobby.remote && !lobby.readOnly)) &&
    (id !== 'git' || lobby.storage !== 'layerfs') &&
    (id !== 'versions' || lobby.storage === 'layerfs') &&
    !(lobby.remote && ['maintenance', 'git', 'isolation'].includes(id)) &&
    (!lobby.account || Object.hasOwn(accountLinks, id))
  return { accountLinks, allowed }
}

export function projectShortcuts(lobby: Lobby) {
  const { allowed } = panelAccess(lobby)
  const ids = ['goals', 'board', 'collab', 'preview', 'versions', 'git', 'usage'] as const
  return ids.filter(allowed).map((id) => ({ id, name: modules[id].name, Icon: modules[id].icon }))
}

export function Center({
  panel,
  show,
  ...props
}: FeatureProps & { panel: Panel; show: (name: Panel | 'manage') => void }) {
  const { s, close } = props
  const { office } = useStudio()
  const { accountLinks, allowed } = panelAccess(props.lobby)
  if (panel !== 'center' && allowed(panel)) {
    const { view: View, name }: Module = modules[panel]
    return (
      <Suspense
        fallback={
          <Modal title={name} close={close}>
            <p className="pad">正在打开…</p>
          </Modal>
        }
      >
        <View {...props} />
      </Suspense>
    )
  }
  const links = {
    ...modules,
    manage: { name: '仓库管理', icon: FolderOpenIcon, description: '导入、授权与主目录设置' },
  }
  const groups = [
    ['任务与交付', ['goals', 'board', 'schedule', 'preview', 'versions', 'git', 'manage']],
    ['团队协作与经验', ['collab', 'meeting', 'staff', 'experience', 'growth', 'learning']],
    ['工作室管理', ['usage', 'isolation', 'access', 'maintenance', 'decor']],
  ] as const
  return (
    <Modal title="项目中心" close={close} wide>
      <div className="pad stack">
        <div>
          <h2>{s.workspace.name}</h2>
          <p className="sub">
            {s.employees.length} 位成员 · {s.roots.length} 个仓库 · {office?.sync.accepted ?? 0} 项已验收
          </p>
        </div>
        <div className="center-grid">
          {groups.map(([label, ids]) => {
            const items = ids.filter(allowed)
            if (!items.length) return null
            return (
              <section key={label}>
                <h3>{label}</h3>
                {items.map((id) => {
                  const { name, description, icon: Icon } = links[id]
                  return (
                    <button className="choice" key={id} aria-label={name} onClick={() => show(id)}>
                      <Icon size={21} />
                      <span className="grow">
                        <strong>{name}</strong>
                        <small>{props.lobby.account ? accountLinks[id] : description}</small>
                      </span>
                      <CaretRightIcon />
                    </button>
                  )
                })}
              </section>
            )
          })}
        </div>
      </div>
    </Modal>
  )
}
export const isPanel = (name: string | null): name is Panel =>
  name === 'center' || (name !== null && Object.hasOwn(modules, name))
