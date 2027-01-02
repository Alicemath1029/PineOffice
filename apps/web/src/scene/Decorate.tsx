import { useState, useMemo, type PointerEvent } from 'react'
import { ArrowCounterClockwiseIcon, CheckIcon, TrashIcon } from '@phosphor-icons/react'
import type { Snapshot } from '../../../../packages/shared/index.js'
import {
  canArrange,
  defaultRoom,
  cornerLabels,
  furnitureLabels,
  roomThemes,
  timeLabels,
  weatherLabels,
  rugLabels,
  type Room,
  type Corner,
} from '../../../../packages/shared/room.js'
import { layout, gridPoint, cornerPoint, type Point, type Plan } from './layout.js'
import { client, useAction, useStudio } from '../client.js'
import { primarySeats } from '../../../../packages/shared/space.js'
import { stationsFor } from '../space.js'
import { Modal, Warning, peopleFor } from '../ui.js'
import OfficeScene from './OfficeScene.js'
import './decorate.css'

const corners = Object.keys(cornerLabels) as Corner[]
type Item = Room['items'][number]
const types = Object.keys(furnitureLabels).filter((x) => x !== 'empty') as Item['kind'][]
const colors = { sage: '#8cb6a3', clay: '#d8997d', sky: '#8eb7d0' }
const marks = { plant: '植', coffee: '咖', shelf: '书', lamp: '灯' }
const noop = () => {}
function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: Record<T, string>
  value: T
  onChange: (v: T) => void
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {(Object.keys(options) as T[]).map((k) => (
          <option value={k} key={k}>
            {options[k]}
          </option>
        ))}
      </select>
    </label>
  )
}

function Planner({
  room,
  plan,
  selected,
  select,
  place,
}: {
  room: Room
  plan: Plan
  selected: number
  select: (i: number) => void
  place: (p: Point, index: number) => void
}) {
  const [drag, setDrag] = useState<{ index: number; cell: Point; start: Point }>()
  const { back, halfWidth, front } = plan
  const start = gridPoint(plan, { x: 0, z: 0 }),
    end = gridPoint(plan, { x: 18, z: 20 })
  function cell(e: PointerEvent<SVGSVGElement>) {
    const matrix = e.currentTarget.getScreenCTM()
    if (!matrix) return
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse())
    if (Math.abs(p.x) > halfWidth || p.y < back || p.y > front) return
    return {
      x: Math.max(0, Math.min(18, Math.round((18 * (p.x - start.x)) / (end.x - start.x)))),
      z: Math.max(0, Math.min(20, Math.round((20 * (p.y - start.z)) / (end.z - start.z)))),
    }
  }
  function marker(p: Point, kind: Item['kind'], index?: number) {
    const active = index !== undefined && selected === index
    return (
      <g key={index} transform={`translate(${p.x} ${p.z})`} data-item={index}>
        <circle
          r={0.34}
          fill={active ? '#e69a40' : index === undefined ? '#678573' : '#146047'}
          stroke="white"
          strokeWidth={0.04}
        />
        <text fill="white" y={0.1} fontSize={0.27} textAnchor="middle">
          {marks[kind]}
        </text>
      </g>
    )
  }
  const fixed = plan.obstacles.slice(0, plan.obstacles.length - plan.furniture.length)
  return (
    <svg
      className="decor-map"
      role="img"
      aria-label="家具摆放平面图"
      viewBox={[-halfWidth - 0.08, back - 0.08, 2 * halfWidth + 0.16, front - back + 0.16].join(' ')}
      onPointerDown={(e) => {
        const p = cell(e)
        if (!p || e.button !== 0) return
        const item = (e.target as Element).closest('[data-item]')?.getAttribute('data-item')
        const index = item == null ? -1 : Number(item)
        if (index !== -1) select(index)
        e.currentTarget.setPointerCapture(e.pointerId)
        setDrag({ index, cell: p, start: p })
      }}
      onPointerMove={(e) => {
        if (drag) {
          const p = cell(e)
          if (p) setDrag({ ...drag, cell: p })
        }
      }}
      onPointerCancel={() => setDrag(undefined)}
      onPointerUp={(e) => {
        const p = cell(e)
        setDrag(undefined)
        if (!drag || !p) return
        if (drag.index === -1) place(p, selected)
        else if (p.x !== drag.start.x || p.z !== drag.start.z) place(p, drag.index)
      }}
    >
      <rect
        x={-halfWidth}
        y={back}
        width={2 * halfWidth}
        height={front - back}
        fill="#eed1ab"
        stroke="#bd8e60"
        strokeWidth={0.09}
        rx={0.15}
      />
      <rect
        x={-halfWidth + 0.73}
        y={back + 1.02}
        width={2 * halfWidth - 1.46}
        height={front - back - 3.29}
        fill={colors[room.rug]}
        rx={0.1}
      />
      {Array.from({ length: 19 }, (_, i) => (
        <path
          key={i}
          d={`M${start.x + (i * (end.x - start.x)) / 18},${start.z}V${end.z}`}
          stroke="#fff8e47d"
          strokeWidth={0.018}
        />
      ))}
      {Array.from({ length: 21 }, (_, i) => (
        <path
          key={i}
          d={`M${start.x},${start.z + (i * (end.z - start.z)) / 20}H${end.x}`}
          stroke="#fff8e47d"
          strokeWidth={0.018}
        />
      ))}
      {fixed.map((o, i) => (
        <rect
          key={i}
          transform={`translate(${o.x} ${o.z}) rotate(${(-o.yaw * 180) / Math.PI})`}
          x={-o.width / 2}
          y={-o.depth / 2}
          width={o.width}
          height={o.depth}
          fill={i < 2 * plan.seats.length ? (i % 2 ? '#374a46' : '#ffe6c1') : '#c7835f'}
          stroke="#865333"
          strokeWidth={0.023}
          rx={0.077}
        />
      ))}
      <text fontSize={0.245} y={back + 0.312} textAnchor="middle" fill="white">
        窗 边
      </text>
      <text fontSize={0.245} y={front - 0.407} textAnchor="middle" fill="white">
        休 息 区
      </text>
      {corners.map((k) => {
        const kind = room.furniture[k]
        return kind === 'empty' ? null : <g key={k}>{marker(cornerPoint(plan, k), kind)}</g>
      })}
      {plan.furniture.map((f) =>
        marker(drag?.index === f.index ? gridPoint(plan, drag.cell) : f, f.kind, f.index),
      )}
    </svg>
  )
}

