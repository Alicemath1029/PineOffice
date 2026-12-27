# Codex 执行适配器

应用通过 `index.ts` 调用 `startCodex` 和 `inspectTurn`。入口只接受服务端检查过的独立工作副本和当前工单的授权范围。应用使用当前用户在 Codex CLI 保存的登录。需要独立配置时，启动服务前可指定绝对路径 `PINE_CODEX_HOME`，用同一个目录作为 `CODEX_HOME` 完成 CLI 登录。

## 启动和权限

1. 每次运行创建一条独立的 `codex app-server --stdio` 连接。进程只继承许可列表中的本机环境变量，不继承应用启动票据、浏览器会话或环境变量中的密钥。
2. 每条连接执行一次 `initialize` 和 `initialized`。用 `config/read` 检查生效配置。若配置了 MCP，读取服务名称后，关闭探测连接，在新连接中逐个禁用，再复核配置。先创建线程并核对其实际工作目录、审批人、沙箱、目录许可和工具清单，检查通过才发送用户输入。
3. 如果 OpenAI 预设模型已经从当前登录的可见目录移除，派发前选用账号返回的可见默认模型，并发出活动通知。模型执行一旦开始，错误不会触发自动重派或自动换模型。
4. 只读线程使用 `read-only` 和 `never`，不接受新增授权。写线程使用 `workspace-write` 和 `on-request`，禁用任务网络和临时目录写入。`turn/start` 再发送独立的 `sandboxPolicy`。CLI 本身仍需要连接模型服务。
5. 权限请求必须与连接、线程、运行、请求 ID 和期限吻合。仅允许一次性决定。命令审批仅支持 `/bin/pwd` 和固定的 `/bin/ls` 变体。文件审批须有配套的同轮文件事件。额外写入根、路径跳转、链接、网络许可、会话级授权和未知请求会被拒绝。用户选择的是是否允许一次拟执行操作，最后是否执行成功仍以模型终态和复测结果为准。
6. 只允许受信任本机样例或经过确认的项目。CLI 的只读策略仍可能读取目录外的文件。日志只转发固定活动描述，最终文本另做常见凭据遮蔽和长度限制。敏感客户代码应在单独的系统账号或隔离主机中运行。

## 异常和核对

RPC 默认等待 45 秒，审批有效期两分钟。单次运行达到 30 分钟时主动请求停止，再等待最多十秒。中止请求的受理响应不会结束运行。只有对应的 `turn/completed` 或历史终态可以确认结果。单行响应上限为 8 MiB。

发送 `turn/start` 后断线、响应含冲突状态或无法判断实际执行结果时，状态为 `unknown`。恢复时仅通过 `thread/read` 和 `includeTurns` 读取已登记的线程，并匹配目录与轮次。不会枚举会话、接管桌面上的其他任务或重放启动指令。缺少可靠证据时，确认外部进程已停止后才能人工释放工位。

## 验证

在仓库根目录执行以下命令。第一组使用独立假进程和临时 SQLite 数据，第二组会运行本机 CLI，在空的临时配置目录导出非实验协议，并握手创建两条临时线程。两组均不发起模型轮次。

```sh
node --import tsx --test tests/codex/*.test.ts tests/domain/control.test.ts
node --import tsx tests/codex/compatibility.ts
```

`tests/codex/fixtures/protocol-0.144.6.json` 记录本机导出的关键字段、必填项、审批决定、沙箱选项和轮次状态。CLI 升级时用 `node --import tsx tests/codex/compatibility.ts --print-schema` 检查差异，复核保护策略与合成协议样本后再更新基线。协议依据见 [Codex App Server](https://learn.chatgpt.com/docs/app-server) 和 [审批与沙箱](https://learn.chatgpt.com/docs/agent-approvals-security)。
