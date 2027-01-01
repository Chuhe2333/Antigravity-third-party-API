<div align="center">

<p>
  <img src="assets/antigravity-icon.svg" alt="Antigravity Icon" width="128" height="128">
</p>

<h1>Antigravity Third-Party API</h1>

<p>
  <strong>Standalone Pure-TypeScript Hermes-Compatible Model Gateway &amp; Unified 5-Level Reasoning Router for Antigravity Desktop</strong>
</p>

<p>
  <a href="https://github.com/Chuhe2333/Antigravity-third-party-API/actions/workflows/ci.yml">
    <img src="https://github.com/Chuhe2333/Antigravity-third-party-API/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI">
  </a>
  <img src="https://img.shields.io/badge/Antigravity-Desktop-111827?style=flat-square" alt="Antigravity Desktop">
  <img src="https://img.shields.io/badge/TypeScript-Pure_TS-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.12.0-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 22.12.0">
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-Apache--2.0-2563EB?style=flat-square" alt="Apache-2.0 License">
  </a>
</p>

<p>
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

</div>

---

## Overview

**Antigravity Third-Party API** is a zero-external-dependency model integration engine for standalone **Antigravity Desktop**. Built entirely in TypeScript, it combines a Hermes-compatible configuration kernel, a local loopback multi-protocol proxy, a unified 5-level reasoning router, and an embedded custom-only single-page settings console so you can seamlessly connect cloud and local LLMs inside Antigravity.

---

## Core Features

- **Independent Hermes-Compatible Config Kernel**: Stores model topology in `~/.gemini/antigravity/hermes_models.yaml` and isolates API keys in `~/.gemini/antigravity/.env` with no Python or external agent runtime required.
- **Custom-Only Single-Page Console & Live Hot-Refresh**: Sleek dark single-page console inside Antigravity Settings (zero preset provider templates, no tab bar) featuring a single-row header with enlarged icon, auto-dismissing status toast, compact footer (`YAML` / `.env` links & slot micro-bar), `删除配置文件` (4s double-click confirm removing the node and orphaned key), a single smart **Select All / Deselect All** pill (0ms optimistic UI, targeted DOM updates, atomic `batchToggleProviderModels` writes with 250ms debounce for rapid clicks), automatic background `/models` discovery on open / key save / reload (plus manual refresh), and faithful API `name` & capability adoption (`supports_vision`, `supports_thinking`, `context_length`, `max_output_tokens`) with custom node names used directly as model suffixes. Newly enabled models automatically select all 5 thinking levels and enable the `Orchestrator` role.
- **Unified 5-Level Reasoning Router**: Preserves native `Low / Medium / High / XHigh / Max` tiers (`>` submenu) and native `Orchestrator / Executor` roles; catches HTTP `400/422`, SSE stream errors, and JSON error envelopes to downgrade conservatively and cache learned caps for 7 days.
- **Four-Protocol Translation & Resilience**: Bidirectional translation across **OpenAI Chat, OpenAI Responses (`/v1/responses`), Anthropic, and Gemini Native (Vertex Express & AI Studio)** with `thoughtSignature` 400 recovery, deterministic tool-call IDs for prompt cache stability, Anthropic `cache_control` fallback, and Gemini 4 Long Decode continuation.
- **Safe Incremental Patching & External Backups**: Transactionally patches `app.asar` and the language server while keeping pristine backups externally under `~/.gemini/antigravity/patch-backups`.

---

## Usage

### One-Click Deploy (Recommended)

Close **Antigravity Desktop** and `language_server` completely first. No **Git** required — these scripts download the source archive directly, automatically install **Node.js LTS** (matching `engines.node` in `package.json`, currently `>= 22.12.0`), dependencies, build if needed, and apply the patch:

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/Chuhe2333/Antigravity-third-party-API/main/deploy.ps1 | iex
```

**macOS / Linux:**

```bash
curl -fsSL https://raw.githubusercontent.com/Chuhe2333/Antigravity-third-party-API/main/deploy.sh | bash
```

> [!TIP]
> **Local run**: If you already cloned the repo, Windows users can double-click [`repatch.bat`](repatch.bat) (or run `.\deploy.ps1`), and macOS / Linux users can run `./deploy.sh`. Missing Node.js LTS or dependencies are handled automatically.

### 1. Requirements

- **Node.js `>= 22.12.0`** (auto-installed/upgraded to LTS by the deploy scripts if missing or older)
- Standalone **Antigravity Desktop**
- Close Antigravity and `language_server` completely before patching or restoring.

### 2. Clone, Build & Test

```bash
git clone https://github.com/Chuhe2333/Antigravity-third-party-API.git
cd Antigravity-third-party-API

npm ci --ignore-scripts
npm run build
npm test
npm run lint
```

### 3. Check, Patch, Diagnose & Restore

```bash
# Read-only compatibility preflight
node scripts/deploy.mjs --check --patch-language-server

# Apply model engine patch (Windows users may also run repatch.bat or .\deploy.ps1 --patch-language-server)
node scripts/deploy.mjs --patch-language-server

# Read-only health diagnostics
npm run doctor

# Restore pristine vendor files
node scripts/deploy.mjs --restore
```

### 4. Configure Providers & Models

Open Antigravity and go to **Settings → Models & Usage → Hermes 模型接入**:
1. Open the **Providers & Keys** tab, expand a preset provider or add a custom endpoint.
2. Enter your API key (stored safely in `~/.gemini/antigravity/.env`), click **Discover Models**, and check the models you want to enable.
3. Switch to the **Selected Models & Reasoning** tab to configure 5-level submenus, fixed effort tiers, inline display names, or native `Orchestrator / Executor` roles. Changes take effect without restarting.

---

### 5. Status Bar Plugin & One-Click Re-Inject (Optional)

The repository includes a zero-dependency Antigravity / VS Code extension (`extension/`) that displays live patch and local proxy status (`Injected / Drift / Unpatched / Patching / Failed`) in the status bar, alerts you when an Antigravity update overwrites `app.asar` or `language_server.exe`, and provides one-click stateful re-injection (including external restart via `repatch.bat` on Windows when files are locked):

```bash
# Register into ~/.antigravity/extensions (links by default; pass --copy to copy)
npm run ext:install

# Uninstall
npm run ext:uninstall
```

Reload or restart Antigravity to activate the status bar indicator. Click it to view binary/backup details or run actions, and search `antigravityPatch` in Settings to customize repo path, proxy URL, or check interval.

---

## Documentation

| Topic | Document |
| --- | --- |
| Compatibility, external backups & restoration | [`docs/compatibility.md`](docs/compatibility.md) |
| Configuration fields, reasoning policy & compaction | [`docs/configuration.md`](docs/configuration.md) |
| Built-in provider presets & fallback chains | [`docs/providers.md`](docs/providers.md) |
| Gemini Vertex Express & AI Studio guide (ZH) | [`docs/vertex-and-studio.md`](docs/vertex-and-studio.md) |
| Architecture & implementation boundaries | [`docs/feature-parity.md`](docs/feature-parity.md) |

---

## Acknowledgements & License

Special thanks and respect to **[Luofeng-Cloud/antigravity-api-patch](https://github.com/Luofeng-Cloud/antigravity-api-patch)** and its contributors.

Licensed under the **[Apache License 2.0](LICENSE)**. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) for details.
