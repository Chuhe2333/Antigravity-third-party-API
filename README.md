<div align="center">

<p>
  <img src="assets/antigravity-icon.svg" alt="Antigravity Icon" width="88" height="88">
</p>

<h1>Antigravity Third-Party API</h1>

<p>
  <strong>面向 Antigravity Desktop 的独立纯 TypeScript Hermes 同构第三方模型接入引擎</strong><br>
  <em>Standalone Pure-TypeScript Hermes-Compatible Model Gateway &amp; Unified 5-Level Reasoning Router for Antigravity Desktop.</em>
</p>

<p>
  <a href="https://github.com/Chuhe2333/Antigravity-third-party-API/actions/workflows/ci.yml">
    <img src="https://github.com/Chuhe2333/Antigravity-third-party-API/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI">
  </a>
  <img src="https://img.shields.io/badge/Antigravity-Desktop-111827?style=flat-square" alt="Antigravity Desktop">
  <img src="https://img.shields.io/badge/TypeScript-Pure_TS-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.12.0-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 22.12.0">
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-4B5563?style=flat-square" alt="Cross-Platform">
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-Apache--2.0-2563EB?style=flat-square" alt="Apache-2.0 License">
  </a>
</p>

<p>
  <strong>简体中文</strong> · <a href="README_en.md">English</a>
</p>

</div>

---

## 项目简介

**Antigravity Third-Party API** 为独立桌面版 **Antigravity Desktop** 提供零外部依赖的第三方大模型接入引擎。它通过纯 TypeScript 实现 Hermes 同构配置内核、本地回环协议转换代理、统一 5 档思考路由以及可视化设置面板，让你能够在 Antigravity 内直接接入并切换各类云端与本地大模型。

---

## 核心功能

- **独立 Hermes 同构配置内核**：模型配置声明存于 `~/.gemini/antigravity/hermes_models.yaml`，API 密钥物理隔离存于 `~/.gemini/antigravity/.env`，无需 Python 或额外运行外部 Agent 服务。
- **可视化两栏设置控制台**：在 Antigravity 设置页内嵌「已选模型与思考等级」和「提供方与密钥」双栏面板，内置 **31 个主流服务商预设**并支持自定义中转节点，提供 OpenAI / Anthropic / Gemini / Ollama 多协议自动发现、行内改名及免重启热刷新。
- **统一 5 档思考路由与自动降级**：保留原生 `Low / Medium / High / XHigh / Max` 五档及 `>` 二级折叠菜单，支持原生 `Orchestrator / Executor` 角色；自动拦截 HTTP `400/422`、SSE 首包与 JSON 错误并保守降级重试，按 `(apiUrl, model)` 缓存可用上限（7 天 TTL）。
- **四协议双向翻译与容错**：支持 **OpenAI Chat / OpenAI Responses (`/v1/responses`) / Anthropic / Gemini Native（Vertex Express & AI Studio）** 四种协议；内置 `thoughtSignature` 400 自愈、确定性工具调用 ID 与前缀缓存加固、Anthropic `cache_control` 断点降级以及 Gemini 4 Long Decode 多跳续传。
- **安全增量注入与可逆还原**：事务级修补 `app.asar` 与语言服务器，原厂备份统一外置存放于 `~/.gemini/antigravity/patch-backups`，随时支持只读预检与无损还原。

---

## 架构总览

```mermaid
flowchart TD
    subgraph Client["Antigravity Desktop"]
        UI["渲染层两栏设置面板<br/>(src/customPreload.ts)"]
        IPC["主进程安全 IPC & 免重启热刷新<br/>(src/customIpc.ts · src/desktop.ts)"]
    end

    subgraph Config["~/.gemini/antigravity/ (用户配置外置)"]
        YAML["hermes_models.yaml<br/>(服务商、模型、5档思考与上下文上限)"]
        ENV[".env<br/>(API Keys 物理隔离存储)"]
        STATE["custom_model_identities.json & runtime_effort_caps.json<br/>(槽位映射 & 7 天自适应学习上限)"]
    end

    subgraph Proxy["本地回环代理与协议翻译引擎 (127.0.0.1:50999)"]
        Router["请求分流器 (src/proxy.ts)"]
        Policy["5 档思考策略 & 400/422 降级学习<br/>(src/hermes/reasoningPolicy.ts)"]
        CloudGuard["官方 Cloud Code 容错透传<br/>(thoughtSignature / 目录缓存)"]
        Trans["四协议翻译层<br/>(OpenAI Chat · Responses · Anthropic · Gemini Native)"]
    end

    UI <-->|"配置读写 / 模型自动发现"| IPC
    IPC <-->|"零依赖 YAML / dotenv 原子读写"| YAML
    IPC <-->|"凭据解析与脱敏掩码"| ENV
    YAML --> STATE

    Client -->|"模型请求"| Router
    Router -->|"官方原生模型"| CloudGuard
    Router -->|"自定义第三方模型"| Policy
    Policy --> Trans
    Trans -->|"HTTP 400/422 自动降级重试"| Policy
    Trans -->|"HTTPS"| Upstream["31 个主流服务商 & 自定义中转节点"]
```

