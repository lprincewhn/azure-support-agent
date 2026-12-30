# Azure Support Agent

基于 Azure Container Apps 运行 Claude Code、cc-connect（飞书）和 Azure CLI，并由同副本的 OpenTelemetry Collector 将 Claude Code 指标导出为 Prometheus 格式。Azure CLI 在启动时使用 Container App 的用户分配托管身份登录。仓库只包含可复用的镜像构建与**示例**配置；实际部署环境、资源标识和访问地址仅记录在 Multica 项目描述中。

## 目录

- `Dockerfile`、`start-cc-connect`：已部署镜像的构建材料和启动逻辑。镜像固定 Claude Code 2.1.326 与 cc-connect 1.5.2；首次创建或更新镜像需要重新构建、验证后推送。
- `claude-policy.md`：镜像内的 Claude Code 受管指令，限定 Azure 咨询、排障与支持工单跟进；这是模型行为指引，不是无法绕过的请求过滤器，更新后需要重新构建并部署镜像。
- `skills/azure-support-ticket/`：从 `lprincewhn/agent-skills` 的 `master` 提交 `5835ed2eee469e34c5ec5ca24b6a52c83ee66f23` 拷贝的 Azure 支持工单技能与分类目录；镜像预装到 Claude 用户级技能路径 `/home/node/.claude/skills/azure-support-ticket/`。当前 `--disable-slash-commands` 仍禁用 Claude 对技能及指令的调用；技能只能按受管指令作为文件读取。
- `config/cc-connect.example.toml`：当前线上策略的脱敏示例：所有群、所有发送者均可在明确 @机器人后触发；私聊关闭，Claude Code 使用无审批的 `bypassPermissions` 模式并以 `--disable-slash-commands` 禁用其技能和指令；飞书不展示工具执行进度、思考消息、回复底部的模型/Token/上下文状态与工作目录；除 `/new` 外禁用 cc-connect 1.5.2 的内置斜杠指令。此策略会开放容器内命令执行能力，部署前须评估群成员范围、托管身份权限与模型费用；需要收紧时设置具体的 `allow_chat` 和 `allow_from`，并改回 `mode = "default"`。
- `config/otel-collector.yaml`：同一 Container App 的 `otel/opentelemetry-collector-contrib:0.137.0` 侧车配置，在本机 `4318` 接收 OTLP，通过 `9464` 提供 Prometheus 指标。入口应仅在私有网络开放。
- `docs/operations.md`：安全配置、接线、指标及验证步骤。
- `grafana/dashboard.template.json`：六个面板的通用 Grafana 仪表盘模板。
- `desktop-app/`：规划中的本地 Electron 桌面 Support Agent；包含功能需求与技术架构，尚无可运行的应用。与当前 Container Apps / 飞书部署相互独立。

## 本地构建

```bash
docker build -t azure-support-agent:local .
```

不要把飞书凭据、Claude 模型服务令牌、本机 `settings.json` 或真实 cc-connect 配置写入镜像或 Git。`Dockerfile` 提供的遥测默认值可由 Container App 环境变量覆盖。将 `CC_CONNECT_ENABLED=1` 之前，先确认群聊范围与无审批执行风险已获授权，再通过应用 Secret 挂载配置到 `/etc/cc-connect/config.toml`；应用凭据和模型令牌均应从 Container Apps Secrets 引用，不要把示例文件直接作为生产配置使用。

部署包含工单技能的新镜像时，由部署者通过 Container App 环境变量设置 `AZURE_SUPPORT_CONTACT_EMAIL`、`AZURE_SUPPORT_CONTACT_FIRST_NAME` 和 `AZURE_SUPPORT_CONTACT_LAST_NAME` 为真实联系人信息；任一项未设置、为空或为占位值时，技能不得提交工单。联系人信息不写入镜像或 Git。工单创建前仍须向用户展示完整草稿并取得明确确认。

完整部署流程、指标验证与局限见 [运维说明](docs/operations.md)。
