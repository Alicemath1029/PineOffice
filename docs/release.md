# 松屿工作室 2.2.0 · 工位环绕与窗外天色

2026 年 12 月 28 日 · [清晨](../output/preview/v22/dawn.png) · [白天](../output/preview/v22/day.png) · [黄昏](../output/preview/v22/sunset.png) · [夜晚](../output/preview/v22/night.png) · [走近工位](../output/preview/v22/defaultDesk.png) · [旋转后](../output/preview/v22/deskSide.png) · [夜间工位](../output/preview/v22/deskNight.png)

- 点员工走近工位，左右拖动可环绕一整圈，上下拖动调节俯仰。滚轮或双指缩放，点击指南针复位。旋转后仍可点「查看电脑」，返回办公室时保留原来的总览角度和缩放。
- 窗外和室内照明默认跟随电脑的本地时间。05:00–08:00 逐渐天亮，17:00–20:00 逐渐入夜。夜晚会出现星月、村舍灯火和湖面倒影。使用固定时段，无需定位。演示和截图在演练项目中模拟了不同时刻。
- 在「项目中心 → 办公室装修 → 光线与氛围」可固定天色，之前保存的固定选项会保留。回到应用时会重新同步本地时间，天色变化不会重置镜头。

---

## 松屿工作室 2.1.2 · 工位与镜头对齐

2026 年 12 月 28 日 · [正面](../output/preview/v212/front.png) · [侧面](../output/preview/v212/side.png) · [高俯角对正](../output/preview/v212/aligned.png) · [自由旋转](../output/preview/v212/turn.png)

- 同排工位的桌沿、椅子和显示器与房间平行，竖屏单列居中。碰撞、走动和点选使用相同的布局。多排员工经过共用过道时错峰出发。
- 保留 360° 自由旋转。距正面、背面或任一侧面 8° 以内松手会自动对齐。点「对正」或准星图标可对齐最近的墙面，保留俯仰、平移和缩放。点指南针仍可恢复初始视角。
- 侧视时姓名靠近座椅，高俯角下道具栏移到右侧。浏览器测试复现从 85° 对齐到正侧面、转开 26° 后手动对正的过程。

---

## 松屿工作室 2.1.1 · 旋转视角修正

2026 年 12 月 28 日 · [正面](../output/preview/v211/front.png) · [旋转 30°](../output/preview/v211/turn.png) · [侧面](../output/preview/v211/side.png) · [转角窗景](../output/preview/v211/windows.png)

- 总览根据当前画布和工位绕中心旋转所需的空间确定取景范围。横向旋转和上下俯仰都保持当前缩放。原来展开后的正面取景较紧，新版在两侧预留了旋转空间。
- 横向拖动时会过滤小幅上下偏移。明显的竖直或斜向拖动仍会调整俯仰。窗外远景随视角校正，太阳和月亮保持圆形，两侧湖面等高。
- `tests/scene/orbit.test.ts` 覆盖一至六人工位、宽屏和竖屏、放大后旋转、显示器边界及窗外图像比例。`tests/browser/orbit.spec.ts` 覆盖展开后横拖、俯仰、平移、缩放、复位和点选。

---

## 松屿工作室 2.1.0 · 环绕视角与员工电脑

2026 年 12 月 28 日 · [使用指南](../README.md) · [旋转总览](../output/preview/v21/orbit.png) · [反向视角](../output/preview/v21/back.png) · [工位特写](../output/preview/v21/desk.png) · [执行过程](../output/preview/v21/process.png) · [代码节选](../output/preview/v21/code.png) · [验证步骤](../output/preview/v21/check.png) · [页面截图](../output/preview/v21/page.png) · [手机端报告](../output/preview/v21/mobile.png)