---

## 使用方式

### 一键部署（推荐）

执行前请先**完全关闭 Antigravity Desktop 与 `language_server` 进程**。无需预先安装 **Git**，以下脚本会自动下载源码包、检测并安装缺失的 **Node.js LTS**（按 `package.json` 的 `engines.node`，当前 `>= 22.12.0`）、项目依赖，并自动构建与注入补丁：

**Windows（PowerShell）：**

```powershell
irm https://raw.githubusercontent.com/Chuhe2333/Antigravity-third-party-API/main/deploy.ps1 | iex
```

**macOS / Linux：**

```bash
curl -fsSL https://raw.githubusercontent.com/Chuhe2333/Antigravity-third-party-API/main/deploy.sh | bash
```

> [!TIP]
> **本地运行**：已克隆仓库的用户，Windows 可直接双击 [`repatch.bat`](repatch.bat)（或运行 `.\deploy.ps1`），macOS / Linux 运行 `./deploy.sh`。缺少 Node.js LTS 或依赖时同样会自动安装并刷新当前终端环境。

### 1. 环境要求

- **Node.js `>= 22.12.0`**（部署脚本已支持缺失或版本过低时自动安装 LTS）
- 独立桌面版 **Antigravity Desktop**
- 执行注入或还原前，请先**完全关闭 Antigravity 客户端与 `language_server` 进程**

> [!IMPORTANT]
> 个人模型配置与 API 密钥均独立存放在用户目录 `~/.gemini/antigravity/`（Windows 为 `%USERPROFILE%\.gemini\antigravity\`），与源码仓库隔离。切勿将包含真实密钥的 `.env` 或 `hermes_models.yaml` 提交至任何仓库。

### 2. 下载、构建与测试

```bash
git clone https://github.com/Chuhe2333/Antigravity-third-party-API.git
cd Antigravity-third-party-API

npm ci --ignore-scripts
npm run build
npm test
npm run lint
```

### 3. 注入补丁与健康诊断

```bash
# 1. 只读兼容性预检（不改动任何客户端文件）
node scripts/deploy.mjs --check --patch-language-server

# 2. 注入模型接入引擎（原厂备份自动外置至 ~/.gemini/antigravity/patch-backups）
node scripts/deploy.mjs --patch-language-server

# 3. 只读健康诊断
npm run doctor
```

> [!TIP]
> **Windows 一键脚本**：双击或运行根目录的 [`repatch.bat`](repatch.bat)，脚本会自动完成编译、只读预检、关闭进程、回滚保护检查、注入补丁并重新启动 Antigravity。

### 4. 配置服务商与模型

启动 Antigravity 后，进入 **设置 → 模型与用量 → Hermes 模型接入**：
1. 切换到「**提供方与密钥**」，展开内置服务商或点击「**+ 添加自定义节点**」。
2. 填入 API Key（自动安全写入 `~/.gemini/antigravity/.env`），点击「**识别所有模型**」并勾选需要启用的模型。
3. 切换到「**已选模型与思考等级**」，可按需调整自由切换 / 固定单档 / 关闭思考、行内改名或配置原生 `Orchestrator / Executor` 角色，保存后免重启即时生效。

如需手动维护配置文件，可参考 [`.env.example`](.env.example)：

```env
OPENAI_API_KEY=your_openai_api_key
ANTHROPIC_API_KEY=your_anthropic_api_key
GOOGLE_API_KEY=your_google_ai_studio_key
VERTEX_EXPRESS_API_KEY=your_vertex_express_aq_key
VERTEX_EXPRESS_BASE_URL=https://aiplatform.googleapis.com/v1beta1/projects/<PROJECT_ID>/locations/global/publishers/google
OPENROUTER_API_KEY=your_openrouter_api_key
```

### 5. 升级预检与还原

```bash
# 官方客户端升级前预检
node scripts/update-preflight.mjs check --resources "/path/to/Antigravity/resources" --json
node scripts/update-preflight.mjs prepare --resources "/path/to/Antigravity/resources"

