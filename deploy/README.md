# 松屿工作室的 Docker Compose 部署

这里提供 Git 兼容工作室的离线部署。如需使用默认的 LayerFS 存储，请参阅[宿主机部署](host/README.md)。镜像固定使用 `PINE_STORAGE=git` 和 `--offline`，不提供 LayerFS 宿主挂载。请勿将 LayerFS 工作室数据卷挂入该镜像。

这套配置把一个工作室实例放在自管 Linux 主机上。外部浏览器只接触 Caddy，工作室和 SQLite 留在专用容器网络及持久卷中。建议先用测试主机完成本机验收，确认域名、访问权限、数据备份与 Git 仓库的授权范围后再开放公网。

## 先在本机验收

安装 Docker Engine、Docker Compose v2.24.4 或更新版本及 Node.js 24.14 或更新版本。以下命令从项目根目录执行。

```sh
node deploy/smoke.mjs
```

脚本构建实际发布镜像，创建随机命名的 Compose 项目、临时卷和只读 Git 仓库。仅将测试代理映射到 `127.0.0.1` 的随机端口。Node 通过这个项目的本地 CA 校验证书和主机名。独立的沙箱 Chromium 容器为本次测试额外信任经核验的证书公钥，不挂载工作室数据或证书卷，不修改系统信任库。

冒烟覆盖两个服务的就绪检查、静态资源压缩、私有一次性入口、Cookie 属性、跨站请求拒绝、只读仓库的桌面和手机截图、内置演练和重启后的历史报告。浏览器按 390 × 844 模拟触控设备，检查所有者及访客登录、进度页、SSE 实时更新、角色隔离和退出。结束时仅清理测试项目、临时卷及对应的服务镜像，保留构建缓存。公网域名、证书签发和实体手机仍需在部署环境验证。

构建阶段需下载固定版本基础镜像、npm 包、Debian 依赖及锁文件对应的 Chromium。拉取 npm 包慢时可以在 shell 里给 `NPM_CONFIG_REGISTRY` 设置受信任的 HTTPS 源。不要在构建参数中添加令牌或密码。生产运行阶段关闭了模型调用。

## 部署前准备

1. 准备一台有持久存储的主机，预留至少 4 GB 内存与足够的镜像、数据和备份空间。检查系统允许 Chromium 所需的非特权用户命名空间。运行上面的 smoke，遇到沙箱报错请使用兼容的宿主环境。
2. 把自己的域名解析到该主机，核实 IPv4 和 IPv6 的记录。确认 TCP 80、443 可由客户端和证书颁发机构访问。UDP 443 用于 HTTP/3。请勿公开应用端口 4173、Docker API 或 Caddy 管理接口。
3. 仅在受信任的管理终端执行下面的命令。把示例域名改成实际域名，使用小写主机名，不带协议、端口、路径或结尾斜杠。在同一会话保持这些环境变量，或通过私有运维配置注入。

```sh
cd deploy
export PINE_HOST=pine.example.com
export PINE_TIME_ZONE=Asia/Shanghai
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 120
docker compose ps
curl --fail --show-error --silent --max-time 10 "https://$PINE_HOST/health/ready"
```

两个容器都应显示 `healthy`。工作室直接检查就绪接口，代理通过仅在容器内回环监听的 8080 端口检查上游。再从外部网络运行上述 HTTPS 检查，确认域名解析和证书生效。健康时返回 HTTP 200 和 `{"ready":true}`，无需登录。只读降级时返回 503，`--wait` 会失败，代理仍允许查看历史。请核对 `docker compose ps` 和 `docker compose logs --tail 50 studio proxy`，检查磁盘、数据库状态及证书签发。不要关闭证书校验、删除数据卷或自动重试写操作。

## 登录和手机访问

在私有管理终端执行以下命令，获取一个所有者入口。

```sh
docker compose exec -T studio node dist/apps/server/main.js --entry
```

命令通过工作室容器内的 `/tmp/pine-owner/entry.sock` 请求链接。套接字位于私有临时目录，未映射到宿主机。服务日志不会打印入口。链接仅可使用一次，10 分钟内有效，包含对整个工作室的管理权限。只在受信任的浏览器打开，确认地址栏域名和证书。不要把命令输出写入日志、工单或共享终端。换设备、过期或退出后可直接再次运行命令，无需重启服务。重启后原会话和未使用的所有者入口均失效。

