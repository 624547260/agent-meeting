# 同桌会议消息与文件 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 单输入框 @ 点名、跨 Mac 会议文件同步、可下载文档与图片及持久化 Codex 分支。

**Architecture:** 保留本地 Node HTTP/stdio 结构。新增文件存储、文档转换和权限模块，服务端负责按成员派发任务和分发附件，连接器同步并向模型提供本机副本。

**Tech Stack:** Node >=22、原生 HTML/CSS/JS、Codex app-server、macOS 文档工具；仅在实际必需时加入文档/图片编码库。

**Spec:** ../specs/2026-11-02-meeting-files-design.md

## Global Constraints

中文交互及方法注释。方法不超过50行。继承现有风格，不公开源码或原对话。原项目可读写，文件同步仅限会议文件；不得停止活跃会议。

## Review Focus

@同名/前缀/邮箱与未知成员；多成员忙碌导致部分派发；文件名穿越/符号链接/超限；断线及重试幂等；源项目权限与其他目录隔离。

### Task 1 消息路由

- [ ] 为无@不调用、多人@、邮箱不触发、成员忙/离线整体拒绝写失败测试。
- [ ] 实现 lib/mentions.mjs 与 MeetingHub.chat，保持旧 speak/ask 接口兼容。
- [ ] 运行完整 Node 测试集。

### Task 2 文件与转换

- [ ] 为有效文件往返、错误哈希、穿越、符号链接和体积上限写失败测试。
- [ ] 实现 lib/files.mjs、文件 HTTP 路由、本机上传/下载及同步。
- [ ] 实现 lib/artifacts.mjs 与必要 macOS 辅助工具，真实验证中文 docx/pdf/md/png。

### Task 3 Codex 连接和权限

- [ ] 为身份区分、结构化文件结果、仅当前会议文件同步写失败测试。
- [ ] 实现权限命名 profile，实测项目/会议可写、邻接目录不可读写；持久化本机参会关联。
- [ ] 实现会议分支持久化、恢复、文件输入与产物发布。

### Task 4 页面与交付

- [ ] 单输入框、@候选、附件上传、进度、预览下载、打开共享目录、显示分支信息。
- [ ] 真实双连接器端到端测试及浏览器操作验证。
- [ ] 打包独立新版 Mac 应用并检查不含用户数据，保留旧程序运行。

## 执行记录

实现选择由本会话内完成。用户对原项目权限的最新授权覆盖旧只读设计。图片基础输出为示意图/原图附件，未接入额外付费生图服务。

- Task 1 complete：@消息路由及多人失败原子性通过。
- Task 2 complete：上传、同步、Word/PDF/MD/PNG输出及原生中文预览完成。
- Task 3 complete：实际目录权限、持久化分叉和重启同一分支续接通过。
- Task 4 complete：页面操作及包内程序启动、附件读取、签名和无用户数据检查通过。
- 独立审查问题已用断线补传、坏文档旁路、串行持久化/容量登记和产物去重修复，28/28检查通过。
- 验证限制：LibreOffice中文缺字，使用macOS原生DOCX导入及渲染确认；第二台实体Mac和Intel实际运行未验证。
