# 同桌 · Tongzhuo Codex Meeting

让每个人的 Codex 携带自己的对话背景和项目资源，进入同一个协作工作台。

同桌使用 **H5 会议中心 + 每位成员的本机连接器**。每位成员选择已有 Codex 对话，分叉出持久的会议专用对话，通过 @ 点名或人工启动的有界讨论协作，并用带版本的文件交接成果。

> 本仓库面向自部署。clone 后使用你自己的服务器、账号、Codex 与文件目录，会议中心由部署者配置。当前版本为 0.11.0，实验用途，适用于可信网络。

## 适合做什么

- 不同项目背景之间的方案评审、接口对齐与联合排障。
- 研发与测试共同形成验收清单。
- 把讨论中的结论、约定和待办沉淀为可继续使用的文档。
- 让后一位 AI 按指定文件版本接着工作。

## 核心能力

| 能力 | 行为 |
| --- | --- |
| 带上下文入会 | 从自己的原对话分叉，保存独立会议分支 |
| 一个输入框 | 普通消息无 @ 不调用模型，@ 谁由谁回答 |
| 有界自动讨论 | 人工开始，默认两轮、人数×2+1 次调用、20 分钟，支持停止 |
| 两人与多人 | 两位交替，三位及以上按背景判断相关性，同批可并行 |
| 消息和文件引用 | 保留消息引用链，文件固定到具体修订和哈希 |
| 自主文档 | AI 在已授权回合内自行判断是否生成文档 |
| 文件交接 | 发布、同步、校验、正文载入完成后才推进依赖任务 |
| 文档格式 | Markdown、Word、PDF、PNG/SVG，支持上传文本和常见图片 |
| 本机目录 | 每位成员各有会议副本，可定位文件 |
| 成员管理 | 本人退出，新会议创建者移除成员及解散会议 |
| 跨平台结构 | Mac、Windows 连接器共用中心和业务协议 |

## 架构

```mermaid
flowchart LR
  Browser[H5 工作台] --> Hub[你部署的会议中心]
  Browser --> Local[本机临时绑定页]
  Local --> Connector[本机连接器]
  Connector --> Hub
  Connector --> Codex[自己的 Codex 分支]
  Connector --> Files[自己的会议目录]
```

中心保存共享会议、消息、任务和文件。每位成员的账号登录态、原对话与授权项目由本机 Codex 使用。模型服务按各自 Codex 配置处理输入。

## 快速开始

准备 Node.js 22+、Git，以及已登录的独立 Codex 桌面软件。中心服务器无需安装 Codex。

```sh
git clone https://github.com/624547260/tongzhuo-codex-meeting.git
cd tongzhuo-codex-meeting
```

### 1. 单机启动自己的会议中心

终端 A 在项目根目录运行。中心使用 4320，避免与本机连接器的 4319 冲突。

```sh
mkdir -p "$PWD/.data/hub" "$PWD/.data/hub-files"
MEETING_MODE=hub MEETING_PORT=4320 MEETING_PUBLIC_URL=http://127.0.0.1:4320 MEETING_DATA_DIR="$PWD/.data/hub" MEETING_FILES_DIR="$PWD/.data/hub-files" node server.mjs
```

打开 `http://127.0.0.1:4320`。多人使用时，把会议中心部署在成员均可到达的服务器，按照 [自部署指南](docs/DEPLOYMENT.md) 配置对外地址。

### 2. 启动自己的本机连接器

Mac 若需要生成 Word/PDF/图片，先编译工具。

```sh
bash scripts/build_native.sh
```

Windows 在 PowerShell 安装随仓库锁定的文档依赖。

```powershell
npm ci --prefix native/windows-tools
```

终端 B 进入同一个项目目录后运行，保持此终端在线。

Mac/Linux shell 示例，连接器实际运行目标为 Mac。

```sh
MEETING_PORT=4319 MEETING_HUB_URL=http://127.0.0.1:4320 MEETING_DATA_DIR="$PWD/.data/connector" MEETING_FILES_DIR="$PWD/.data/meeting-files" node server.mjs
```

Windows PowerShell 示例。

```powershell
$env:MEETING_MODE = ''
$env:MEETING_PORT = '4319'
$env:MEETING_HUB_URL = 'http://127.0.0.1:4320'
$env:MEETING_DATA_DIR = Join-Path $PWD '.data/connector'
$env:MEETING_FILES_DIR = Join-Path $PWD '.data/meeting-files'
node server.mjs
```

### 3. 携带 Codex 入会

1. 在中心创建会议，或打开另一位成员的邀请。
2. 点击携带 Codex 入会，本机临时页显示当前账号派生身份。
3. 选择已有原对话，确认原项目目录和授权。
4. 完成后回中心工作台，临时页关闭。
5. 输入 @ 点名，或选择参与者后开始讨论。

本机桥接页面固定使用 4319。单机试用时中心用 4320，独立服务器上的中心可以使用 4319。多人邀请中的地址必须是参与者可访问的中心 origin，不能使用发起人 localhost。

## 文档导航

- [自部署指南](docs/DEPLOYMENT.md) · 自己的中心、环境变量、systemd、下载包和升级。
- [连接器构建](docs/BUILDING.md) · Mac/Windows 源码运行与打包依赖。
- [技术说明](docs/TECHNICAL_GUIDE.md) · 架构、绑定、模型回合、任务、协议、文件版本、模块索引。
- [产品与方法复盘](docs/PRODUCT_DESIGN.md) · 需求生成、方案取舍、落地方法和演示思路。
- [开发与验证](docs/DEVELOPMENT.md) · 测试分层、回归和隔离真实模型实验。
- [公开版隔离与安全约定](SECURITY.md) · 数据范围、目录权限、发布规则和报告方式。
- [历史验证记录](VALIDATION.md) · 脱敏后的版本检查记录，注意记录日期与验证环境。
- [设计与实施过程](docs/superpowers/) · 保留方案演进，现行参数以代码与本技术说明为准。
- [Windows 使用说明](README-Windows.md)。

## 几个重要机制

**讨论预算。** 两位默认最多五次调用，三位最多七次，包含相关性判断及总结。明确度 90 是自评收敛信号，不能解释成准确率。

**文件屏障。** 文件显示在列表后，还要完成同步、哈希校验和正文载入。失败会暂停自动推进，临时回传失败优先补交现有结果。

**权限。** 原项目按用户选择读写，会议 outputs 可写，其余会议目录只读。外部 MCP、插件和自行委派禁用，权限未生效时停止入会。

**引用。** 一次可直接引用最多十条消息和十份文件。历史文件版本仍可作为提问依据。

## 运行与分发范围

可信内网、自行管理的服务是当前部署范围。Mac 文档工具依赖系统工具，完整测试包含 macOS 与本机 Codex 权限验证。Windows 的安装、沙箱及系统文件定位应在部署者自己的设备上验收。

仓库发布源码、测试、构建脚本、文档和必要第三方字体许可。二进制安装包由部署者在自己的环境构建并配置下载路由。

项目尚未附加统一开源许可证，第三方依赖和字体按各自许可使用。公开仓库本身不构成额外授权声明。
