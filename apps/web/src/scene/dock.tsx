import { useEffect, useRef, useState } from 'react'
import {
  ClipboardTextIcon,
  MonitorIcon,
  SmileyIcon,
  PlusIcon,
  PencilSimpleLineIcon,
  ListBulletsIcon,
  UsersThreeIcon,
  StackIcon,
} from '@phosphor-icons/react'
import type { Lobby, Task } from '../../../../packages/shared/index.js'
import { projectShortcuts, type Panel } from '../center.js'
import { Avatar } from '../ui.js'
import { SheetHandle } from './SheetHandle.js'
import type { OfficeSceneProps, ScenePerson } from './types.js'

type Interaction = NonNullable<OfficeSceneProps['reaction']>['kind']
const labels: Partial<Record<Panel, string>> = {
  goals: '目标',
  board: '看板',
  collab: '协作',
  preview: '预览',
  versions: '版本',
  git: 'Git',
}
const interactions = [
  ['coffee', '送咖啡'],
  ['net', '捕虫网'],
  ['hammer', '玩具锤'],
] as const

// Interactions stay local to this view. Switching stations dismisses the tray.
export function SceneDock({
  lobby,
  person,
  task,
  project,
  monitor,
  open,
  exit,
  create,
  react,
  prompt = '给团队安排一件事…',
  vacant,
  brief,
  team,
  tasks,
}: {
  lobby: Lobby
  person?: ScenePerson
  task?: Task
  project: (panel: Panel) => void
  monitor: (employee: string) => void
  open: (id: string) => void
  exit: () => void
  create?: () => void
  react: (kind: Interaction) => void
  prompt?: string
  vacant?: boolean
  brief: () => void
  team: () => void
  tasks: () => void
}) {
  const [visible, toggle] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const tray = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!visible) return
    const dismiss = (e: Event) => {
      if (
        e.target instanceof Node &&
        !tray.current?.contains(e.target) &&
        !anchor.current?.contains(e.target)
      )
        toggle(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      toggle(false)
      anchor.current?.focus()
    }
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('focusin', dismiss, true)
    window.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('focusin', dismiss, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [visible])
  return (
    <div
      className={'scene-dock' + (person ? ' at-desk' : '')}
      role="group"
      aria-label={person ? '工位操作' : '办公室工具'}
    >
      {person ? (
        <>
          <SheetHandle
            key={task?.id}
            label={task ? '展开工单' : '返回全景'}
            onExpand={task ? () => open(task.id) : undefined}
            onCollapse={exit}
          />
          <Avatar p={person} size={38} />
          <div className="dock-seat">
            <span>
              {person.name}
              {person.label && <small>{person.label}</small>}
            </span>
            <strong title={task?.title}>
              {person.historical && task && person.status === 'idle' && '上次 · '}
              {task?.title || person.role}
            </strong>
          </div>
          <button className="desk-open" onClick={() => monitor(person.id)}>
            <MonitorIcon />
            查看电脑
          </button>
          {task ? (
            <button onClick={() => open(task.id)}>
              <ClipboardTextIcon />
              查看工单
            </button>
          ) : (
            create && (
              <button onClick={create}>
                <ClipboardTextIcon />
                安排任务
              </button>
            )
          )}
        </>
      ) : (
        <>
          <button className="studio-icon" data-panel="team" aria-label="团队" title="团队" onClick={team}>
            <UsersThreeIcon />
          </button>
          <button className="studio-icon" data-panel="tasks" aria-label="工单" title="工单" onClick={tasks}>
            <StackIcon />
          </button>
          <i className="dock-divider" />
          {lobby.account?.role === 'viewer' ? (
            <button
              className="studio-prompt"
              aria-label="查看项目工单"
              title="查看项目工单"
              onClick={tasks}
            >
              <ListBulletsIcon />
              <span>查看项目工单</span>
            </button>
          ) : (
            <button
              className="studio-prompt"
              aria-label={prompt}
              title={prompt}
              disabled={!create}
              onClick={brief}
            >
              <PencilSimpleLineIcon />
              <span>{prompt}</span>
            </button>
          )}
        </>
      )}
      {person && <i className="dock-divider" />}
      {!vacant && (
        <button
          ref={anchor}
          className="dock-react"
          aria-label="互动"
          title="互动"
          aria-expanded={visible}
          onClick={() => toggle(!visible)}
        >
          <SmileyIcon />
          <span>互动</span>
          <small>互动</small>
        </button>
      )}
      {!vacant && visible && (
        <div ref={tray} className="float-group toys" role="group" aria-label="互动道具">
          {interactions.map(([key, label]) => (
            <button key={key} aria-label={label} title={label} onClick={() => react(key)}>
              <img draggable="false" alt="" width="34" height="34" src={'/portraits/' + key + '.png'} />
              <span>{label}</span>
            </button>
          ))}
          {!person && (
            <div className="project-tools">
              {projectShortcuts(lobby)
                .filter(({ id }) => labels[id])
                .map(({ id, name, Icon }) => (
                  <button
                    key={id}
                    aria-label={'打开' + name}
                    title={name}
                    onClick={() => {
                      toggle(false)
                      project(id)
                    }}
                  >
                    <Icon />
                    <span>{name}</span>
                    <small>{labels[id]}</small>
                  </button>
                ))}
            </div>
          )}
        </div>
      )}
      {!person && lobby.account?.role !== 'viewer' && (
        <button
          className="studio-send"
          aria-label="新建工单"
          aria-keyshortcuts="N"
          title="新建工单 (N)"
          onClick={create}
          disabled={!create}
        >
          <PlusIcon weight="bold" />
        </button>
      )}
    </div>
  )
}
