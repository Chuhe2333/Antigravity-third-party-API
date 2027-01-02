<div align="center">

<p>
  <img src="assets/antigravity-icon.svg" alt="Antigravity Icon" width="128" height="128">
</p>

<h1>Antigravity Third-Party API</h1>

<p>
  <strong>面向 Antigravity Desktop 的独立纯 TypeScript Hermes 同构第三方模型接入引擎</strong><br>
  <em>Standalone Pure-TypeScript Hermes-Compatible Model Gateway &amp; Unified 5-Level Reasoning Router for Antigravity Desktop.</em>
</p>

<p>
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
- **纯自定义单页设置控制台**：在 Antigravity 设置页内嵌极简深色单页控制台（无预设模板列表、无冗余标签页），采用单行顶栏（含放大图标、节点/模型计数、`刷新` 与 `+ 添加节点`）、3 秒自动隐藏轻提示、精简底栏（`YAML / .env` 状态与快捷打开及槽位微进度条）；支持 `删除配置文件`（4 秒二次确认并自动清理孤立密钥）、合并式智能 `全选 / 取消全选` 按钮（0ms 乐观更新 + 局部 DOM 更新 + `batchToggleProviderModels` 原子批量写入，快速单选 250ms 防抖）、打开/保存密钥/刷新时非阻塞自动拉取模型（保留手动 `识别所有模型`），并忠实应用接口返回的 `name` 与能力字段（`supports_vision` / `supports_thinking` / `context_length` / `max_output_tokens`），模型名后缀直接使用自定义节点名。
- **统一 5 档思考路由与自动降级**：保留原生 `Low / Medium / High / XHigh / Max` 五档及 `>` 二级折叠菜单，支持原生 `Orchestrator / Executor` 角色；自动拦截 HTTP `400/422`、SSE 首包与 JSON 错误并保守降级重试，按 `(apiUrl, model)` 缓存可用上限（7 天 TTL）。
- **四协议双向翻译与容错**：支持 **OpenAI Chat / OpenAI Responses (`/v1/responses`) / Anthropic / Gemini Native（Vertex Express & AI Studio）** 四种协议；内置 `thoughtSignature` 400 自愈、确定性工具调用 ID 与前缀缓存加固、Anthropic `cache_control` 断点降级以及 Gemini 4 Long Decode 多跳续传。
- **安全增量注入与可逆还原**：事务级修补 `app.asar` 与语言服务器，原厂备份统一外置存放于 `~/.gemini/antigravity/patch-backups`，随时支持只读预检与无损还原。

---

## 架构总览

```mermaid
flowchart TD
    subgraph Client["Antigravity Desktop"]
        UI["渲染层纯自定义单页设置面板<br/>(src/customPreload.ts)"]
        IPC["主进程安全 IPC & 免重启热刷新<br/>(src/customIpc.ts · src/desktop.ts)"]
    end

    subgraph Config["~/.gemini/antigravity/ (用户配置外置)"]
        YAML["hermes_models.yaml<br/>(服务商、模型、5档思考与上下文上限)"]
        ENV[".env<br/>(API Keys 物理隔离存储)"]
        STATE["custom_model_identities.json & runtime_effort_caps.json<br/>(槽位映射 & 7 天自适应学习上限)"]
    end

    subgraph Proxy["本地回环代理与协议翻译引擎 (127.0.0.1:45099)"]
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
    Trans -->|"HTTPS"| Upstream["自定义兼容节点 (OpenAI / Anthropic / Gemini)"]
```

---

## 使用方式

### 一键安装（推荐）

安装前请先**完全关闭 Antigravity Desktop 与 `language_server` 进程**。脚本会自动安装/校验 Node.js、拉取源码到 `~/.antigravity-third-party-api`、构建并注入补丁（不会覆盖 `~/.gemini/antigravity/hermes_models.yaml` 与 `.env`）：

**Windows（PowerShell）：**

```powershell
irm https://raw.githubusercontent.com/Chuhe2333/Antigravity-third-party-API/main/install.ps1 | iex
```

**macOS / Linux：**

```bash
curl -fsSL https://raw.githubusercontent.com/Chuhe2333/Antigravity-third-party-API/main/install.sh | bash
```

### 交给 AI 安装

复制下方提示词发给支持终端执行的 AI 助手（如 Claude Code、Codex、Cursor、Antigravity 等），即可自动从源码安装并注入补丁：

