# 部署与运维

以下是**新环境**的可复用部署示例，使用 Bash、Azure CLI（含 `containerapp` 扩展）和 Python 3，从仓库根目录执行。所有资源名、CIDR、订阅及访问地址均由部署者选择；现有环境的具体标识只保存在 Multica 项目描述中，不复制到仓库。执行前确认配额、网络地址、费用、角色分配权限及飞书应用授权。已有资源请先查询并复用，**不要在现有应用上直接运行新建步骤**。

## 1. 选择订阅、创建网络和托管身份

填写下面变量（示例网段仅供说明，须与现有网络不重叠）。抓取 Prometheus 必须位于此 VNet 或有到该 VNet 的私网连通性；生产环境可复用已有 VNet，届时设置 `VNET_RG` 为它所属的资源组，跳过 `vnet create`。

```bash
export SUBSCRIPTION_ID="<订阅 ID>" REGION="southeastasia"
export RG="<应用资源组>" VNET="<VNet 名称>"
export VNET_RG="$RG"
export VNET_CIDR="10.42.0.0/16" ACA_SUBNET="aca-subnet" ACA_CIDR="10.42.1.0/27"
export ENV_NAME="<Container Apps 环境名>" APP_NAME="<Container App 名称>"
export IDENTITY_NAME="<用户分配托管身份名>" ACR="<全球唯一小写 ACR 名称>"
export IMAGE_TAG="<不可重复的镜像版本>" PROM_JOB="claude-code-support"
: "${SUBSCRIPTION_ID:?}" "${RG:?}" "${VNET:?}" "${ENV_NAME:?}" "${APP_NAME:?}" "${ACR:?}" "${IMAGE_TAG:?}"
az account set --subscription "$SUBSCRIPTION_ID"
az account show --query '{name:name,id:id}' -o json
az provider register -n Microsoft.App
az provider register -n Microsoft.ContainerRegistry
az provider register -n Microsoft.ManagedIdentity
az group create -n "$RG" -l "$REGION" -o none
az network vnet create -g "$VNET_RG" -n "$VNET" -l "$REGION" \
  --address-prefixes "$VNET_CIDR" -o none
az network vnet subnet create -g "$VNET_RG" --vnet-name "$VNET" \
  -n "$ACA_SUBNET" --address-prefixes "$ACA_CIDR" \
  --delegations Microsoft.App/environments -o none
export SUBNET_ID="$(az network vnet subnet show -g "$VNET_RG" \
  --vnet-name "$VNET" -n "$ACA_SUBNET" --query id -o tsv)"
export VNET_ID="$(az network vnet show -g "$VNET_RG" -n "$VNET" --query id -o tsv)"
az identity create -g "$RG" -n "$IDENTITY_NAME" -l "$REGION" -o none
export IDENTITY_ID="$(az identity show -g "$RG" -n "$IDENTITY_NAME" --query id -o tsv)"
export CLIENT_ID="$(az identity show -g "$RG" -n "$IDENTITY_NAME" --query clientId -o tsv)"
export PRINCIPAL_ID="$(az identity show -g "$RG" -n "$IDENTITY_NAME" --query principalId -o tsv)"
```

应用启动脚本会以 `AZURE_CLIENT_ID` 指定的身份运行 `az login --identity --allow-no-subscriptions`。若要让它查询资源或创建 Azure 支持工单，需要**由有授权权限的管理员**按最小权限授予 `Reader` 和 `Support Request Contributor`（按实际工作范围缩小 scope）；未获授权不要宣称工单功能可用：

```bash
export SUPPORT_SCOPE="/subscriptions/$SUBSCRIPTION_ID"
az role assignment create --assignee-object-id "$PRINCIPAL_ID" \
  --assignee-principal-type ServicePrincipal --role Reader --scope "$SUPPORT_SCOPE"
az role assignment create --assignee-object-id "$PRINCIPAL_ID" \
  --assignee-principal-type ServicePrincipal --role "Support Request Contributor" \
  --scope "$SUPPORT_SCOPE"
az role assignment list --assignee "$PRINCIPAL_ID" --scope "$SUPPORT_SCOPE" \
  --query '[].{role:roleDefinitionName,scope:scope}' -o table
```

## 2. 创建私有 Container Apps 环境与私有 DNS

