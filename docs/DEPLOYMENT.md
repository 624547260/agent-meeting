# 自部署指南

本项目由部署者运行自己的会议中心，每位成员运行自己的连接器。文中的 localhost 是单机示例，`meeting.example.invalid` 是必须替换的占位域名。

## 1. 部署清单

- Linux、Mac 或 Windows 上的 Node.js 22+ 运行环境。
- 仅中心运行时不依赖 Codex、Swift 或文档转换库。
- 供所有参与者到达的中心地址及端口。
- 中心数据、文件、备份和程序目录分别规划。
- 成员电脑已安装并登录 Codex，且端口 4319 可供本机连接器使用。

## 2. 独立服务器启动

先 clone 仓库，进入项目目录。自行选择运行数据位置，以下示例在当前目录创建忽略的数据区。

```sh
mkdir -p "$PWD/.data/hub" "$PWD/.data/shared-files"
export MEETING_MODE=hub
export MEETING_PORT=4319
export MEETING_PUBLIC_URL=http://meeting.example.invalid:4319
export MEETING_DATA_DIR="$PWD/.data/hub"
export MEETING_FILES_DIR="$PWD/.data/shared-files"
node server.mjs
```

启动前把 `MEETING_PUBLIC_URL` 换成你自己的可达地址。它决定返回的邀请 origin，不包含路径、账号、查询或片段。

验证自己的健康接口。

```sh
curl http://127.0.0.1:4319/api/hub/status
```

返回 mode 为 hub。中心模式的 `/api/local/*` 会被拒绝，这是正常边界。

## 3. 本机连接器连接自己的中心

Mac shell 示例。

```sh
export MEETING_MODE=''
export MEETING_HUB_URL=http://meeting.example.invalid:4319
export MEETING_PORT=4319
export MEETING_DATA_DIR="$PWD/.data/connector"
export MEETING_FILES_DIR="$PWD/.data/meeting-files"
node server.mjs
```

PowerShell 对应使用 `$env:变量名` 赋值，目录用 `Join-Path $PWD` 生成绝对路径。按 BUILDING.md 安装本机文档工具。

连接器默认没有预设远端中心。中心 H5 的邀请仍会传递目标中心，首次配置和程序包分发应使用部署者自己的地址。

已有 settings.json 的中心配置优先从本机保存状态恢复。改变环境变量做隔离试验时，使用新的 MEETING_DATA_DIR，避免误用以前保存的设置。

## 4. 环境变量表

| 配置 | 中心/连接器 | 说明 |
| --- | --- | --- |
| MEETING_MODE | 中心 | hub 启动中心，其余为连接器模式 |
| MEETING_PORT | 两者 | 默认 4319，同机中心建议 4320 |
| MEETING_PUBLIC_URL | 中心 | 返回邀请使用的对外 origin |
| MEETING_HUB_URL | 连接器 | 首次配置的中心地址，可留空 |
| MEETING_DATA_DIR | 两者 | 必须使用绝对路径 |
| MEETING_FILES_DIR | 两者 | 共享文件或本机副本根目录 |
| MEETING_BACKUP_DIR | 中心 | 解散时需要清理的应用备份目录，按实际配置 |
| MEETING_MAC_PACKAGE | 中心 | 自己构建的 Mac ZIP 绝对路径 |
| MEETING_WINDOWS_PACKAGE | 中心 | 自己构建的 Windows ZIP 绝对路径 |
| CODEX_BIN | 连接器 | 桌面内置 Codex CLI 的可执行文件 |

根目录提供 `.env.hub.example` 与 `.env.connector.example`。复制为本地 .env 文件，修改绝对路径后，可用 Node 的 `--env-file` 加载。示例 env 文件中的变量值不做 shell 的 $HOME 或 $PWD 展开。

## 5. systemd 用户服务

仓库 `scripts/central-hub.service` 是模板。可按如下目录安排自己的发布。

```text
~/apps/codex-meeting/
  current/ 或指向发布目录的链接
  runtime/bin/node
  config/hub.env
  data/
  shared-files/
  backups/
  downloads/
```

调整模板路径和 hub.env，将模板按下面的目标文件名安装到自己的用户 systemd 目录后执行。

```sh
mkdir -p "$HOME/.config/systemd/user"
cp scripts/central-hub.service "$HOME/.config/systemd/user/tongzhuo-hub.service"
systemctl --user daemon-reload
systemctl --user enable --now tongzhuo-hub.service
systemctl --user status tongzhuo-hub.service
journalctl --user -u tongzhuo-hub.service -n 50 --no-pager
```

若要求注销后运行或开机启动，按自己的服务器管理策略启用用户 linger。服务权限、端口和目录属主由部署者配置。

## 6. 连接器安装包下载

分别按 BUILDING.md 构建自己的程序包，中心配置两个 ZIP 路径。

```sh
export MEETING_MAC_PACKAGE=/ABSOLUTE/PATH/TO/mac.zip
export MEETING_WINDOWS_PACKAGE=/ABSOLUTE/PATH/TO/windows.zip
```

重启自己管理的中心后，`/download/mac` 和 `/download/windows` 提供配置的文件。H5 按当前平台选择下载入口，未知平台保留选择。

发布包不得携带真实会议状态、账号、私钥、日志、项目目录或本机数据。用发布前检查方法审查自己的包。

## 7. 网络和入口

浏览器访问中心、本机连接器访问中心、连接器访问本机 Codex 是三段独立链路。分别确认页面、中心健康和本机加载结果。

中心 API 依赖房间密钥及成员会话，当前用于可信网络。反向代理部署时保留请求 Host、Origin 与实际 origin 的一致性，先验证建房、绑定、上传下载和成员心跳。

源服务使用 HTTP。需要 TLS、身份网关或公网访问时，由部署者建立对应的认证和网络边界，先在自己的环境验收。

## 8. 升级与备份

1. 保留自己的配置、元数据、共享文件及发布版本。
2. 检查是否有在途模型任务，等空闲再切换程序。
3. 把新程序放入独立发布目录，运行检查。
4. 切换 current，重启自己的服务，验证健康、旧房间及下载。
5. 必要时回滚程序，并检查新旧数据格式兼容。

中心重启会停止自动讨论，由人决定继续。解散会清理应用管理范围中的共享记录和文件，备份策略须与该语义一致。
