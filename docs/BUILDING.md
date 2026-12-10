# 本机运行与连接器构建

## 1. 源码运行

Node.js 22+，Mac 或 Windows 本机已经安装并登录独立 Codex 桌面软件。连接器复用自己的账号与原始对话。

核心服务没有根目录第三方 Node 依赖。中心可以直接 `node server.mjs`，但需先设置 hub 模式和自己的目录。

Mac 使用 Xcode Command Line Tools 的 Swift 编译原生转换工具。

```sh
bash scripts/build_native.sh
```

Windows 在项目根目录运行。

```powershell
npm ci --prefix native/windows-tools
```

脚本以锁文件安装文档依赖。仓库随附中文字体和 OFL 许可。准备好后按 README 的连接器环境变量运行。

## 2. Mac App 构建

需要 macOS、Swift、AppleScript 编译器、codesign、Python 3，以及从 Node 官方分发取得的两个架构运行时和许可文件。

先编译原生工具，再设置实际文件路径。

```sh
bash scripts/build_native.sh
export MEETING_NODE_ARM64=/ABSOLUTE/PATH/TO/arm64/node
export MEETING_NODE_X64=/ABSOLUTE/PATH/TO/x64/node
export MEETING_NODE_LICENSE=/ABSOLUTE/PATH/TO/node/LICENSE
python3 scripts/package_mac.py
```

输出目录由 package.json 版本生成，包含 App 与 ZIP。脚本使用临时 adhoc 签名。正式分发的开发者签名和公证由发布者处理。

App 不预设远端地址。若通过 shell 启动包内 start.sh，可设置 MEETING_HUB_URL。也可用本机接口保存中心设置，以下请求只对自己的回环页面有效。

```sh
curl -X POST http://127.0.0.1:4319/api/local/hub   -H 'X-Meeting-Local: 1'   -H 'Content-Type: application/json'   -d '{"hubURL":"http://meeting.example.invalid:4319"}'
```

调用前换成自己的中心地址。已有状态优先恢复本机保存的设置。

## 3. Windows x64 便携包构建

准备 Windows x64 Node 可执行文件、Node LICENSE 和按锁文件安装的 Windows 文档依赖目录。建议在 Windows x64 构建环境安装，确保原生 .node 文件架构匹配。

PowerShell 示例。

```powershell
npm ci --prefix native/windows-tools
$env:MEETING_NODE_WINDOWS = 'C:\ABSOLUTE\PATH\node.exe'
$env:MEETING_NODE_LICENSE = 'C:\ABSOLUTE\PATH\LICENSE'
$env:MEETING_WINDOWS_MODULES = Join-Path $PWD 'native/windows-tools/node_modules'
python scripts/package_windows.py
```

脚本检查 Node 及原生依赖的 PE x64 架构，复制白名单程序、运行时、字体和许可证，生成逐文件哈希清单与 ZIP。

用户完整解压后双击“启动同桌.cmd”。运行时和依赖随包提供，配置中心为自己的服务地址。

## 4. 平台适配原则

统一成员协议、任务、文件与讨论逻辑。平台层处理 Codex 定位、进程、目录、系统文件定位及原生沙箱。

CODEX_BIN 应指向真正的 CLI 可执行文件。不要指向桌面图形界面的启动程序或 npm cmd 包装器。Windows 脚本会探测桌面安装目录及 MSIX 安装位置。

## 5. 构建产物管理

bin、dist、node_modules 和安装包均由 .gitignore 排除。每次发布都核对文件清单、运行时架构、第三方许可、ZIP 完整性与哈希。

不要从自己的运行目录全量打包。已有打包脚本按明确目录复制程序，运行状态始终放在独立目录。