使用 Consumption 环境、专用 `/27` 子网和内部负载均衡器。`external` 应用入口指的是**环境内可达**，在 `--internal-only true` 的环境中不暴露公网。此示例指定 `--logs-destination none`，不创建 Log Analytics 工作区，也不持久保存 Container Apps 的容器控制台及系统日志（仍可查看实时日志流）；Claude Code 指标由 Collector 导出给 Prometheus，不依赖该工作区。如需持久化日志，应按需求配置 Log Analytics 或 Azure Monitor 及诊断设置，而不是沿用此选项。此处的 `-o none` 仅关闭 Azure CLI 命令输出，与日志目的地无关。

```bash
az containerapp env create -g "$RG" -n "$ENV_NAME" -l "$REGION" \
  --infrastructure-subnet-resource-id "$SUBNET_ID" \
  --internal-only true --enable-workload-profiles false \
  --logs-destination none -o none
export ENV_ID="$(az containerapp env show -g "$RG" -n "$ENV_NAME" --query id -o tsv)"
export ENV_DOMAIN="$(az containerapp env show -g "$RG" -n "$ENV_NAME" \
  --query properties.defaultDomain -o tsv)"
export ENV_IP="$(az containerapp env show -g "$RG" -n "$ENV_NAME" \
  --query properties.staticIp -o tsv)"
test -n "$ENV_DOMAIN" && test -n "$ENV_IP"
az network private-dns zone create -g "$RG" -n "$ENV_DOMAIN" -o none
az network private-dns record-set a create -g "$RG" -z "$ENV_DOMAIN" -n '*' -o none
az network private-dns record-set a add-record -g "$RG" -z "$ENV_DOMAIN" \
  -n '*' -a "$ENV_IP" -o none
az network private-dns link vnet create -g "$RG" -z "$ENV_DOMAIN" \
  -n "${ENV_NAME}-vnet" -v "$VNET_ID" -e false -o none
```

若抓取器在另一个 VNet，需为该 VNet 建立可路由的私网连接及 DNS 区域链接；不要将 Collector 的 `9464` 端口映射到公网。检查 VNet 网络策略及抓取主机的 DNS、出站 HTTPS 连通性。

## 3. 构建镜像并授权拉取

使用专用 ACR 和用户身份的 `AcrPull`；不启用 ACR 管理员账户。执行者须具备 ACR 构建/推送权限与角色分配权限。若当前调用者无法授权 `AcrPull`，请管理员完成角色分配，**不要把管理员密码复制到配置或仓库中**。

```bash
az acr create -g "$RG" -n "$ACR" -l "$REGION" --sku Basic \
  --admin-enabled false -o none
export ACR_ID="$(az acr show -g "$RG" -n "$ACR" --query id -o tsv)"
export ACR_SERVER="$(az acr show -g "$RG" -n "$ACR" --query loginServer -o tsv)"
az role assignment create --assignee-object-id "$PRINCIPAL_ID" \
  --assignee-principal-type ServicePrincipal --role AcrPull --scope "$ACR_ID"
az acr build -r "$ACR" -t "claude-connect:$IMAGE_TAG" .
az acr repository show-tags -n "$ACR" --repository claude-connect -o table
```

`Dockerfile` 固定 Claude Code 2.1.326、cc-connect 1.5.2，安装 Azure CLI support 扩展，并将中文 `claude-policy.md` 放到 `/etc/claude-code/CLAUDE.md`，把工单技能装到 `/home/node/.claude/skills/azure-support-ticket/`。构建/部署新镜像后才会生效；工作目录为 `/workspace`。

## 4. 安全准备应用配置及凭据

先确认飞书应用已发布，具备群内 @机器人的消息权限，且群成员范围、托管身份权限和模型调用费用的风险已获授权。`config/cc-connect.example.toml` 默认 `allow_from = "*"`、`allow_chat = "*"`，仅在群内明确 @ 时响应，私聊关闭，Claude 以 `bypassPermissions` **无审批**运行工具；部署前可将 `allow_chat`/`allow_from` 收紧为指定 ID，并把 `mode` 改回 `default`。`reply_footer = false` 隐藏模型/Token/上下文与工作目录的回复尾注；`tool_messages = false` 和 `thinking_messages = false` 隐藏中间消息，但不会删除日志、阻止工具调用或停用指标。cc-connect 1.5.2 的 `/new` 保留，其余内置指令按 `disabled_commands` 禁用；升级后必须重审列表。Claude 的 `--disable-slash-commands` 同时禁用其指令和技能调用，技能文件仅作按路径读取的参考资料。

