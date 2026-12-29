# 松屿工作室的单机 HTTPS 部署

此参考镜像显式使用 `PINE_STORAGE=git`，未提供 LayerFS 宿主挂载。请勿将 LayerFS 工作室数据卷挂入该镜像。

这套配置把一个工作室实例放在自管 Linux 主机上。外部浏览器只接触 Caddy，工作室和 SQLite 留在专用容器网络及持久卷中。建议先用测试主机完成本机验收，确认域名、访问权限、数据备份与 Git 仓库的授权范围后再开放公网。

## 先在本机验收

安装 Docker Engine、Docker Compose v2.24.4 或更新版本及 Node.js 24.14 或更新版本。以下命令从项目根目录执行。

```sh
node deploy/smoke.mjs
```

测试会构建实际发布镜像，并启动独立的临时项目。只将测试代理映射到 `127.0.0.1` 的随机端口。脚本对测试用的本地 CA 进行证书校验，不修改系统证书库。它创建一个临时 Git 仓库，验证一次性入口、Secure Cookie、跨站请求拒绝、只读仓库的桌面和手机截图、内置演练的完整交付与重启后数据保留。结束时只清理本次随机项目、临时卷及本次生成的服务镜像。Docker 的构建缓存仍可复用。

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
docker compose up -d --build --wait
docker compose logs --tail 12 studio
```

登录链接含一次性 owner 票据，有效期 10 分钟。只在受信任的浏览器打开，确认地址栏域名和证书。不要把终端日志发送给团队、集中日志平台或工单系统。重启应用会使进程内的会话失效并产生新入口，可在管理终端执行 `docker compose restart studio` 后重新读取日志。

请在 **项目中心 → 访问权限** 为成员分配办公室和角色。使用成员自己的入口验证读写限制。owner 入口拥有整个实例的管理权限。应用严格核对 Host 和 Origin，Caddy 保留原始 Host，并及时转发进度事件。需要多层代理时，应另行审核域名、证书和来源边界。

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
umask 077
docker compose stop studio
docker compose run --rm -T --no-deps --entrypoint tar studio -C /var/lib/pine -cf - . > ../pine-data-backup.tar
tar -tf ../pine-data-backup.tar > /dev/null
docker compose up -d --wait
```

更新前保存对应代码版本与镜像信息，并单独备份证书卷。升级时运行 `docker compose up -d --build --wait`，检查健康状态并确认历史证据。恢复时使用与备份相匹配的版本，在新的空数据卷中解包受信任的归档，核对卷内文件只对应用用户可见。生产环境不要使用 `docker compose down -v`，它会删除具名卷。

## 配置依据

[Docker Compose 网络文档](https://docs.docker.com/compose/how-tos/networking/)说明专用网络与服务名解析。[Caddy 自动 HTTPS 文档](https://caddyserver.com/docs/automatic-https)说明证书申请和续期。Chromium 沙箱设置参照 [Playwright 容器文档](https://playwright.dev/docs/docker)。`playwright-seccomp.json` 取自 [Playwright v1.60.0](https://github.com/microsoft/playwright/blob/v1.60.0/utils/docker/seccomp_profile.json)，原始 SHA-256 为 `cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849`，本地副本在用户命名空间规则中加入了 Chromium 沙箱使用的 `chroot` 系统调用，容器仍移除全部 Linux capabilities。随附 [Apache 2.0 许可证](playwright-LICENSE.txt)。不要用关闭 Chromium 沙箱、关闭 seccomp 或增加特权来绕过启动失败。