- 总览支持连续 360° 环绕和俯仰调节。鼠标、触屏、方向按钮及指南针均可操作，近侧墙面和陈设随视角自动隐藏。拖动平移改为 Shift 加拖动，或双指平移。屏幕正反两侧均支持点击。工位特写从侧上方观察，人物和电脑能同时入镜。
- 「工位屏幕」按项目、员工和执行轮次载入资料。运行中约每 1.2 秒更新一次可见记录。支持跟随当前工作、选定历史、切换员工、翻阅过程、切换与放大截图。未开始工作的员工可从桌面进入草稿或安排任务。没有 WebGL 也能从团队列表打开电脑。
- 基线验证、修改、复测与交付分别归属执行者。交付补丁通过来源运行号找回，返工后仍能查阅旧轮次。每轮记录最多 56 条工具与操作明细，界面最近 80 条步骤可在重启后回看。原始终端输出和隐藏推理不进入执行时间线。未保存的实时差异仅在内存中保留。
- 交付演示使用隔离的本机商品页演练，录屏按帧调整停留时长，无音轨。双员工并发测试使用可控模型响应。没有调用付费模型或向外部发送项目内容。本机桌面包沿用临时签名，数据库版本仍为 10。

### 验证结果

本机通过 152 项自动化测试、33 项浏览器测试，以及三维交互和六名角色的头像检查。另在独立临时目录安装 Apple 芯片版 DMG，核对了 39 个静态资源、离线启动、登录与应用签名。

- `tests/browser/orbit.spec.ts` 验证鼠标与触摸旋转、双指平移和缩放、指南针复位、点选显示器正反面。
- `tests/browser/monitors.spec.ts` 验证并发工位、空闲工位、实时更新、历史对照、补丁与截图归属。`tests/http/monitor.test.ts` 复核返工与重启恢复。
- `pnpm verify` 覆盖格式、类型、构建、服务、浏览器、三维交互和角色头像。`node scripts/test-package.mjs` 验证终端压缩包，`node scripts/desktop-mac.mjs` 在独立临时目录挂载和启动桌面版。

---

## 松屿工作室 2.0.0 交付核对（历史版本）

2026 年 12 月 28 日 · Apple M4 · [使用指南](../README.md) · [26 项开发清单与正式环境待验项](roadmap.md) · [桌面发行流程](../desktop/README.md) · [自托管](../deploy/README.md)

[全景](../output/preview/v2/office.png) · [项目中心](../output/preview/v2/center.png) · [工单看板](../output/preview/v2/board.png) · [团队协作](../output/preview/v2/collab.png) · [员工档案](../output/preview/v2/staff.png) · [装修](../output/preview/v2/decor.png) · [用量与预算](../output/preview/v2/cost.png) · [手机](../output/preview/v2/mobile.png) · [手机项目中心](../output/preview/v2/mobile-center.png)

### 开发与验证范围

| 检查 | 本机记录 |
| --- | --- |
| 格式、类型和构建 | `pnpm verify` 已通过，Node.js 26.15.1、pnpm 11.25.0、Playwright 1.60.0 |
| 自动化测试 | 149 项通过、0 跳过。含历史数据库升级与回退、重启恢复、Git 多仓、离线 npm、三种执行器、审核与预算 |
| 浏览器工作流程 | 29 项通过，覆盖桌面与无 WebGL 手机视口、权限隔离、方案比选、交付后提交与合并、预算、会议、装修与恢复 |
| 三维与性能 | 交互、键盘、触摸、减少动画、列表回退和六个角色头像通过。`node tests/scene/perf.mjs --studio` 在 1440 × 900 视口巡视 60 秒，3 人场景渲染 4089 帧，平均 68.1 FPS，帧间隔 P95 为 27.1 毫秒，目标上限 40 毫秒 |
| 执行器 | `pnpm test:protocol` 验证本机 Codex CLI 0.144.6 握手及两种权限的临时线程。新版本任务流程使用受控进程，未发送真实模型任务 |
| 远程部署 | `node deploy/smoke.mjs` 构建 Linux arm64 镜像，临时 Caddy HTTPS、一次性登录、跨站拒绝、只读仓库双端截图、演练交付和重启持久化通过。只监听回环地址 |
| 桌面与终端 | 终端包解压、登录、失败返工、双端截图和重启恢复。Apple 芯片磁盘映像使用本机临时签名，测试挂载、复制安装、签名校验、内置 Node 与 Chromium 和隐藏窗口登录 |

