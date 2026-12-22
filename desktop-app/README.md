# 本地桌面 Support Agent（Electron MVP）

本目录是运行在用户本机的 Electron 应用，帮助用户查询 Azure 资源、诊断问题并准备、提交支持工单。

- [功能需求](requirements.md)：使用场景、MVP 范围、验收标准和后续需求。
- [技术架构](architecture.md)：进程边界、Azure 与模型接入、数据安全和开发顺序。

桌面端参考 `skills/azure-support-ticket/` 的工单分类与草稿规则，但不复用容器的托管身份登录、cc-connect 飞书配置或 `bypassPermissions` 策略。Azure 身份来自当前用户的 `az login`，模型服务由用户自行配置；实际提交工单前，主进程会弹出原生确认对话框。

## 前置条件

- Node.js 20+（已在 22.x 验证）
- Azure CLI，已执行 `az login`，并已安装 support 扩展：`az extension add --name support`
- 可选：Claude Code CLI（`claude`），已完成登录或配置 `ANTHROPIC_*` 环境变量。不可用时，可在“设置”里把模型提供方改为 `none`。此时仍可使用环境检查、资源查询和手动编辑工单草稿。

## 安装与运行

```powershell
cd desktop-app
npm install
npm start        # 构建 TypeScript 并启动 Electron
```

如果 `npm install` 无法从 GitHub 下载 Electron 二进制，可改用镜像：

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
node node_modules\electron\install.js
```

其他脚本：

| 命令 | 说明 |
|---|---|
| `npm run build` | 编译主进程、preload 和渲染进程到 `dist/` |
| `npm run typecheck` | 只做类型检查 |
| `npm test` | 构建后用 `node --test` 运行单元测试（校验、草稿状态机、CLI 输出解析、脱敏等） |

## 目录结构

```
src/main/      主进程：az CLI / Claude Code 适配、工单校验与草稿状态机、会话、设置、IPC
src/preload/   通过 contextBridge 暴露受限 API
src/renderer/  原生 DOM 界面（中英文）
src/shared/    主进程与渲染进程共享的类型
src/test/      单元测试
```

## 安全模型

- 渲染进程启用 `contextIsolation` 和 `sandbox`，禁用 `nodeIntegration`；只能经 preload 暴露的 IPC 调用主进程。
- Azure 查询只调用主进程中固定的只读 `az` 命令（账号、订阅、资源、活动日志、支持服务分类）；渲染进程无法传入任意命令。外部进程使用参数数组启动，不经过 shell 拼接。
- 提交工单前，主进程先校验字段，再弹出原生确认框；只有用户确认后才会执行 `az support ... tickets create`。结果不确定时（如超时），草稿会被锁定，需要先“检查状态”才能继续。
- `highestcriticalimpact` 严重级别默认被阻止，需在 Azure 门户提交。
- 错误信息和活动日志摘要会脱敏令牌、密钥和邮箱。设置保存在 Electron `userData` 目录的 `settings.json` 中；会话只保存在内存里。

## 已知限制

- 尚未提供安装包或打包脚本（electron-builder 等）；目前只能通过 `npm start` 运行。
- 部分地区访问 Claude API 会返回 403（地理限制），这时请将模型提供方设为 `none`。
