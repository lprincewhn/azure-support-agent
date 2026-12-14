# 运行与指标

此文档只描述可复用的配置和操作方式；**具体订阅、资源组、VNet、应用、监控实例与部署 URL 只保存在 Multica 项目描述**，不在仓库中复制。

1. 在订阅中创建内部 Container Apps 环境、应用、私有 DNS 与同 VNet 的指标抓取通道；分配用户托管身份，把该身份的 client ID 设置为 `AZURE_CLIENT_ID`。主容器的启动脚本会执行 `az login --identity --client-id ... --allow-no-subscriptions`，失败则退出；支持工单等 Azure 资源操作仍需要对该身份授予相应 RBAC 角色。
2. 使用 `Dockerfile` 构建并部署主容器；把 `config/otel-collector.yaml` 作为侧车的 Collector 配置，使用 `--config=env:OTEL_CONFIG`（或等价的只读挂载）。共享容器组的 `localhost:4318` 供 Claude Code 发送 OTLP。将私有 HTTPS 入口路由到侧车的 Prometheus `9464` 端口，而不是将端口公开到互联网。
3. 把 `config/cc-connect.example.toml` 复制为**仓库外**的私有配置。示例对应当前线上策略：`allow_from = "*"`、`allow_chat = "*"` 允许所有群内发送者，`group_only = true` 禁用私聊，`group_reply_all = false` 要求明确 @机器人，`mode = "bypassPermissions"` 允许 Claude Code 无审批执行工具和命令。部署前确认群成员、容器可读凭据、托管身份权限和模型调用费用的风险均已获授权；如需限制群或用户，填写具体的群 `chat_id` 和用户 `open_id`，并可将模式改回 `default`。仅把配置作为 Container App Secret 文件卷挂载到 `/etc/cc-connect/config.toml`；启动脚本会复制到 `$HOME/.cc-connect/config.toml` 的可写目录，以免 cc-connect 在只读 Secret 卷旁创建锁文件失败。飞书 App ID / Secret 分别存放在应用 Secrets，映射到 `FEISHU_APP_ID` 和 `FEISHU_APP_SECRET`。确认飞书应用发布及访问范围后才设置 `CC_CONNECT_ENABLED=1`。
   项目级 `reply_footer = false` 隐藏回复底部的模型/Token/上下文状态与当前工作目录，不影响实际会话和指标采集。`[projects.display]` 的 `tool_messages = false` 和 `thinking_messages = false` 仅隐藏聊天中展示的执行进度与思考消息，不限制命令执行，也不会删除日志或阻止最终回复提及命令输出。
   项目级 `disabled_commands` 列出 cc-connect 1.5.2 除 `/new` 外的内置指令及其别名（通过规范指令名匹配）；版本升级后需复核新增指令。它不禁止普通聊天触发 Claude Code 工具调用，也不自动覆盖另行注册的自定义或技能斜杠指令。
   `[projects.agent.options]` 的 `cmd = ["claude", "--disable-slash-commands"]` 为 Claude Code 启动附加参数，禁用 Claude 自身的技能和指令，不影响 cc-connect 的 `/new`；仍不限制普通消息触发工具调用。
   镜像中的工单技能安装在 Claude 用户级技能路径 `/home/node/.claude/skills/azure-support-ticket/`，但当前启动参数禁用所有 Claude 技能与指令，因此不会自动调用；受管指令仍可要求 Claude 按路径读取文件。部署者须在容器环境中设置 `AZURE_SUPPORT_CONTACT_EMAIL`、`AZURE_SUPPORT_CONTACT_FIRST_NAME` 和 `AZURE_SUPPORT_CONTACT_LAST_NAME` 为真实联系人信息；未配置时不得提交工单。
4. 第三方模型的 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN` 用应用 Secrets 引用，不写入镜像、代码或日志。配置 `ANTHROPIC_MODEL` 与所需的 `ANTHROPIC_DEFAULT_OPUS_MODEL` / `ANTHROPIC_DEFAULT_SONNET_MODEL` / `ANTHROPIC_DEFAULT_HAIKU_MODEL`；可结合自身模型服务的具体配置覆盖镜像中的遥测环境变量。避免未经授权的付费模型调用。
5. 让同私有网络内的 Prometheus 抓取应用的 `/metrics`，使用独立 job 区分来源；在 Grafana 导入模板前替换 `__PROMETHEUS_JOB__` 和 `__PROMETHEUS_DATASOURCE_UID__`。原有 Grafana 仪表盘和数据源无需更改。

镜像将 `claude-policy.md` 安装为 `/etc/claude-code/CLAUDE.md`，使 cc-connect 启动的 Claude Code 会话读取 Azure 专项指令。部署新镜像后，分别用 Azure 咨询、Azure 排障、Azure 支持工单跟进以及无关请求验证行为；这需要实际模型调用。`CLAUDE.md` 是提示词指引而非强制访问控制，不能保证恶意输入一定被拒绝；如需强制拒绝，须在消息进入模型前增加独立的请求分类与拦截。

## 验证

确认应用和 Collector 容器就绪、飞书连接启动，并从 Prometheus 主机访问私网 `/metrics`。Prometheus 中先检查 `up{job="<job>"}` 是否为 `1`；有实际 Claude Code 会话后，再查询 `claude_code_session_count_total{job="<job>"}` 和 `claude_code_token_usage_tokens_total{job="<job>"}`。无会话时没有业务序列不代表抓取失败；不要用模拟指标冒充真实用量。确认 Grafana 从同一 job 获得非空序列并显示按 `type` 聚合的 Token 趋势。累积计数器可能在 exporter 重启时归零，用 `increase(...[1h])` 分析重启后的每小时用量。

Collector 启用了资源标签转换，因此原始指标可能带有用户标识、会话标识或模型服务信息：只允许受信任的 Prometheus/Grafana 访问指标，并在向更广泛读者开放仪表盘前核对标签与权限。Grafana 模板只显示汇总，不列出这些标识。将 ACR 管理员凭据改为专用 `AcrPull` 托管身份后，应先确认新身份可拉取镜像，再停用旧凭据。
