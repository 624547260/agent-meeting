# 开发与验证

## 阅读入口

先读 TECHNICAL_GUIDE.md，按 server → hub → bindings → connector/rpc → discussions → references → meeting-files/file-context 理解主链路。

目录 lib、public、scripts、test 与 docs 分别承载核心模块、界面、工具、回归和方案。docs/superpowers 保留设计演进，早期数字可能与现行实现不同，当前以代码和技术说明为准。

## 完整测试的前置条件

- Node.js 22+。
- Mac 原生文档工具已运行 scripts/build_native.sh。
- native/windows-tools 已按 package-lock.json 安装本机可运行依赖。
- 完整套件包含 macOS 系统工具和 Codex App Server 权限检查，需要相应环境。权限检查使用合成目录和命令，不调用生成式模型。

```sh
npm ci --prefix native/windows-tools
bash scripts/build_native.sh
node --test test/*.test.mjs
```

Linux 中心的基础 HTTP、状态和讨论检查可选取相应文件运行。

```sh
node --test test/hub.test.mjs test/hub-server.test.mjs test/discussions.test.mjs test/settings.test.mjs
```

测试数量应以本次实际输出为准，历史结果见 VALIDATION.md。

## 真实模型验收

scripts/file-gate-smoke.mjs 使用独立中心、临时项目和两次真实 Codex 回合，可能消耗个人额度。

发送者把随机编号放进文档，聊天只回复已整理。随后发布同名新版本，让接收者明确引用旧版。核对回答中的旧编号、载入回执和本机文件副本。

```sh
node scripts/file-gate-smoke.mjs
```

运行前确认隔离端口空闲、当前 Codex 接口兼容、账号和权限可用。脚本只使用合成材料。

## 需要保护的行为

- 无 @ 普通消息不触发模型。
- 自动讨论只能由人工开始，取消和截止优先。
- 同批共享历史锚点，整批完成才推进。
- 文件发布、任务 complete、后续正文载入顺序不能颠倒。
- 消息引用不能伪造原文，文件引用不能改写旧版本。
- publicationId 标记操作重试，哈希标记内容。
- 成员撤销影响所有入口，旧会话不能恢复执行权。
- 发送期间新增草稿不被旧成功请求清空。
- 中心和本机状态、程序和运行数据始终分离。

## 提交与文档

新函数保持中文说明与边界校验，沿用 Node ESM 技术栈。修改 normal entry point，并检查恢复、重试、并发与已有数据。

任何提交前检查 git diff 和待提交文件。公司服务地址、真实邀请、账号、本机绝对路径和运行数据不得进入源码或文档。
