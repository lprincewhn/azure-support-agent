# Azure Support Agent

基于 Azure Container Apps 运行 Claude Code、cc-connect（飞书）和 Azure CLI，并由同副本的 OpenTelemetry Collector 将 Claude Code 指标导出为 Prometheus 格式。Azure CLI 在启动时使用 Container App 的用户分配托管身份登录。仓库只包含可复用的镜像构建与**示例**配置；实际部署环境、资源标识和访问地址仅记录在 Multica 项目描述中。

## 目录

- `Dockerfile`、`start-cc-connect`：已部署镜像的构建材料和启动逻辑。镜像固定 Claude Code 2.1.326 与 cc-connect 1.5.2；首次创建或更新镜像需要重新构建、验证后推送。
- `claude-policy.md`：镜像内的 Claude Code 受管指令，限定 Azure 咨询、排障与支持工单跟进；这是模型行为指引，不是无法绕过的请求过滤器，更新后需要重新构建并部署镜像。
- `config/cc-connect.example.toml`：飞书配置模板；`allow_from` 是**拒绝所有人的占位值**，部署前必须替换为经确认的具体飞书 `open_id`。空值或 `*` 会放开所有发送者。
- `config/otel-collector.yaml`：同一 Container App 的 `otel/opentelemetry-collector-contrib:0.137.0` 侧车配置，在本机 `4318` 接收 OTLP，通过 `9464` 提供 Prometheus 指标。入口应仅在私有网络开放。
- `docs/operations.md`：安全配置、接线、指标及验证步骤。
- `grafana/dashboard.template.json`：六个面板的通用 Grafana 仪表盘模板。

## 本地构建

```bash
docker build -t azure-support-agent:local .
```

不要把飞书凭据、Claude 模型服务令牌、本机 `settings.json` 或真实 cc-connect 配置写入镜像或 Git。`Dockerfile` 提供的遥测默认值可由 Container App 环境变量覆盖。将 `CC_CONNECT_ENABLED=1` 之前，先通过应用 Secret 挂载填写过白名单的 TOML 到 `/etc/cc-connect/config.toml`；应用凭据和模型令牌均应从 Container Apps Secrets 引用，不能将示例文件当作生产配置使用。

完整部署流程、指标验证与局限见 [运维说明](docs/operations.md)。
