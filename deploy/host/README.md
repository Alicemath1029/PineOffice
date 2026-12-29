# 在 Linux 主机上运行 PineOffice Web

适合一台受信任的专用测试机。浏览器与手机访问同一 HTTPS 域名，Caddy 只转发到本机 `127.0.0.1:4173`。一个非特权服务进程独占这台机器上的一个工作室。应用使用 LayerFS 2.0.1 和本地 SQLite，默认禁用模型调用。无需 Git、Docker 或桌面应用。旧 Git 工作室见[兼容部署](../README.md)。

**先用独立的空工作室演练。** 不要把个人桌面库或生产目录直接接入 Web，也不要让两台机器、两个服务、桌面程序或外部写入者共用数据。应用的实例锁不能约束直接改写数据库或版本库的其他程序。这个示例不负责生产切换、回滚或跨机高可用。

## 准备主机和制品

- 使用带 systemd 的 Linux x86_64 或 aarch64 主机。工作室放在本机 ext4、XFS 或 Btrfs 上。准备 Node.js ≥ 24.14（本例为 `/usr/bin/node`）、pnpm 11.25.0、FUSE 3、Chromium 系统依赖和独立的 Caddy 2 服务。核实发行版允许非特权 Chromium 沙箱。
- 按 [LayerFS 安装说明](https://github.com/Ephemeral-AI-Lab/layerfs/blob/v2.0.1/docs/install/README.md) 获取固定的 [v2.0.1](https://github.com/Ephemeral-AI-Lab/layerfs/releases/tag/v2.0.1) Linux 主机包和同架构 Linux bundle，核验发布摘要。两个包按[官方目录结构](https://github.com/Ephemeral-AI-Lab/layerfs/blob/v2.0.1/install.sh)放在同一目录，例如 `/opt/layerfs-v2.0.1/bin/layerfs` 和 `/opt/layerfs-v2.0.1/bundle/linux-x86_64/bundle.json`。保留整套文件。使用真实路径，避免 `current` 之类的活动链接。
- 准备专用域名。按 [Caddy 自动 HTTPS 要求](https://caddyserver.com/docs/automatic-https)核对 A/AAAA 记录、TCP 80/443 和持久化证书目录。限制访问来源。外网不要开放 4173、管理 API、Docker 或共享目录。不要让其他本机用户或不受信任的程序占用上游端口。
- [LayerFS 2.0.1 已知问题](https://github.com/Ephemeral-AI-Lab/layerfs/releases/tag/v2.0.1#known-problems)包括 Linux 挂载中大批并行删除引发 I/O 错误并可能丢失未提交内容。不要在写挂载内执行依赖重装或批量清理。遇到异常先保留现场、核对版本并独立保全文件。

在独立构建机上，以普通构建用户从经审核的干净源码根目录运行。构建和下载需联网，服务运行时使用[随依赖安装的 Chromium](https://playwright.dev/docs/browsers#hermetic-install)。

```sh
pnpm install --frozen-lockfile --package-import-method=copy
pnpm run build
PLAYWRIGHT_BROWSERS_PATH=0 pnpm exec playwright install chromium
node --import tsx --test tests/domain/host-deployment.test.ts
```

核对制品来源和摘要后，由管理员把 `dist/`、`fixtures/storefront/`、`package.json`、`node_modules/`（保留内部链接和浏览器）、`deploy/host/` 安装到全新的 `/opt/pine-office`。保留配套的受信源码及工具用于离线备份。程序、LayerFS、配置和父目录由 root 持有，禁止组和其他用户写入，服务用户须可读、可执行。控制器、私钥、额外运行凭据和工作室数据不要放进制品。

## 安装示例

下列命令供管理员在**全新专用测试机**分步执行。遇到已有账号、配置、目录或服务，先核对归属并备份，不要覆盖。服务用户禁止交互登录，不加入 sudo、docker 等组。只给它访问已审核副本和运行所需文件的权限。

```sh
cd /opt/pine-office
sudo useradd --system --user-group --home-dir /var/lib/pine-office --no-create-home --shell /usr/sbin/nologin pine-office
sudo install -d -o pine-office -g pine-office -m 0700 /var/lib/pine-office /var/lib/pine-office/studio
sudo install -d -o root -g pine-office -m 0750 /etc/pine-office /srv/pine-office /srv/pine-office/imports
sudo install -o root -g pine-office -m 0640 deploy/host/pine-office.env.example /etc/pine-office/pine-office.env
sudo install -o root -g root -m 0644 deploy/host/pine-office.service /etc/systemd/system/pine-office.service
sudoedit /etc/pine-office/pine-office.env
```

将 [Caddyfile](Caddyfile) 的内容用于独立站点的 `/etc/caddy/Caddyfile`。将两处 `https://pine.example.com` 换成同一个实际小写域名，保留 HTTPS，省略端口、路径和末尾斜杠。不要复写 Host 或 Origin，不要缓存 API 或自动重发写请求。[Caddy 会及时转发 SSE](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#streaming)。示例关闭 Caddy 管理接口，开启一年 HSTS，改动代理配置后需在停机窗口重新启动 Caddy。

`host.mjs` 直接读取[示例配置](pine-office.env.example)，每行一个字面量 `KEY=value`，不加引号，不展开变量，不用 shell 加载。单独使用 `node dist/apps/server/main.js` 不会读取这个文件。

| 配置 | 作用 |
| --- | --- |
| `PINE_PUBLIC_ORIGIN` | 固定站点来源，必须与代理一致 |
| `PINE_ENTRY_SOCKET` | 固定为 `/run/pine-office/entry.sock`。systemd 创建服务用户独占的 0700 目录 |
| `PINE_LAYERFS_BIN` | 经核验的原生 CLI 绝对路径 |
| `PINE_REMOTE_MODELS` | 省略或 `0` 时强制 `--offline`。仅 `1` 允许发现已安装的执行器 |
| `PINE_REPO`、`PINE_WRITE` | 可选，可逐行重复，分别对应 `--repo` 和 `--write` |

**项目授权。** 初次演练不配置外部项目。需要导入时，管理员先审核内容，排除私钥、凭据、工作室目录和无关历史，制作独立、静止、对服务用户只读的副本。每行明确指定 `/srv/pine-office/imports/` 的一个直接子目录，禁止链接、重复和嵌套。服务首次启动时导入，所有者在网页选择已授权项目。`PINE_WRITE` 只允许改动 LayerFS 内的副本。后续启动按原路径确认授权，不会同步源目录的新内容或写回原目录。撤销前先排空相关任务，停机移除配置后重启并核对。Web 不提供宿主目录选择器、维护或升级控制入口。

**执行器默认关闭。** 保留 `PINE_REMOTE_MODELS=0`。服务单元又通过 [systemd IP 过滤](https://man7.org/linux/man-pages/man5/systemd.resource-control.5.html)仅放行回环。该过滤依赖宿主 cgroup/BPF 支持，请在目标机复核并配置独立出站限制。它不能隔离同用户进程、回环代理或 Unix 套接字。

仅当专机、项目、模型供应商和调用预算均已授权时，才在停机窗口改为 `1`。先核对并取消不应恢复的排队任务、计划和审批。为专用账号准备可信 CLI 和独立登录，按供应商要求由管理员单独管理凭据，禁止写入示例、仓库或日志。通过受审的 systemd 覆盖配置仅追加批准的 `IPAddressAllow=` 目的地址，连同 DNS 和主机防火墙一起验收，保留默认拒绝。此开关允许发现所有已安装且配置完成的支持项，模型可能收到项目内容并产生费用。宿主工作区只隔离文件版本，同一系统身份可能接触登录套接字和数据。不运行不受信任的项目脚本，不开放 Docker 套接字。需要容器的构建、测试或模型策略在此主机上不可用。

## 预检、启动和首次登录

```sh
cd /opt/pine-office
sudo -u pine-office -H /usr/bin/node deploy/host/host.mjs check
sudo systemd-analyze verify /etc/systemd/system/pine-office.service
sudo -u caddy -H caddy validate --config /etc/caddy/Caddyfile
sudo systemctl daemon-reload
sudo systemctl start pine-office
sudo systemctl status pine-office --no-pager
sudo -u pine-office -H /usr/bin/node deploy/host/host.mjs ready
ss -ltn 'sport = :4173'
```

`check` 核对配置、实际路径、专用身份和目录权限、构建入口、LayerFS 版本与包布局、FUSE 前置条件以及常用 Docker 套接字权限。启动会重查，且要求运行目录已由 systemd 创建。它不创建工作室、不申请入口、不验证实际挂载。Linux 非 root 挂载需要发行版的 setuid `fusermount3`、可用的 `/dev/fuse` 和宿主挂载可见性。不要手动设置特权位或为服务提权。使用额外的[服务隔离选项](https://man7.org/linux/man-pages/man5/systemd.exec.5.html)前重新验证挂载、异常后的可见性及卸载。

确认只监听 `127.0.0.1:4173`。`ready` 以正确的 Host 访问回环 `GET /health/ready`，超时 5 秒，只接受 200 和 `{"ready":true}`。只读或尚未就绪可返回 503。初始化期间可稍后重新探测。就绪不代表已完成写入、挂载、模型、证书或浏览器验收。

确认 Caddy 已加载上面的配置后，从网络侧核对证书和就绪响应。下面两条使用域名的命令都要替换示例域名。

```sh
sudo systemctl start caddy
curl --fail --max-time 10 https://pine.example.com/health/ready
sudo -u pine-office -H env PINE_ENTRY_SOCKET=/run/pine-office/entry.sock PINE_PUBLIC_ORIGIN=https://pine.example.com /usr/bin/node dist/apps/server/main.js --entry
```

只在不记录输出的受信管理终端执行最后一行。使用返回的一次性链接在可信浏览器打开，核对地址与证书。链接 10 分钟内有效，过期可再次申请，无需重启。不要分享所有者链接、截图或终端历史。服务日志不打印入口。成员用「项目中心 → 访问权限」分配的独立账号链接，可在手机上直接打开，核对办公室、角色和撤销效果。

## 验收、诊断与安全停机

1. 在隔离的测试机按上面的步骤启动，确认无凭据的工作室 API 拒绝访问。用内置演练完成派单、修改、验证、返工、验收和下载。核对真实 LayerFS 写挂载、版本保存、正常卸载及双端 Chromium 截图。在真实手机检查 HTTPS 登录、任务详情、断网恢复、事件更新和会话退出。
2. 检查服务状态与受限日志。域名不一致时先比对 Caddyfile 和 `PINE_PUBLIC_ORIGIN`。拒绝启动时核对数据独占、权限、版本及套接字，不能删除锁或未核实的运行目录。未确认的模型、写入、挂载、导入或发布必须先核对，禁止重放。
3. 演练重启。先通知成员停止操作，取消未执行的计划和排队任务，等待审批、模型、验证、预览及交接结束。按[离线备份手册](../../docs/architecture/offline-backup.md)核对没有待处理的工作区、外部副作用和恢复申请。关闭对外入口后再停服务。

```sh
sudo journalctl -u pine-office -u caddy --since today --no-pager
sudo systemctl stop caddy
sudo systemctl stop pine-office
sudo systemctl status pine-office --no-pager
sudo -u pine-office -H env LAYERFS_ROOT=/var/lib/pine-office/studio/layerfs LAYERFS_CALLER=pine_office /opt/layerfs-v2.0.1/bin/layerfs workspace list --detail
```

使用与配置一致的 CLI 位置。核对列表完整且为空，等待守护进程自然退出，核查残余进程和挂载。服务单元使用 [KillMode=mixed 和 SendSIGKILL=no](https://man7.org/linux/man-pages/man5/systemd.kill.5.html)，先让 Node 收到终止信号并排空，避免超时后强杀整个进程组。崩溃后不自动重启。超时或状态不清时保持入口关闭，保留未保存目录和进程，不强卸载、不递归删除、不重启主机。

## 备份、恢复和再次上线

停服并完成上述核对后，按[完整离线备份流程](../../docs/architecture/offline-backup.md)操作。以下示例在受信源码根目录执行。示例中的两个独立加密介质挂载点须提前就绪，目录由服务用户独占，备份密钥仅在离线维护期间提供。只在首次创建密钥时执行 `keygen`。

```sh
key=/mnt/pine-keys/studio.key
archive=/mnt/pine-backups/studio-$(date +%Y%m%d-%H%M%S)
data=/var/lib/pine-office/studio
pine_backup() {
  sudo -u pine-office -H env PINE_LAYERFS_BIN=/opt/layerfs-v2.0.1/bin/layerfs /usr/bin/node --import tsx scripts/offline-backup.ts "$@"
}
pine_backup keygen "$key"
pine_backup create "$data" "$archive" "$key"
pine_backup verify "$archive" "$key"
```

- 核对并另存摘要和时间。离线备份包含数据库、版本库与交付证据，原始外部项目、制品、配置、凭据和证书需分别保管。不要单独回滚 SQLite 或直接运行归档副本。
- 在独立测试机使用合成项目演练一次停机还原。按手册保全原数据，确保原绝对路径不存在、父目录仍由服务用户控制，验签后执行 `pine_backup restore "$data" "$archive" "$key"`。还原会停用旧账号和计划并启用紧急停止。先在同机、同账号、无反代的独占本地维护窗口，使用同版本 CLI、相同的 `--data` 与授权目录，以 `--offline --storage layerfs` 启动，不设置远程入口变量。仅通过可信本机浏览器或管理员私有 SSH 回环隧道核对账单、历史版本、未知操作和证据，由所有者决定是否解除停止。完成后先退出本地实例，确认写入者已退出。
- 取下密钥和备份介质，再按「预检、启动和首次登录」重启，确认旧会话失效、任务与证据仍在、未知操作没有重发。观察日志、资源与访问权限。需要开机常驻时，验收后由管理员执行 `sudo systemctl enable pine-office caddy`。更换制品前单独审核兼容性、迁移和恢复计划。生产切换及回滚由外部 Supervisor 决定。