在私有目录准备配置，保留文件中的 `${FEISHU_APP_ID}`、`${FEISHU_APP_SECRET}` 占位符供 cc-connect 在运行时解析。以下交互输入不进入 shell 历史；真实值仍会短暂存放于当前进程环境和权限为 600 的临时应用定义文件中。不要开启 shell 跟踪（`set -x`），不要打印 JSON、提交临时文件或在共享终端操作。完成后移除文件并清除环境变量。

```bash
umask 077
export PRIVATE_DIR="$(mktemp -d)"
cp config/cc-connect.example.toml "$PRIVATE_DIR/cc-connect.toml"
# 在仓库外审阅/修改 "$PRIVATE_DIR/cc-connect.toml"，然后用提示输入真实值
read -rs -p '飞书 App ID: ' FEISHU_APP_ID; echo
read -rs -p '飞书 App Secret: ' FEISHU_APP_SECRET; echo
read -rs -p '模型服务 URL: ' ANTHROPIC_BASE_URL; echo
read -rs -p '模型认证令牌: ' ANTHROPIC_AUTH_TOKEN; echo
read -rs -p '支持工单联系人邮箱: ' AZURE_SUPPORT_CONTACT_EMAIL; echo
read -rs -p '联系人名: ' AZURE_SUPPORT_CONTACT_FIRST_NAME; echo
read -rs -p '联系人姓: ' AZURE_SUPPORT_CONTACT_LAST_NAME; echo
export FEISHU_APP_ID FEISHU_APP_SECRET ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN
export AZURE_SUPPORT_CONTACT_EMAIL AZURE_SUPPORT_CONTACT_FIRST_NAME AZURE_SUPPORT_CONTACT_LAST_NAME
export ANTHROPIC_MODEL="<经验证可调用的模型名>"
: "${FEISHU_APP_ID:?}" "${FEISHU_APP_SECRET:?}" "${ANTHROPIC_AUTH_TOKEN:?}"
: "${ANTHROPIC_BASE_URL:?}" "${ANTHROPIC_MODEL:?}"
: "${AZURE_SUPPORT_CONTACT_EMAIL:?}" "${AZURE_SUPPORT_CONTACT_FIRST_NAME:?}"
: "${AZURE_SUPPORT_CONTACT_LAST_NAME:?}"
```

以下命令使用 Python 标准库生成 **JSON（也是有效 YAML）** 作为 `az containerapp create --yaml` 输入；避免将 Secrets 放进 shell 命令参数、输出或 Git。模型别名须按实际服务提供商设置（不匹配时会话可能失败）；三项联系人变量不可以是占位值。暂以 `CC_CONNECT_ENABLED=0` 创建应用，验证私网/配置后再启用。

```bash
python3 - <<'PY'
import json
import os
from pathlib import Path

def env(name):
    value = os.environ.get(name)
    if not value or value.startswith("<"):
        raise ValueError(f"{name} must be configured")
    return value

secret_names = {
    "FEISHU_APP_ID": "feishu-app-id",
    "FEISHU_APP_SECRET": "feishu-app-secret",
    "ANTHROPIC_AUTH_TOKEN": "anthropic-auth-token",
    "ANTHROPIC_BASE_URL": "anthropic-base-url",
    "AZURE_SUPPORT_CONTACT_EMAIL": "ticket-email",
    "AZURE_SUPPORT_CONTACT_FIRST_NAME": "ticket-first-name",
    "AZURE_SUPPORT_CONTACT_LAST_NAME": "ticket-last-name",
}
secrets = [{"name": value, "value": env(key)} for key, value in secret_names.items()]
secrets.append({
    "name": "cc-connect-config",
    "value": (Path(env("PRIVATE_DIR")) / "cc-connect.toml").read_text(),
})
app_env = [{"name": key, "secretRef": value} for key, value in secret_names.items()]
app_env += [
    {"name": "AZURE_CLIENT_ID", "value": env("CLIENT_ID")},
    {"name": "CC_CONNECT_ENABLED", "value": "0"},
    {"name": "ANTHROPIC_MODEL", "value": env("ANTHROPIC_MODEL")},
]
app = {
    "location": env("REGION"),
    "identity": {
        "type": "UserAssigned",
        "userAssignedIdentities": {env("IDENTITY_ID"): {}},
    },
    "properties": {
        "environmentId": env("ENV_ID"),
        "configuration": {
            "activeRevisionsMode": "Single",
            "secrets": secrets,
            "registries": [{"server": env("ACR_SERVER"), "identity": env("IDENTITY_ID")}],
            "ingress": {"external": True, "targetPort": 9464, "allowInsecure": False},
        },
        "template": {
            "scale": {"minReplicas": 1, "maxReplicas": 1},
            "volumes": [{"name": "cc-config", "storageType": "Secret",
                         "secrets": [{"secretRef": "cc-connect-config", "path": "config.toml"}]}],
            "containers": [
                {
                    "name": env("APP_NAME"),
                    "image": f"{env('ACR_SERVER')}/claude-connect:{env('IMAGE_TAG')}",
                    "resources": {"cpu": 0.5, "memory": "1Gi"},
                    "volumeMounts": [{"volumeName": "cc-config", "mountPath": "/etc/cc-connect"}],
                    "env": app_env,
                },
                {
                    "name": "metrics-collector",
                    "image": "otel/opentelemetry-collector-contrib:0.137.0",
                    "command": ["/otelcol-contrib"],
                    "args": ["--config=env:OTEL_CONFIG"],
                    "resources": {"cpu": 0.25, "memory": "0.5Gi"},
                    "env": [{"name": "OTEL_CONFIG",
                             "value": Path("config/otel-collector.yaml").read_text()}],
                },
            ],
        },
    },
}
path = Path(env("PRIVATE_DIR")) / "app.json"
path.write_text(json.dumps(app))
path.chmod(0o600)
PY
az containerapp create -n "$APP_NAME" -g "$RG" --environment "$ENV_ID" \
  --yaml "$PRIVATE_DIR/app.json" --output none
```

