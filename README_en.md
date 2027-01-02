<div align="center">

<p>
  <img src="assets/antigravity-icon.svg" alt="Antigravity Icon" width="128" height="128">
</p>

<h1>Antigravity Third-Party API</h1>

<p>
  <strong>Standalone Pure-TypeScript Hermes-Compatible Model Gateway &amp; Unified 5-Level Reasoning Router for Antigravity Desktop</strong>
</p>

<p>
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

### One-Click Install (Recommended)

Close **Antigravity Desktop** and `language_server` completely first. The script checks Node.js, clones/updates into `~/.antigravity-third-party-api`, builds, and applies the patch (leaving `~/.gemini/antigravity/hermes_models.yaml` and `.env` untouched):

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/Chuhe2333/Antigravity-third-party-API/main/install.ps1 | iex
```

**macOS / Linux:**

```bash
curl -fsSL https://raw.githubusercontent.com/Chuhe2333/Antigravity-third-party-API/main/install.sh | bash
```

### AI-Guided Install

Paste the prompt below into an AI coding assistant with terminal access (e.g., Claude Code, Codex, Cursor, or Antigravity) to install and patch directly from source:

```text
Please install and deploy Antigravity Third-Party API from source (https://github.com/Chuhe2333/Antigravity-third-party-API, branch: main):
1. Verify Node.js >= 22.12.0 is installed; if missing or outdated, help install Node.js LTS first.
2. Clone the repository to a local folder (e.g., ~/.antigravity-third-party-api). If it already exists, preserve ~/.gemini/antigravity/.env and hermes_models.yaml untouched.
3. Run npm install and npm run build inside the repo and confirm 0 errors.
4. Check that Antigravity Desktop and language_server are completely closed; if running, ask me to close them before patching.
5. Run node scripts/deploy.mjs (add --patch-language-server if needed) to apply the patch, then verify with node scripts/deploy.mjs --check.
6. Never read, print, or modify plaintext secrets in .env. Report the final status concisely.
```

### Requirements

- **Node.js `>= 22.12.0`** (LTS recommended)
- Standalone **Antigravity Desktop**
- Close Antigravity and `language_server` completely before patching or restoring.

### Configure Providers & Models

Open Antigravity and go to **Settings → Models & Usage → Hermes 模型接入**:
1. Open the **Providers & Keys** tab, expand a preset provider or add a custom endpoint.
2. Enter your API key (stored safely in `~/.gemini/antigravity/.env`), click **Discover Models**, and check the models you want to enable.
3. Switch to the **Selected Models & Reasoning** tab to configure 5-level submenus, fixed effort tiers, inline display names, or native `Orchestrator / Executor` roles. Changes take effect without restarting.

---

### Restore

```bash
# Restore pristine vendor files
node scripts/deploy.mjs --restore
```

---

### Status Bar Plugin & One-Click Re-Inject (Optional)

The repository includes a zero-dependency standalone status bar extension (`extension/`) installed outside `app.asar` in `~/.antigravity/extensions`, so it survives Antigravity client updates. The status bar displays live patch status (`已生效` / `未生效或已被更新覆盖`). Clicking it opens a dark Webview panel showing deployment target, backup status, `language_server` marker status, and `app.asar` verification, with three actions:

- **Read-only compatibility preflight**: runs `node scripts/deploy.mjs --check --patch-language-server` with live log streaming.
- **One-click re-inject & restart**: launches `repatch.bat` (Windows) as a detached external process so closing Antigravity does not interrupt patching, preserving backup and rollback guards.
- **Refresh status**: re-checks file digests and `state.json`.

```bash
# Register into ~/.antigravity/extensions (links by default; pass --copy to copy)
npm run ext:install

# Uninstall
npm run ext:uninstall
```

Reload or restart Antigravity to activate the status bar item. Search `antigravityPatch` in Settings to customize repo path, `resources` path, or check interval.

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