### 复查与修复

- 数据库版本升级至 10。解除原有全局单写限制，对每个仓库单独限制写任务，保留待审批、取消中和结果未知时的写入锁。计划任务遇到授权或基线变化会停止。
- 手动预览及自动验收默认关闭脚本。开启本地页面脚本需要重新确认。测试覆盖延迟载入的模块、禁止网络访问以及运行异常。npm 缓存授权与原始提交中的锁文件绑定，检查每个依赖的完整性。
- 访客和协作者按角色显示操作。服务端独立校验每次请求。浏览器验证了同标签页重新登录、切换身份保护、跨项目拒绝和在线撤销访问。
- 修复第一次启动 Chromium 写入依赖检查标记导致应用签名失效的问题。现在先预检浏览器再签名，并在磁盘映像挂载、复制和运行后再次核对。
- `.github/workflows/desktop.yml` 定义桌面验证和双架构签名发行。`.github/workflows/deployment.yml` 验证 Linux 部署。实际发布须配置外部账号、Apple 证书、公证凭据和更新密钥。本机没有执行线上 Actions、发布 GitHub Release 或推送 PR。
- 桌面安装包与终端包不包含本机账号、工作室记录或用户项目。SHA-256 见 [校验文件](../output/SHA256SUMS.txt)，在交付目录中执行 `shasum -a 256 -c SHA256SUMS.txt` 核对。校验文件单独分发，源码归档不包含自身校验值。

---

## 松屿工作室 1.1.0 交付核对（历史版本）

2026 年 12 月 28 日，Mac 本机单人版。完成[方案 B](workspace-research.md)与[开发清单](backlog.md)的 M0–M5。使用方式、数据目录、备份和恢复步骤见[运行指南](../README.md)。

一个项目对应一间办公室，可以登记多份仓库。新建办公室时生成独立员工 ID。每次修改在一个已授权仓库的独立副本中完成。验收保存决定与证据，向源仓库合并代码由使用者负责。

[办公室全景](../output/preview/office.png) · [巡视](../output/preview/walk.png) · [工位特写](../output/preview/desk.png) · [手机版](../output/preview/mobile.png) · [派发工单](../output/preview/dispatch.png) · [本地演练验收](../output/preview/handoff.png) · [真实修改已验收](../output/preview/accepted.png)

## 1.1.0 界面更新

- 调整顶部项目选择器、团队、待办卡片、工单弹窗、验证明细与下载操作。静态窗景增加湖光、帆船和远山层次。室内加入木纹、地毯细纹与接触阴影。道具使用本地 3D 模型生成的透明图标。
- 支持滚轮、双指和总览加减按钮缩放。放大后可拖动，点百分比还原。手机上使用紧凑的成员栏，360 × 800 的样例首屏能看到三名成员和完整的第一张待办。
- 新增 `tests/browser/layout.spec.ts`。覆盖 320、360、390、565、801、920 和 1280 像素宽度下的工具栏边界、工位特写、缩放与重置。手机布局使用 Chromium 模拟视口核对。
- 本轮只调整界面与三维场景。数据库沿用第 3 版，任务和项目授权规则保持不变。沿用 [1.0.0 的真实模型样例](../output/preview/delivery.png)复核新版界面，未增加真实模型调用。

## 从派单到验收

- **本地演练**　在同一商品页复现标题截断。手机视口 390 × 844，基线标题溢出 48 像素，预置的不完整修复仍溢出 19 像素。退回后使用完整补丁，标题分两行完整显示。桌面视口 1440 × 900 保持一行。核对按钮与横向滚动、下载补丁和报告，重启后验收决定仍在。
- **真实只读任务**　在隔离的样例项目使用本机登录的 Codex。首轮从网页派发，在执行中追加要求并刷新，核对的是同一轮结果。第二轮确认中断。未把用户已有仓库作为测试输入。这项测试会消耗账号额度，仅在需要复核时手动运行 `node --import tsx tests/live/confirm.mjs --use-account`。
- **真实修改**　Codex 在独立样例副本修改 `style.css`。从基线和补丁重建候选版本，页面在两个视口均通过。再从网页打开证据，核对前后截图、确认验收，状态更新为「已验收」。失败返工使用另一组固定样本，避免假定模型会犯特定错误。
- **外部仓库**　用两个临时 Git 仓库和可控的模型进程测试权限、跨办公室审批、补丁下载及实际应用。普通仓库自动验证补丁能否重建相同内容。界面提示人工核查仓库自身的功能和测试。服务不会自动执行未知项目的安装、构建或测试脚本。