运行 `az containerapp create --yaml` 前请复查私有 JSON 中**仅**填写了目标应用、私有环境、预期 Secrets 与镜像（不要把文件内容显示在共享终端）。在 `CC_CONNECT_ENABLED=0` 时启动脚本仍会先使用身份登录 Azure，然后保持等待，不接收飞书消息。只有完成网络与凭据检查、明确授权群范围和无审批执行后才启用：

```bash
az containerapp show -g "$RG" -n "$APP_NAME" \
  --query '{image:properties.template.containers[0].image,env:properties.environmentId,ingress:properties.configuration.ingress.external,port:properties.configuration.ingress.targetPort,secretNames:properties.configuration.secrets[].name}' -o json
az containerapp update -g "$RG" -n "$APP_NAME" --container-name "$APP_NAME" \
  --set-env-vars CC_CONNECT_ENABLED=1 --output none
az containerapp show -g "$RG" -n "$APP_NAME" \
  --query '{latest:properties.latestRevisionName,ready:properties.latestReadyRevisionName}' -o json
rm -f "$PRIVATE_DIR/app.json" "$PRIVATE_DIR/cc-connect.toml"
rmdir "$PRIVATE_DIR"
unset FEISHU_APP_ID FEISHU_APP_SECRET ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN
unset AZURE_SUPPORT_CONTACT_EMAIL AZURE_SUPPORT_CONTACT_FIRST_NAME AZURE_SUPPORT_CONTACT_LAST_NAME PRIVATE_DIR
```

若创建或更新失败，先查原因，再删除私有文件；不要把含凭据的文件上传到工单或仓库。支持工单功能每次提交前仍须展示完整草稿并获得用户明确批准；这些环境变量仅是联系人信息，不构成创建工单的授权。

## 5. Prometheus 与 Grafana

应用入口是同 VNet 内部环境的 HTTPS FQDN，路由到 Collector `9464`；主容器向侧车 `localhost:4318` 发送 OTLP。将下面 job 加入现有 Prometheus 的 `scrape_configs`（不要覆盖现有 jobs）；在**私网抓取主机**上替换变量并检查解析、证书与连通性：

```yaml
- job_name: claude-code-support
  scrape_interval: 15s
  metrics_path: /metrics
  scheme: https
  static_configs:
    - targets: ["<APP_FQDN>"]
```

```bash
export APP_FQDN="$(az containerapp show -g "$RG" -n "$APP_NAME" \
  --query properties.configuration.ingress.fqdn -o tsv)"
# 以下两条命令须在有私网连通性的抓取主机运行；先将 APP_FQDN 传给该主机。
getent hosts "$APP_FQDN"
curl --fail --show-error "https://$APP_FQDN/metrics"
```

修改 Prometheus 配置前备份原件，先运行 `promtool check config <prometheus.yml>`，再按现有的 systemd / Docker Compose 部署方式**仅重载或重启 Prometheus**。在 Prometheus 查询 `up{job="claude-code-support"}` 应为 `1`。授权真实会话后再检查 `claude_code_session_count_total` 和 `claude_code_token_usage_tokens_total`，无真实会话时没有业务序列不代表抓取失败；不要伪造指标。

