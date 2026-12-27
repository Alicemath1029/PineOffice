# 松屿工作室 · Workspace 架构调研与选型

2026-12-27 · 本机单人版 · [技术方案](technical-plan.md)的设计补充。本文记录选型与验收目标，功能尚未接入演示版。

**采用方案 B。一个 Workspace 就是一间项目办公室。** 商城和记账各开一间办公室。商城的前端、后端和文档目录可以一起登记在商城办公室。员工、工单、会话、记忆和布局直接归所在办公室，省去工作室内再选项目的步骤。

**什么时候新开办公室？** 看交付目标和上下文。若前端与后端共用需求、人员和验收标准，就在同一间办公室增加目录。若要分别管理工单、资料、员工记忆与预算，就新开办公室。即便都聘用名叫「小屿」的工程师，也分别从模板创建两个实例。

## 1. 不同产品用 Workspace 解决什么问题

选样依据是与松屿的功能相似度、公开文档及可复核的源码。GitHub Star 是调研当日的近似关注度，不能代表活跃用户量、架构质量或市场排名。闭源产品仅对照官方文档描述的行为。

| 产品与关注度 | 公开设计 | 松屿可以借鉴的部分 |
| --- | --- | --- |
| [Paperclip](https://github.com/paperclipai/paperclip) · 约 12.5 万 | 公司管理 AI 员工、目标、预算和项目。[项目与执行工作区](https://github.com/paperclipai/paperclip-docs/blob/main/docs/guides/projects-workflow/workspaces.md)分别保存默认来源与具体执行状态。文档将隔离工作区标为实验功能 | 区分登记的根目录与工单的执行副本。同一办公室内交接工单时可保留历史成果 |
| [Plane](https://github.com/makeplane/plane) · 约 6.5 万 | [工作空间](https://docs.plane.so/workspaces/overview)容纳多个项目。先成为空间成员，再加入[具体项目](https://docs.plane.so/core-concepts/projects/manage-project-members) | 借鉴成员归属与操作权限分开校验的做法。员工入职这间办公室后，仍需明确可读写哪些目录 |
| [Linear](https://linear.app/docs/workspaces) | [团队](https://linear.app/docs/teams)管理日常工单，[项目](https://linear.app/docs/projects)可跨团队协作 | 开发部、测试部可以共同完成一个版本。增加部门无需再开一个工作室 |
| [VS Code](https://github.com/microsoft/vscode) · 约 19.5 万 | [多根工作区](https://code.visualstudio.com/docs/editing/workspaces/multi-root-workspaces)可聚合多个目录，目录级设置只在适用范围生效 | 将前端、后端、文档目录登记在同一间办公室。写任务每次只选一个目标目录 |
| [OpenClaw](https://github.com/openclaw/openclaw) · 约 39.7 万 | [多智能体路由](https://docs.openclaw.ai/concepts/multi-agent)区分员工资料目录、账号状态和会话。它也明确提示[默认目录无法强制隔离文件访问](https://docs.openclaw.ai/concepts/agent-workspace) | 共享外观和角色模板。每间办公室独立保存员工实例、会话、记忆和授权 |
| [OpenAI Symphony](https://github.com/openai/symphony) · 约 2.9 万 | [规范第 9 节](https://github.com/openai/symphony/blob/main/SPEC.md#9-workspace-management-and-safety)用工单定位工作目录，允许同一工单跨次运行复用。规范未限定必须使用 Git | 返工不丢前一次成果。一次运行结束后保留目录，等验收和清理条件满足再回收 |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) · 约 2.9 万 | [一个执行空间](https://vibekanban.com/docs/workspaces/index)可关联多仓库和多个会话。[会话](https://vibekanban.com/docs/workspaces/sessions)共享文件，各自保留对话上下文 | 新开聊天不能防止互相覆盖。两套竞争方案需要两份独立工作副本。原团队已[公告转向社区维护](https://www.vibekanban.com/blog/shutdown)，适合参考数据模型 |
| [Codex](https://learn.chatgpt.com/docs/environments/git-worktrees) | 在 Git 项目上可以用独立 worktree 并行处理修改，支持本地和工作树之间交接 | 将老板正在编辑的目录和 AI 修改的副本分开。首版交付补丁，由用户决定是否合并 |

## 2. 从三套开源代码看到的设计

下面链接固定在调研时的提交，方便研发复核。分析只覆盖公开模型和文档，未部署这些系统做横向压测。

### Paperclip 把项目配置和运行时目录拆开

- [员工表](https://github.com/paperclipai/paperclip/blob/c42846153e94829406c31e90f6119da753d8b715/packages/db/src/schema/agents.ts#L18-L47)包含 companyId、汇报关系和预算。松屿的员工直接归一间项目办公室管理。
- [项目工作区表](https://github.com/paperclipai/paperclip/blob/c42846153e94829406c31e90f6119da753d8b715/packages/db/src/schema/project_workspaces.ts#L16-L35)记录 projectId、来源、cwd、仓库 URL 及是否主目录。它回答「从哪里开始」。
- [执行工作区表](https://github.com/paperclipai/paperclip/blob/c42846153e94829406c31e90f6119da753d8b715/packages/db/src/schema/execution_workspaces.ts#L18-L39)记录来源工单、项目工作区、实际目录、分支和最后使用时间。它回答「这次改动在哪里」。
- 松屿允许办公室调整默认根目录，历史任务仍记录实际使用的工作副本。修改默认值只影响后续选择。

### Plane 分开记录空间成员和项目成员

[WorkspaceMember](https://github.com/makeplane/plane/blob/6f1405541db8882ba343e8cf428ad1f56568735c/apps/api/plane/db/models/workspace.py#L198-L225) 与 [ProjectMember](https://github.com/makeplane/plane/blob/6f1405541db8882ba343e8cf428ad1f56568735c/apps/api/plane/db/models/project.py#L228-L283) 是不同的关系。松屿采用一间办公室对应一个项目的结构，省去第二级项目成员表。只借鉴权限分层，区分谁在办公室、谁能批准操作、员工可调用哪些工具。

### Vibe Kanban 分开保存工作区、仓库关联和会话

[Workspace](https://github.com/BloopAI/vibe-kanban/blob/09576b3e6589abe3ee11d090fc1abd506bc39272/crates/db/src/models/workspace.rs#L42-L62) 记录任务、分支和归档状态，[WorkspaceRepo](https://github.com/BloopAI/vibe-kanban/blob/09576b3e6589abe3ee11d090fc1abd506bc39272/crates/db/src/models/workspace_repo.rs#L12-L18) 记录每个仓库的目标分支，[Session](https://github.com/BloopAI/vibe-kanban/blob/09576b3e6589abe3ee11d090fc1abd506bc39272/crates/db/src/models/session.rs#L23-L34) 记录执行器与所属工作区。按这些关系可以做到同一任务换模型时保留文件，或者同一模型从相同起点试两个完全独立的方案。

其团队另有一篇[日志存储复盘](https://vibekanban.com/blog/goodbye-sqlite-for-logs)。在他们测量的数据库中，日志占约 98%。他们将日志移到每次执行独立的 JSONL 文件。松屿用 SQLite 保存业务状态与必要事件，调试日志按需脱敏、限量、定期清理。不要把每个输出片段、截图和完整终端记录都写进事件表。

## 3. 方案 B 的数据关系

```mermaid
flowchart TD
  G["全局 · 模板、模型连接定义、素材"] -.按需引用.-> W["Workspace · 项目办公室"]
  W --> D["workspace_roots · 目录清单"]
  W --> L["办公室布局与工位"]
  W --> E["员工实例"]
  W --> T["工单"]
  W --> S["员工会话"]
  W --> M["办公室与员工记忆"]
  E --> S
  T --> S
  T --> R["运行记录"]
  S -.模型执行.-> R
  D -.每次写入只选一个目标根目录.-> R
  R --> X["执行副本与基线"]
  X --> V["交付版本"]
  V --> A["检查、截图与补丁"]
```

| 范围 | 具体规则 |
| --- | --- |
| 全局 | 仅共享模板、模型连接定义和素材。建立新办公室时只引用这些资源，分别配置允许的模型与工具。连接定义不赋予使用权限 |
| 办公室 | 直接管理员工、工单、会话、记忆、预算、授权与布局。座位号在本办公室内唯一。楼层号可变，不能用来判定权限 |
| 根目录 | 一间办公室可登记多个 `workspace_roots`，例如前端可写、后端只读、文档只读。界面传目录 ID，后端解析真实路径并查验范围 |
| 工单 | 文件写任务只指定一个目标根目录。需要同时修改前后端时，分两张关联工单，各自交付补丁并汇总验收。纯对话无需绑定目录 |
| 会话与运行 | 按办公室、员工、工单、模型、执行环境和权限核对能否继续对话。每轮模型任务或脚本验证都有运行记录，脚本无需创建聊天 |
| 执行副本 | 保存实际目录、基线、端口和占用状态。首版使用独立 Git worktree 处理代码写入。切换、暂停和归档都不能顺带删除文件 |

## 4. 在游戏里如何使用

**进入办公室。** 大厅只按授权展示各办公室的待办数量。每个窗口各自选中一间办公室，电梯和快捷菜单调用相同的切换逻辑。切换时解绑旧订阅、清空选中工位和审批弹窗，按 workspaceId 分开缓存并忽略迟到的旧响应。打开新办公室后再加载该空间的聊天和截图。

**同一模板，两位小屿。** 商城的小屿正在修复结算页，记账的小屿只负责检查首页。两人可以用同一外观，分别拥有员工 ID、记忆和工具权限。进入记账后，商城任务可在后台继续运行。收到商城审批提醒时，先返回对应办公室核对任务，再作决定。

**把“试两种方案”做成游戏交互。** 老板提出「结算页做两个版本」。同一张工单选定前端根目录，从相同基线创建 A、B 两个独立副本，各自有会话、预览端口、补丁和测试证据。会议室大屏并排展示同一视口的截图与检查结果。老板选 A，系统只验收 A 的版本，保留 B 的记录。此设计借鉴 [Vibe Kanban 的一张工单关联多个工作区](https://vibekanban.com/docs/issue-management)，应在单方案交付跑通之后开发。

**关掉前台。** [Paradev 的后台服务](https://docs.paradev.com/keep-agents-running)独立于窗口管理终端。[它的运行模型](https://docs.paradev.com/superset-model)也提醒不同工作树仍会共享机器端口。松屿的 Node.js 服务要与画面分开运行。关浏览器后，仍在运行的本机服务可以继续处理任务。电脑睡眠、服务退出和断网必须单独标记，不能承诺持续在线。

| 用户操作 | 已有运行 | 新运行 | 文件和记录 |
| --- | --- | --- | --- |
| 切楼层或关闭页面 | 本机服务继续管理 | 调度规则不变 | 保留 |
| 暂停办公室调度 | 默认继续，另有停止入口 | 暂停派发，同步暂停自动重试 | 保留 |
| 停止某次运行 | 等执行器确认终态 | 未经确认不重发 | 保留部分结果 |
| 归档办公室 | 先暂停派发，取消排队，待运行结束且未知状态核对完毕再归档 | 禁止新派发 | 默认保留，可恢复 |
| 回收执行环境 | 只允许操作已确认无占用的环境 | 需要恢复时用已保存成果重建 | 列出未保存文件和回收范围，独立确认，只清理程序创建的副本 |

浏览器选择、办公室调度策略、归档标记、运行状态和副本生命周期分别记录。恢复归档后先保持暂停，用户确认后再恢复调度。可参阅 [Vibe Kanban 归档与删除](https://vibekanban.com/docs/workspaces/managing-workspaces)。

## 5. 从调研到 TypeScript 实现

方案 B 通过员工表的 workspace_id 固定归属。其他办公室需要相同岗位时，从模板新建员工。

[数据库参考草案](contracts/schema.sql)与[内存测试](contracts/schema.test.mjs)用于复核数据归属。以下用例还需要在服务端与浏览器联调，内存库无法验证操作系统权限、模型记忆或后台进程行为。

### 写任务只选一个根目录

[Codex 的本地项目说明](https://learn.chatgpt.com/docs/projects)提到多目录项目的主目录决定默认 Git 操作和指令发现。创建 worktree 时其他目录仍在。前端已建立独立副本，不代表后端目录也被隔离。写任务必须明确目标，即便默认目录已经存在也应显示给用户确认。

```typescript
type RunRequest = {
  workspaceId: string
  employeeId: string
  taskId: string
} & (
  | { mode: 'read'; rootIds: string[] }
  | { mode: 'write'; rootId: string }
)
```

运行时仍须校验输入。服务端从工单核对办公室、员工、目录归属与写权限，再把目标解析为实际执行副本。写模式拒绝额外目标和原始路径。若执行环境不支持限定目录范围，阻止写入并提示原因。

### 验收路线

| 开发节点 | 具体修改 | 可复现的验收 |
| --- | --- | --- |
| **M0–M1　确定归属** | 在 `apps/server/store` 维护 workspaces 与 workspace_roots。员工和工单直接关联 workspaceId，复合外键防止跨办公室关联。会话随运行保存，长期记忆与布局在后续阶段扩展 | 商城与记账可以各设 01 号桌。两位小屿身份不同。商城工单不能分派给记账员工 |
| **M2　单根写入** | 允许登记多个目录，启动时保存唯一写入目标、实际副本、基线、端口和权限。首版采用本机单写者策略 | 商城的前端允许修改，后端只读。拒绝双目标和越权写。修改默认目录不影响在途任务与旧证据 |
| **M5　切换与后台** | `packages/shared` 定义带 workspaceId 的命令、快照和事件。`apps/server` 核对资源归属。`apps/web` 按窗口切换并隔离订阅、截图和审批 | 同时开两个窗口，切换时不影响另一窗口与后台任务。旧审批、迟到响应、跨空间截图请求均不可串用 |
| **M5　生命周期** | 分开实现暂停派发、停止运行、归档恢复及副本回收 | 暂停不杀进程。归档保留工单与交付物。恢复后不会自动重跑。清理只处理明确选定的闲置副本 |

若迁移旧项目数据，先备份，每个旧项目建立一间对应的办公室，旧路径登记为首个根目录。按旧 ID 映射员工与历史证据，不按同名员工合并。再验证外键、记录数量和归属，确认可回滚后切换。

## 6. 必须独立验证的边界

1. **文件权限。** [Git 工作树](https://git-scm.com/docs/git-worktree)共享部分仓库数据与配置。文件隔离依赖[执行沙箱与工具审批](https://learn.chatgpt.com/docs/agent-approvals-security)。对高敏客户使用独立系统账号、容器或主机。登记目录时核对真实路径、祖先目录及仓库身份，首版禁止两个办公室复用同一底层仓库。
2. **并发和资源。** 未来放开并发前，按实际副本互斥写入，独立分配端口、缓存和测试数据库。每间办公室单独设置运行上限与预算，排队时预留额度，结束后按可信用量核销。缺少单价时只列用量。
3. **模型记忆。** [Claude Code 自动记忆](https://code.claude.com/docs/en/memory)默认按 Git 仓库组织，同一仓库的不同 worktree 可能共享记忆。每种执行器须分别核查会话、记忆文件和配置目录。复用模型连接定义时，不能带入另一间办公室的历史上下文。

**多空间演示目标**是建立商城和记账两间独立办公室，分别从模板创建小屿。给商城小屿派发只写前端目录的任务，切到记账后观察执行仍继续。返回商城核对交付，确认记账没有加载商城的文件、会话或记忆。
