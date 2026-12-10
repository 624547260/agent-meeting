# 统一会议中心实施计划

**Goal:** 将统一会议中心部署meeting.example.invalid并交付可连接中心的Mac客户端。
**Tech Stack:** 原生Node22/HTML/JS、systemd用户服务，协议3不变。
**Spec:** ../specs/2026-11-02-central-hub-design.md

- [x] 1. 编写隔离hub模式失败检查：无需Codex、拒绝本机API、跨站/错误请求拒绝建房、邀请密钥不泄露、文件和任务持久化。
- [x] 2. 实现hub运行模式/首页；Mac配置中心、中心建房转发、保留原会议。
- [x] 3. 本地集成及独立审查，生成Linux发布包与Mac0.4包。
- [x] 4. 服务器用户目录安装Node22，持久数据目录与systemd自动启动、重启策略；验证实际远端与Mac真实连接。
- [x] 5. 本机客户端空闲后更新，保留旧会；交付入口、安装包与验证限制。