在仓库根目录运行以下命令部署 Grafana **仪表盘**（不是新建 Grafana 服务或 Prometheus 数据源）。先确认已有 Grafana 实例、私网 Prometheus 数据源及目标仪表盘 UID；命令使用当前 Azure CLI 登录身份，不需要导出 API Key。价格单位均为 **USD / 百万 tokens**，必须在运行时通过环境变量提供，不写入镜像。以下价格仅是 [Claude Opus 5.5 官方标准价格](https://platform.claude.com/docs/en/models/opus-5-5/overview) 的示例：input $4、output $20、cache read $0.20、**5 分钟** cache write $5；若启用了 1 小时缓存写入，须将其价格设为 $8，但遥测的 `cacheCreation` 类型无法区分两种缓存期限，因此混用时该面板只是估算。第三方服务、其他模型、折扣及非 Token 费用也须另行核对。

```bash
export GRAFANA_RESOURCE_GROUP="<Grafana 资源组>" GRAFANA_NAME="<Grafana 实例名>"
export GRAFANA_DASHBOARD_UID="<目标仪表盘 UID>"
export PROMETHEUS_JOB="claude-code-support" PROMETHEUS_DATASOURCE_UID="<私网 Prometheus 数据源 UID>"
export TOKEN_PRICE_INPUT_USD_PER_MTOK=4 TOKEN_PRICE_OUTPUT_USD_PER_MTOK=20
export TOKEN_PRICE_CACHE_READ_USD_PER_MTOK=0.20 TOKEN_PRICE_CACHE_CREATION_USD_PER_MTOK=5
az grafana data-source show -g "$GRAFANA_RESOURCE_GROUP" -n "$GRAFANA_NAME" \
  --data-source "$PROMETHEUS_DATASOURCE_UID" --query '{uid:uid,type:type}' -o json
```

**已有仪表盘：**先回读确认 UID，再执行更新脚本。脚本只替换 ID 2–6 的面板，保留抓取状态及仪表盘其他属性；已存在的仪表盘不要用 `dashboard import --overwrite true` 覆盖。

```bash
az grafana dashboard show -g "$GRAFANA_RESOURCE_GROUP" -n "$GRAFANA_NAME" \
  --dashboard "$GRAFANA_DASHBOARD_UID" --query '{uid:dashboard.uid,version:dashboard.version,title:dashboard.title}' -o json
python3 grafana/deploy_dashboard.py
az grafana dashboard show -g "$GRAFANA_RESOURCE_GROUP" -n "$GRAFANA_NAME" \
  --dashboard "$GRAFANA_DASHBOARD_UID" \
  --query '{version:dashboard.version,panels:dashboard.panels[].{id:id,title:title,maxDataPoints:maxDataPoints}}' -o json
```

**首次创建仪表盘：**确认指定 UID 尚不存在后，渲染模板的 job、数据源和单价占位符，再导入；`--overwrite false` 防止覆盖已有仪表盘。此步骤不调用仅能更新已有仪表盘的 `deploy_dashboard.py`。

```bash
(
DASHBOARD_FILE="$(mktemp --suffix=.json)"
trap 'rm -f "$DASHBOARD_FILE"' EXIT
python3 - "$DASHBOARD_FILE" <<'PY'
import json
import sys
from pathlib import Path
from grafana.deploy_dashboard import PRICES, parse_price, render, required

prices = {
    placeholder: parse_price(required(variable), variable)
    for placeholder, variable in PRICES.items()
}
template = json.loads(Path("grafana/dashboard.template.json").read_text())
definition = render(
    template, required("PROMETHEUS_JOB"),
    required("PROMETHEUS_DATASOURCE_UID"), prices,
)
definition["dashboard"]["uid"] = required("GRAFANA_DASHBOARD_UID")
Path(sys.argv[1]).write_text(json.dumps(definition))
PY
test -s "$DASHBOARD_FILE" &&
  az grafana dashboard import -g "$GRAFANA_RESOURCE_GROUP" -n "$GRAFANA_NAME" \
    --definition "@$DASHBOARD_FILE" --overwrite false \
    --query '{uid:uid,version:version,status:status}' -o json &&
  az grafana dashboard show -g "$GRAFANA_RESOURCE_GROUP" -n "$GRAFANA_NAME" \
    --dashboard "$GRAFANA_DASHBOARD_UID" \
    --query '{uid:dashboard.uid,version:dashboard.version,panels:dashboard.panels[].{id:id,title:title}}' -o json &&
  rm "$DASHBOARD_FILE"
)
```

Token 与成本趋势均用 Grafana 的 `$__rate_interval` 随选择的时间范围、图表宽度及抓取间隔自动调整查询窗口；两个固定分钟/小时的图已合并为一个自适应 Token 图。该窗口为了避免漏掉抓取点可能略大于图表步长，邻近柱可能重叠统计，不能把各柱相加当作整个时段的精确总量。累计计数器可能在 exporter 重启时归零；成本为按所填单价估算的 USD，不是供应商账单。模板中的价格占位符必须通过上述脚本替换后才能部署。

三个趋势面板依次独占整行：自适应窗口内新增会话数、Token 用量、Token 费用。Claude Code 的会话计数器按 session ID 分组，新的会话序列首个样本就可能为 `1`，直接计算 `increase` 会把这次启动漏掉而显示 `0`。会话图改为统计当前 `$__rate_interval` 窗口内出现、上一相邻窗口内不存在的不同 `session_id`，即新观测到的会话数；需要指标带有 `session_id` 标签，且依赖 Prometheus 保留前一个窗口的样本。**这不是当前活跃会话数**；中断后重现的系列可能误计为新会话，相邻窗口可能重叠，不能简单加总各点作为全时段会话数；已有会话继续产生 Token 不会再次增加会话计数。

顶部两张卡片使用 `timeFrom: now/M` 将各自的时间范围覆盖为**本日历月月初至现在**，以 `increase(counter[$__range])` 计算月内 Token 用量与四类 Token 的预估费用；不是累计计数器当前值，也不受仪表盘默认最近 24 小时范围影响。Grafana 的面板相对时间覆盖在用户选择**绝对时间范围**时会失效，此时卡片按该绝对范围统计；月初以当前 Grafana 时区界定。月初刚开始时若 Prometheus 尚不足两个样本，统计可能显示「No data」，不应解读为零费用。Prometheus `increase` 会按可见样本外推，抓取缺失或指标短暂断流可能使结果与实际账单有出入。

月度 Token 卡片用 `locale` 显示完整 Token 数（而不是易与价格中的 M 混淆的「Mil」缩写），费用卡片用不自动缩写的美元格式。费用 PromQL 中的 `>= bool 0` 将存在数据的判断转为 1；不能使用不带 `bool` 的比较，否则 Prometheus 会保留 Token 数值，再与费用相乘，造成百万倍左右的虚高。

## 6. 运行检查与更新

```bash
export REVISION="$(az containerapp show -g "$RG" -n "$APP_NAME" \
  --query properties.latestReadyRevisionName -o tsv)"
az containerapp revision show -g "$RG" -n "$APP_NAME" --revision "$REVISION" \
  --query '{state:properties.runningState,health:properties.healthState,replicas:properties.replicas}' -o json
az containerapp replica list -g "$RG" -n "$APP_NAME" --revision "$REVISION" \
  --query '[].{name:name,containers:properties.containers[].{name:name,ready:ready,restartCount:restartCount}}' -o json
az containerapp logs show -g "$RG" -n "$APP_NAME" --revision "$REVISION" \
  --container "$APP_NAME" --tail 30 --follow false
```

检查飞书连接启动、私网 `/metrics`、Prometheus target 与 Grafana 数据源；日志也可能包含敏感信息，仅在受控终端查看，不要贴到公共工单。分别用真实 Azure 咨询、排障、支持工单**草稿**和无关请求验证中文回复及范围限制（会调用模型，须先获费用授权）；不要为验收真的创建工单。`CLAUDE.md` 只是模型指引而非强制访问控制，不能保证恶意输入一定被拒绝；如需强制拒绝，应在消息进入模型前独立分类和拦截。Collector 的资源标签可能包含用户、会话或模型服务信息，只允许可信抓取器/Grafana 访问。

更新镜像时以**新标签**重新执行 `az acr build`，用 `az containerapp update -g "$RG" -n "$APP_NAME" --container-name "$APP_NAME" --image "$ACR_SERVER/claude-connect:$IMAGE_TAG"` 部署，检查新修订健康后才清理旧镜像。变更 `cc-connect-config` Secret 后需重启活动修订（`az containerapp revision restart -g "$RG" -n "$APP_NAME" --revision "$REVISION"`），并重新核对挂载内容与飞书连接。不要将运行中的真实配置或模型令牌写入镜像/Git。
