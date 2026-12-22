# 本地桌面 Support Agent（设计稿）

本目录用于开发运行在用户本机的 Electron 应用，帮助用户查询 Azure 资源、诊断问题并准备支持工单。目前仅定义需求和架构，**没有实现、安装包或可运行的桌面端**。

- [功能需求](requirements.md)：使用场景、MVP 范围、验收标准和后续需求。
- [技术架构](architecture.md)：进程边界、Azure 与模型接入、数据安全和开发顺序。

桌面端复用仓库中 `skills/azure-support-ticket/` 的工单分类与草稿规则作为参考，但不能直接复制容器的托管身份登录、cc-connect 飞书配置或 `bypassPermissions` 策略。本地 Azure 身份由当前用户登录提供，模型服务需由用户自行配置并授权调用；任何实际支持工单提交必须另经用户确认。