# 一键还原官方原厂文件
node scripts/deploy.mjs --restore
```

---

### 6. 状态栏插件与一键重注（可选）

仓库内置零依赖的 Antigravity / VS Code 状态栏扩展（`extension/`），支持实时显示补丁与本地代理状态（`已注入 / 需重注 / 未注入 / 注入中 / 注入失败`），在客户端更新覆盖 `app.asar` 或 `language_server.exe` 时自动弹窗提醒，并提供一键重新注入（以及 Windows 占用时调用 `repatch.bat` 外部重启重注）：

```bash
# 注册扩展到 ~/.antigravity/extensions（默认符号链接/目录联接，可加 --copy）
npm run ext:install

# 卸载扩展
npm run ext:uninstall
```

注册后重启或重载 Antigravity 窗口，即可在右下角状态栏看到 `AG: 已注入 / 需重注 / 未注入`，点击打开状态详情与快捷操作菜单。可在设置中搜索 `antigravityPatch` 自定义仓库路径、代理地址与检查周期。

对于 **Antigravity 2.0** 用户，仓库同时提供原生 Aux Pane 插件（`plugin/`，零依赖 sidecar 后端，详见 [`plugin/README.md`](plugin/README.md)）：

```bash
# 注册原生插件到 ~/.gemini/config/plugins/antigravity-third-party-api（默认链接，可加 --copy）
npm run plugin:install

# 卸载原生插件
npm run plugin:uninstall
```

注册后重启 Antigravity 2.0，即可在 **Plugins** 页面及右侧 **Aux Pane → API 注入管理** 查看实时补丁状态、代理健康度与操作日志。

---

## 目录结构

```text
Antigravity-third-party-API/
├── .github/workflows/ci.yml        # 跨平台 CI 工作流
├── assets/antigravity-icon.svg     # Antigravity 图标资源
├── .env.example                    # 密钥环境变量模板
├── LICENSE / NOTICE                # Apache License 2.0 与归属声明
├── package.json                    # 项目脚本与依赖配置
├── repatch.bat / deploy.ps1 / deploy.sh  # 跨平台部署入口
├── src/
│   ├── desktop.ts / main.ts / preload.ts       # Electron 主进程与预加载挂钩
│   ├── customPreload.ts / customIpc.ts         # 两栏设置控制台与免重启热刷新
│   ├── proxy.ts                                # 本地回环代理主路由与 Cloud Code 透传
│   ├── hermes/                                 # 零依赖纯 TS Hermes 同构核心引擎
│   ├── proxy/                                  # 协议翻译、熔断、子代理路由与安全子系统
│   └── __tests__/                              # Vitest 单元测试与隔离夹具部署测试
├── dist/                                       # 预编译 JS 产物
├── extension/                                  # 零依赖状态栏监控与一键重注插件
├── plugin/                                     # Antigravity 2.0 原生 Aux Pane 注入管理插件
├── scripts/                                    # 注入、诊断、扩展注册与升级预检脚本
└── docs/                                       # 专题使用文档
```

---

## 专题文档

| 主题 | 文档 |
| --- | --- |
| 兼容性、外置备份与还原恢复 | [`docs/compatibility.md`](docs/compatibility.md) |
| 配置字段、5 档思考路由与上下文压缩 | [`docs/configuration.md`](docs/configuration.md) |
| 31 个服务商预设、端点与故障回退链 | [`docs/providers.md`](docs/providers.md) |
| Gemini Vertex Express 与 AI Studio 接入指南 | [`docs/vertex-and-studio.md`](docs/vertex-and-studio.md) |
| 模块边界与源码架构说明 | [`docs/feature-parity.md`](docs/feature-parity.md) |

---

## 致谢与开源协议

谨向原作者 **[Luofeng-Cloud/antigravity-api-patch](https://github.com/Luofeng-Cloud/antigravity-api-patch)** 及所有贡献者致敬。

本项目基于 **[Apache License 2.0](LICENSE)** 开源，详见 [`LICENSE`](LICENSE) 与 [`NOTICE`](NOTICE)。