## 验证记录

Node.js 26.15.1，pnpm 11.25.0，Codex CLI 0.144.6，Playwright 1.60.0。以下项目均已在交付机执行。常规验证不启动真实模型任务。

| 检查 | 结果 |
| --- | --- |
| `pnpm install --offline --frozen-lockfile` | 从本机缓存按锁文件安装成功 |
| `pnpm verify` | 格式检查、严格类型检查及前后端构建成功。Node 测试 81 项、Playwright 工作流程 11 项通过。独立三维交互和六个员工头像一致性检查通过 |
| `pnpm test:protocol` | 本机导出的稳定协议、握手、只读和写副本临时线程均通过 |
| `pnpm audit --prod` | 本次查询未报告已知运行依赖漏洞 |
| `pnpm package:mac` | 解压到新路径，复核文件、权限和依赖。离线启动、一次性入口、工位、失败返工、两种视口截图、补丁、验收与服务重启均通过 |

### 性能

- `node tests/scene/perf.mjs --studio` 测量完整窗口。Apple M4、Darwin 27.3.0、Chromium 148.0.7778.96、Metal、DPR 1，窗口 1440 × 900。三名员工、工作台和本机订阅同时运行，巡视 60 秒渲染 4,015 帧，平均 66.9 帧/秒。帧间隔中位数 14.1 毫秒，P95 为 27.1 毫秒，P99 为 27.2 毫秒，满足 P95 不超过 40 毫秒的目标。画布起止均为 990 × 792，未降低分辨率。
- `tests/browser/races.spec.ts` 记录 1,000 条本地事件，按每次事务 25 条分成 40 批，上一批在列表显示后再提交下一批。浏览器收到的序号与提交序号完全一致。提交到列表渲染的中位数为 51 毫秒，P95 为 67 毫秒，最大 68 毫秒，满足 300 毫秒目标。这次测量只统计本机同步与显示，不含模型推理，也不代表持续满载吞吐量。

## 实现与回归入口

表中服务端路径相对 `apps/server/`，前端路径相对 `apps/web/src/`，测试路径相对 `tests/`。最终目录结构以本表为准。生产库使用 `store/migrations.ts` 的第 3 版迁移，`docs/contracts` 里的结构草案只供独立回归。