export function Decorate({ s, close }: { s: Snapshot; close: () => void }) {
  const [room, setRoom] = useState<Room>(s.room ?? defaultRoom)
  const [preview, setPreview] = useState(false),
    [fallback, setFallback] = useState(false)
  const [warning, setWarning] = useState(''),
    [index, select] = useState(-1)
  const [kind, setKind] = useState<Item['kind']>('plant')
  const action = useAction(),
    studio = useStudio()
  const seats = primarySeats(s.space, s.employees.length),
    locked =
      !!studio.lobby?.readOnly ||
      s.workspace.status === 'archived' ||
      studio.network !== 'online' ||
      action.busy
  const plan = useMemo(() => layout(seats, false, room), [room, seats])
  const conflict = '家具与工位或通道冲突，请换个空位。'
  function change(next: Partial<Room>) {
    setWarning('')
    action.clear()
    setRoom({ ...room, ...next })
  }
  function place(p: Point, position: number) {
    if (locked) return
    if (position < 0 && room.items.length >= 8) {
      setWarning('最多再摆放 8 件家具。')
      return
    }
    const items = room.items.slice()
    if (position < 0) items.push({ ...p, kind })
    else items[position] = { ...items[position], ...p }
    if (!canArrange({ ...room, items }, seats)) {
      setWarning(conflict)
      return
    }
    select(position < 0 ? items.length - 1 : position)
    change({ items })
  }
  function save() {
    void action.act(async () => {
      if (!canArrange(room, seats)) throw new Error(conflict)
      await client.command('/room', { room })
      close()
    })
  }
  return (
    <Modal title="办公室装修" close={close} wide>
      <div className="decor-panel pad">
        <div className="stack tight">
          <div className="row decor-tools">
            <h3>{preview ? '效果预览' : '家具摆放'}</h3>
            <button className="link" disabled={fallback} onClick={() => setPreview(!preview)}>
              {preview ? '返回平面图' : '查看 3D 效果'}
            </button>
          </div>
          <div className="decor-stage">
            {preview ? (
              <OfficeScene
                people={stationsFor(peopleFor(s), s.space)}
                area={s.space && 0}
                room={room}
                onPick={noop}
                onExit={noop}
                onFallback={() => {
                  setFallback(true)
                  setPreview(false)
                }}
                view="overview"
                selectedId={null}
                reducedMotion
                paused
                muted
              />
            ) : (
              <Planner room={room} plan={plan} selected={index} select={select} place={place} />
            )}
          </div>
          <small>
            {fallback ? '此设备使用平面图。' : null}窄屏与工位变化时，家具自动吸附到附近的空位。
          </small>
          {!preview && (
            <>
              <div className="decor-palette">
                {types.map((k) => (
                  <button
                    key={k}
                    disabled={locked}
                    aria-pressed={index < 0 && kind === k}
                    onClick={() => {
                      setKind(k)
                      select(-1)
                      setWarning('')
                    }}
                  >
                    {furnitureLabels[k]}
                  </button>
                ))}
              </div>
              <small>
                {index < 0 ? '选择一种家具，再点平面图上的空位。' : '可拖动选中的家具，或点空位移动。'}{' '}
                已摆放 {room.items.length} / 8 件
              </small>
              {room.items.length > 0 && (
                <div className="row decor-items">
                  <select
                    aria-label="已摆放家具"
                    value={index}
                    onChange={(e) => select(Number(e.target.value))}
                  >
                    <option value={-1}>添加家具</option>
                    {room.items.map((item, i) => (
                      <option key={i} value={i}>
                        {i + 1} · {furnitureLabels[item.kind]}（{item.x + 1}，{item.z + 1}）
                      </option>
                    ))}
                  </select>
                  <button
                    disabled={locked || index < 0}
                    className="secondary"
                    onClick={() => {
                      change({ items: room.items.filter((_, i) => i !== index) })
                      select(-1)
                    }}
                  >
                    <TrashIcon />
                    移除
                  </button>
                </div>
              )}
            </>
          )}
          <Warning text={warning} />
        </div>
        <div className="stack">
          <fieldset disabled={locked} className="stack">
            <h3>光线与氛围</h3>
            <Choice
              label="房间风格"
              options={roomThemes}
              value={room.theme ?? 'lake'}
              onChange={(theme) => change({ theme })}
            />
            <div className="decor-fields">
              <Choice
                label="时间"
                value={room.time}
                options={timeLabels}
                onChange={(time) => change({ time })}
              />
              <Choice
                label="天气"
                value={room.weather}
                options={weatherLabels}
                onChange={(weather) => change({ weather })}
              />
            </div>
            {room.time === 'local' && (
              <p className="decor-daylight">
                窗景和室内灯光随本机时间变化，清晨 5 点开始亮起，傍晚 5 点开始入夜。
              </p>
            )}
            <Choice
              label="地毯颜色"
              value={room.rug}
              options={rugLabels}
              onChange={(rug) => change({ rug })}
            />
            <h3>角落布置</h3>
            <div className="decor-fields">
              {corners.map((k) => (
                <Choice
                  key={k}
                  label={cornerLabels[k]}
                  value={room.furniture[k]}
                  options={furnitureLabels}
                  onChange={(kind) => change({ furniture: { ...room.furniture, [k]: kind } })}
                />
              ))}
            </div>
            <button
              className="link"
              onClick={() => {
                change({ ...defaultRoom(), theme: undefined, version: room.version })
                select(-1)
              }}
            >
              <ArrowCounterClockwiseIcon />
              恢复默认布置
            </button>
          </fieldset>
          <Warning text={action.error} />
          <div className="actions">
            <button className="secondary" onClick={close}>
              取消
            </button>
            <button className="primary" disabled={locked} onClick={save}>
              <CheckIcon />
              应用装修
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
