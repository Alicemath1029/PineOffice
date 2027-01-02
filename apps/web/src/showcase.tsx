import { useState } from 'react'
import {
  ArrowUpRightIcon,
  CaretUpIcon,
  CaretDownIcon,
  FileCodeIcon,
  ClipboardTextIcon,
  MonitorIcon,
  FileTextIcon,
  PackageIcon,
  PushPinIcon,
} from '@phosphor-icons/react'
import { statusLabel } from '../../../packages/shared/index.js'
import { fileUrl } from './client.js'
import { roomNumber, addressAt, type ProjectRoom } from './buildings.js'
import './showcase.css'

const formats = {
  preview: ['页面预览', MonitorIcon],
  code: ['代码变更', FileCodeIcon],
  checks: ['检查结果', ClipboardTextIcon],
  report: ['交付报告', FileTextIcon],
  answer: ['文字成果', FileTextIcon],
  empty: ['项目房间', PackageIcon],
} as const

export function ShowcaseCard({ office }: { office: ProjectRoom }) {
  const [failed, fail] = useState<string>()
  const item = office.showcase?.display
  const src = item?.thumbnailId && fileUrl(office.id, item.thumbnailId)
  const [kind, Icon] = formats[item?.kind ?? 'empty']
  const status = item?.baseline ? '基线' : item?.current ? statusLabel[item.status] : '历史版本'
  return (
    <span className="exhibit" data-kind={item?.kind ?? 'empty'}>
      <span className="exhibit-copy">
        <span className="exhibit-kind">
          {office.showcase?.pinned ? <PushPinIcon weight="fill" /> : <Icon />}
          {kind}
        </span>
        <strong>{item?.title ?? office.name}</strong>
        <span className="exhibit-version">
          {item ? (
            <>
              <span>{item.version}</span>
              <b>{status}</b>
            </>
          ) : office.showcase ? (
            '等待首次交付'
          ) : (
            '暂无展示记录'
          )}
        </span>
      </span>
      {src && src !== failed ? (
        <span className="exhibit-shot">
          <img src={src} alt="" onError={() => fail(src)} />
        </span>
      ) : item ? (
        <span className="exhibit-paper">
          <Icon weight="duotone" />
        </span>
      ) : (
        <span className="exhibit-scape" aria-hidden="true">
          <img alt="" src="/mark.svg" />
        </span>
      )}
    </span>
  )
}

export function DisplayScreen({
  office,
  rooms,
  open,
  enter,
  online,
}: {
  office: ProjectRoom
  rooms: ProjectRoom[]
  open: (id?: string) => void
  enter: (id: string) => void
  online: boolean
}) {
  const item = office.showcase?.display
  const current = rooms.findIndex((r) => r.id === office.id)
  function neighbour(offset: number) {
    const index = current + offset
    const room = rooms[index]
    if (!room) return null
    const { floor, building } = roomNumber(index)
    const up = offset > 0
    const label = addressAt(index) + ' ' + room.name
    return (
      <button
        className={'room-step ' + (up ? 'room-up' : 'room-down')}
        disabled={!online}
        aria-label={'进入 ' + label}
        title={label}
        onClick={() => enter(room.id)}
      >
        {up && <CaretUpIcon weight="bold" />}
        <span>
          {building !== roomNumber(current).building && building}
          {floor}F
        </span>
        {!up && <CaretDownIcon weight="bold" />}
      </button>
    )
  }
  return (
    <div className="display-rig">
      <button
        className="display-screen"
        onClick={() => open(item?.id)}
        aria-label={'成果展示屏 · ' + (item ? item.title + ' ' + item.version : '查看产物中心')}
        title={item ? item.title + ' · ' + item.version : '查看产物中心'}
      >
        <ShowcaseCard office={office} />
        <span className="display-bezel">
          <i data-lit={!!item} />
          成果展示屏
          <span>
            查看 <ArrowUpRightIcon weight="bold" />
          </span>
        </span>
      </button>
      {neighbour(1)}
      {neighbour(-1)}
    </div>
  )
}