| 清单 | 交付实现 | 核对入口 |
| --- | --- | --- |
| P01 | `fixtures/storefront/` 的本地字体、故障页和固定正确补丁 | `checkout/checkout.test.ts`、`checkout/fix-title.patch` |
| P02 | `packages/shared/index.ts`、`client.ts`、`ui.tsx` 按实体 ID 管理状态。原单文件模拟和旁观入口独立保留 | `legacy/offline.test.ts`、`browser/journey.spec.ts` |
| P03 | `codex/fixtures/` 中的协议样本与可控子进程 | `codex/compatibility.ts`、`codex/adapter.test.ts` |
| P04 | `main.ts`、`http/app.ts`、`http/web.ts`、`store-path.ts` 校验入口、来源、凭据、数据目录与授权 | `http/security.test.ts`、`http/workspaces.test.ts` |
| P05 | `store/` 实现事务、幂等、快照和提交后事件 | `http/events.test.ts`、`http/restart.test.ts` |
| P06 | `codex/transport.ts`、`session.ts`、`adapter.ts` 管理握手、派发、追加和中断 | `codex/adapter.test.ts`、`live/confirm.mjs` |
| P07 | `client.ts`、`dispatch.tsx`、`running.tsx` 显示订阅、执行、审批和断线状态 | `browser/journey.spec.ts`、`browser/races.spec.ts` |
| P08 | `domain/control.ts`、`domain/scheduler.ts` 保留待核对工位，等待终态，不擅自重派 | `domain/control.test.ts`、`http/restart.test.ts` |
| P09 | `checkout/git.ts` 从提交创建独立 Git 仓库和分离的工作树，保留原索引与未提交文件 | `checkout/checkout.test.ts` |
| P10 | `codex/policy.ts`、`codex/approvals.ts` 限定单次审批的连接、轮次和范围 | `codex/adapter.test.ts`、`browser/operations.spec.ts` |
| P11 | `checkout/revisions.ts`、`checkout/io.ts` 冻结补丁并按内容校验重建结果 | `checkout/checkout.test.ts`、`http/artifacts.test.ts` |
| P12 | `checkout/verify.ts` 使用受限的浏览器验证样例，区分页面失败与环境异常 | `checkout/checkout.test.ts` |
| P13 | `domain/evidence.ts`、`delivery.tsx`、`tasks.tsx` 将验收绑定到具体版本和验证轮次 | `http/artifacts.test.ts`、`browser/races.spec.ts` |
| P14 | `domain/scheduler.ts` 控制排队和交接。每工位同时一轮，本机最多三轮，其中至多一轮写入 | `domain/control.test.ts` |
| P15 | `scene/bugs.ts` 根据失败证据显示缺陷，过期结果不能清除新问题 | `scene/bugs.test.ts`、`browser/journey.spec.ts` |
| P16 | `scene/people.ts`、`scene/screen.ts`、`scene/props.ts` 实现姿态、显示器和互动道具 | `scene/browser.mjs`、`scene/portraits.mjs` |
| P17 | 演练走完失败、返工和验收。真实模型在单独的样例副本生成修改 | `browser/journey.spec.ts`、本页交付截图 |
| P18 | `scene/camera.ts`、`scene/layout.ts`、`scene/controls.ts` 实现总览、巡视、碰撞和特写 | `scene/layout.test.ts`、`scene/browser.mjs` |
| P19 | `scene/engine.ts`、`style.css`、`ui.tsx` 提供移动端、键盘、低动态效果和列表入口 | `scene/perf.mjs`、`browser/journey.spec.ts`、`browser/races.spec.ts` |
| P20 | `store/database.ts`、`store/migrations.ts` 备份、升级和回滚。`scripts/package-mac.mjs` 打包 | `http/restart.test.ts`、`scripts/test-package.mjs` |
| P21 | `domain/offices.ts`、`offices.tsx` 创建办公室，登记授权目录并分配独立员工 | `http/workspaces.test.ts`、`browser/operations.spec.ts` |
| P22 | `client.ts` 切换快照和事件流，窗口独立选择办公室 | `browser/journey.spec.ts`、`http/events.test.ts` |
| P23 | `domain/offices.ts`、`domain/scheduler.ts` 暂停、归档、恢复和延后交接 | `domain/control.test.ts`、`http/workspaces.test.ts` |

另有 `notes.tsx` 和 `domain/memory.ts` 实现项目及员工笔记。仅把用户本轮勾选的内容传给模型。排队期间已变更的笔记需要重新确认。回归见 `http/memory.test.ts` 和 `browser/memory.spec.ts`。

## 复查后的修正和范围

- 本机预设模型不可用时，在启动前核实账号可用的默认模型并记录选择。执行中失败不自动换模型或重派。离线重启保持模型队列暂停。
- 对已经打开的旧验收框、错版或缺失的证据、断线前的审批和延迟响应增加核对。数据库写满时回滚事务。升级失败时，仅允许能验证的旧库以只读方式打开。
- Mac 运行包带构建产物和运行依赖，需另备 Node.js、Git 和对应 Chromium。真实模型功能需本机已登录 Codex。使用者仍需信任所登记的代码。此版本不提供多租户级系统隔离。
- 会议、语音、自由装修、跨仓联合写入、远程多人协作和自动发布保留在后续规划。