```text
请帮我从源码安装并部署 Antigravity Third-Party API（https://github.com/Chuhe2333/Antigravity-third-party-API ，分支 main）：
1. 检查当前环境是否已安装 Node.js >= 22.12.0；若未安装或版本过低，请先提示我或协助安装 Node.js LTS。
2. 将仓库克隆到本地目录（如 ~/.antigravity-third-party-api），若已存在则先确认不要覆盖我的 ~/.gemini/antigravity/.env 和 hermes_models.yaml。
3. 在仓库目录运行 npm install 与 npm run build，确保构建 0 报错。
4. 检查 Antigravity Desktop 与 language_server 是否已完全关闭；若仍在运行，请先提示我关闭后再继续。
5. 运行 node scripts/deploy.mjs（如需同时补丁 language_server 可加 --patch-language-server）完成注入，并用 node scripts/deploy.mjs --check 校验状态。
6. 全程不要读取、打印或修改我的 .env 明文密钥，完成后汇报安装结果。
```

### 环境要求

- **Node.js `>= 22.12.0`**（建议使用 LTS）
- 独立桌面版 **Antigravity Desktop**
- 执行注入或还原前，请先**完全关闭 Antigravity 客户端与 `language_server` 进程**

> [!IMPORTANT]
> 个人模型配置与 API 密钥均独立存放在用户目录 `~/.gemini/antigravity/`（Windows 为 `%USERPROFILE%\.gemini\antigravity\`），与源码仓库隔离。切勿将包含真实密钥的 `.env` 或 `hermes_models.yaml` 提交至任何仓库。

### 配置服务商与模型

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

### 升级预检与还原

```bash
# 官方客户端升级前预检
node scripts/update-preflight.mjs check --resources "/path/to/Antigravity/resources" --json
node scripts/update-preflight.mjs prepare --resources "/path/to/Antigravity/resources"

# 一键还原官方原厂文件
node scripts/deploy.mjs --restore
```

---

### 状态栏插件与一键重注（可选）

仓库内置零依赖的独立状态栏扩展（`extension/`），安装于 `app.asar` 之外的 `~/.antigravity/extensions`，Antigravity 客户端更新后仍会保留。状态栏实时显示补丁状态（`已生效` / `未生效或已被更新覆盖`），点击打开深色状态面板，展示部署目标、备份状态、`language_server` 标记与 `app.asar` 校验信息，并提供以下操作：

- **只读兼容性预检**：运行 `node scripts/deploy.mjs --check --patch-language-server` 并实时输出日志。
- **一键重注并重启**：以独立外部进程启动 `repatch.bat`（Windows），避免关闭 Antigravity 时中断重注，保留备份与回滚保护。
- **刷新状态**：重新校验文件指纹与 `state.json`。

```bash
# 注册扩展到 ~/.antigravity/extensions（默认目录联接/符号链接，可加 --copy）
npm run ext:install

# 卸载扩展
npm run ext:uninstall
```

安装后重启或重载 Antigravity 窗口即可在右下角看到状态栏入口；如需自定义仓库路径、`resources` 目录或检查间隔，可在设置中搜索 `antigravityPatch`。

---

## 目录结构

```text
Antigravity-third-party-API/
├── assets/antigravity-icon.svg     # Antigravity 图标资源
├── .env.example                    # 密钥环境变量模板
├── LICENSE / NOTICE                # Apache License 2.0 与归属声明
├── package.json                    # 项目脚本与依赖配置
├── repatch.bat                     # Windows 本地重新注入入口
├── src/
│   ├── desktop.ts / main.ts / preload.ts       # Electron 主进程与预加载挂钩
│   ├── customPreload.ts / customIpc.ts         # 纯自定义单页设置控制台与免重启热刷新
│   ├── proxy.ts                                # 本地回环代理主路由与 Cloud Code 透传
│   ├── hermes/                                 # 零依赖纯 TS Hermes 同构核心引擎
│   ├── proxy/                                  # 协议翻译、熔断、子代理路由与安全子系统
│   └── __tests__/                              # Vitest 单元测试与隔离夹具部署测试
├── dist/                                       # 预编译 JS 产物
├── extension/                                  # 零依赖状态栏监控与一键重注插件
├── scripts/                                    # 注入、诊断、扩展注册与升级预检脚本
└── docs/                                       # 专题使用文档
```

---

## 专题文档

| 主题 | 文档 |
| --- | --- |
| 兼容性、外置备份与还原恢复 | [`docs/compatibility.md`](docs/compatibility.md) |
| 配置字段、5 档思考路由与上下文压缩 | [`docs/configuration.md`](docs/configuration.md) |
| 自定义节点、协议兼容与端点说明 | [`docs/providers.md`](docs/providers.md) |
| Gemini Vertex Express 与 AI Studio 接入指南 | [`docs/vertex-and-studio.md`](docs/vertex-and-studio.md) |
| 模块边界与源码架构说明 | [`docs/feature-parity.md`](docs/feature-parity.md) |

---

## 致谢与开源协议

谨向原作者 **[Luofeng-Cloud/antigravity-api-patch](https://github.com/Luofeng-Cloud/antigravity-api-patch)** 及所有贡献者致敬。

本项目基于 **[Apache License 2.0](LICENSE)** 开源，详见 [`LICENSE`](LICENSE) 与 [`NOTICE`](NOTICE)。