1. 先在电脑上选定办公室，在 **项目中心 → 访问权限** 为每位成员分别创建访问链接。仅查看进度时选择访客，按需指定有效期。通过私密渠道把对应链接交给本人。设备遗失时撤销该账号。
2. 在手机系统浏览器中打开完整 HTTPS 链接，保留末尾的 `#entry=…`。登录成功后地址栏应自动移除票据。核对办公室名称和角色，手机默认显示「进度」。同一浏览器已有其他身份时，请退出后再打开，或使用独立浏览器配置。
3. 在电脑上更新测试工单，确认手机自动同步。检查访客无法管理账号，并从 **项目中心 → 访问权限** 退出。需要多层代理时，保留原始 Host 和 Origin，禁止缓存会话与 API 响应，关闭 SSE 缓冲。内置 Caddy 仅压缩 `/assets/*`，事件流直接转发。

## 可选的只读仓库

准备一份独立的、已有提交的本地 Git 副本。不要挂载用户主目录、工作室数据库、部署源代码、私钥、云凭据、包含令牌的远程地址或 Docker 管道。容器只需要读这个单独仓库及其 `.git`。Linux 上请核对副本归属与容器用户匹配，默认是 Node 镜像的 UID 1000。Git 拒绝目录所有者时，应单独制作权限合适的副本，保留 Git 的归属保护。

```sh
export PINE_REPO=/srv/pine-fixtures/project
docker compose -f compose.yaml -f compose.repo.yaml config --quiet
docker compose -f compose.yaml -f compose.repo.yaml up -d --build --wait
```

进入工作室后，在仓库管理中连接已授权的仓库。后续所有 Compose 命令沿用相同的 `-f compose.yaml -f compose.repo.yaml` 组合。撤销挂载前先核实没有任务使用仓库。应用可读已提交基线，临时运算只发生在独立副本中。授权前检查仓库中的机密内容，尤其是 Git 历史中曾经提交过的凭据。

## 支持范围

- 单实例运行。`studio_data` 保存数据库、办公室数据与交付证据。`tls_data` 和 `tls_config` 保存 Caddy 的证书、私钥与配置。不要让多个实例共享同一 SQLite 数据目录。
- 使用非 root 用户、只读容器文件系统、独立内部网络与资源限制。应用只向代理所在网络监听。Caddy 可访问外部证书服务。代理的公开站点会发送一年 HSTS 响应头，请使用专用域名并持续维护 HTTPS。
- 支持办公室、工单、年鉴、内置演练、离线静态 HTML 验证及桌面和手机截图。用户浏览器禁用 WebGL 时可使用列表。验证 Chromium 采用 Playwright 1.60.0 配套版本并保留沙箱。
- 镜像使用 `--offline`，不提供真实模型、macOS 目录选择器或桌面通知。远程会话关闭本机数据管理接口。没有挂载 Docker socket，受信任项目的 npm 构建与测试在此部署中不可用。可以在独立、受信任的环境构建后，把静态产物提交到预览仓库。
- 未内置跨机高可用、外部身份提供商或云主机自动开通。请在自己的环境管理主机、访问策略、补丁、备份和恢复演练。

## 更新和备份

备份前让任务自然完成，确认没有待审批或执行中的变更，然后停止应用。以下示例在 `deploy` 目录执行，产生的归档包含所有办公室数据与可能的敏感信息，须加密保存并限制访问。

```sh
(
  set -eu
  umask 077
  backup="$(mktemp -d "$HOME/pine-backup.XXXXXXXX")"
  docker compose stop studio
  docker compose run --rm -T --no-deps --entrypoint tar studio -C /var/lib/pine -cf - . > "$backup/data.tar"
  tar -tf "$backup/data.tar" > /dev/null
  printf '%s\n' "$backup/data.tar"
  docker compose start studio
)
```

重新启动后复查就绪状态。如果归档或检查失败，脚本会停在当前步骤。核对服务状态、可用空间和备份后再决定是否恢复服务。列出归档目录只能排查部分损坏。更新前保存对应代码版本与镜像信息，单独备份证书卷，在隔离项目和新空卷上用匹配版本做还原演练，核对应用用户权限、历史工单和报告内容。升级与回退须由外部运维控制，先核对兼容性、在途任务和唯一写入者。生产环境不要使用 `docker compose down -v`，它会删除具名卷。

## 配置依据

[Docker Compose 网络文档](https://docs.docker.com/compose/how-tos/networking/)说明专用网络与服务名解析。[Caddy 自动 HTTPS 文档](https://caddyserver.com/docs/automatic-https)说明证书申请和续期。Chromium 沙箱设置参照 [Playwright 容器文档](https://playwright.dev/docs/docker)。`playwright-seccomp.json` 取自 [Playwright v1.60.0](https://github.com/microsoft/playwright/blob/v1.60.0/utils/docker/seccomp_profile.json)，原始 SHA-256 为 `cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849`，本地副本在用户命名空间规则中加入了 Chromium 沙箱使用的 `chroot` 系统调用，容器仍移除全部 Linux capabilities。随附 [Apache 2.0 许可证](playwright-LICENSE.txt)。不要用关闭 Chromium 沙箱、关闭 seccomp 或增加特权来绕过启动失败。
