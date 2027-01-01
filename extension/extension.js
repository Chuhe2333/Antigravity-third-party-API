'use strict';

const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');

let rawFs = fs;
try {
  // Inside Electron Extension Host, original-fs bypasses ASAR virtual directories.
  rawFs = require('original-fs');
} catch {
  rawFs = fs;
}

const STATE_DIR = '.antigravity-model-patch';
const DEFAULT_REPO_DIR = path.join(os.homedir(), '.antigravity-third-party-api');
const ORIGINAL_LS_URL = Buffer.from('https://daily-cloudcode-pa.googleapis.com');
const PATCHED_LS_URL = Buffer.from('http://localhost:45099/v1internal/xxxxxxx');

/** @type {Map<string, { mtimeMs: number, size: number, sha256: string, mode?: 'fixed' | 'dynamic' | 'unknown' }>} */
const digestCache = new Map();

/** @type {vscode.StatusBarItem | undefined} */
let statusBarItem;
/** @type {vscode.OutputChannel | undefined} */
let outputChannel;
/** @type {vscode.WebviewPanel | undefined} */
let panel;
/** @type {NodeJS.Timeout | undefined} */
let pollTimer;
/** @type {boolean} */
let isChecking = false;
/** @type {string | null} */
let lastNotifiedKey = null;
/** @type {object | null} */
let latestSnapshot = null;
/** @type {string[]} */
let logLines = [];

function getConfig() {
  return vscode.workspace.getConfiguration('antigravityPatch');
}

function appendLog(line) {
  const ts = new Date().toTimeString().slice(0, 8);
  const entry = `[${ts}] ${line}`;
  logLines.push(entry);
  if (logLines.length > 300) logLines = logLines.slice(-300);
  if (outputChannel) outputChannel.appendLine(entry);
}

/**
 * Run a filesystem callback with Electron ASAR interception disabled so app.asar
 * is always treated as a regular file.
 */
function withNoAsar(fn) {
  const prev = process.noAsar;
  process.noAsar = true;
  try {
    return fn();
  } finally {
    process.noAsar = prev;
  }
}

function safeExists(target) {
  return withNoAsar(() => {
    try {
      rawFs.lstatSync(target);
      return true;
    } catch {
      return false;
    }
  });
}

function readJsonSafe(filePath) {
  return withNoAsar(() => {
    try {
      return JSON.parse(rawFs.readFileSync(filePath, 'utf8'));
    } catch {
      return null;
    }
  });
}

/**
 * Build a sanitized environment for external Node/repatch child processes,
 * stripping Electron ASAR flags and Antigravity sidecar variables.
 */
function buildCleanEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ASAR;
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('ANTIGRAVITY_')) {
      delete env[key];
    }
  }
  return env;
}

/**
 * Locate a real system Node.js binary outside Electron/Antigravity bundles.
 */
function resolveNodeBinary() {
  const isWin = process.platform === 'win32';
  const exeName = isWin ? 'node.exe' : 'node';
  const candidates = [];

  if (isWin) {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    candidates.push(path.join(pf, 'nodejs', exeName));
    candidates.push(path.join(pf86, 'nodejs', exeName));
    if (process.env.NVM_SYMLINK) candidates.push(path.join(process.env.NVM_SYMLINK, exeName));
  } else {
    candidates.push('/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node');
  }

  const pathEnv = process.env.PATH || process.env.Path || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (lower.includes('antigravity') || lower.includes('electron')) continue;
    candidates.push(path.join(trimmed, exeName));
  }

  for (const candidate of candidates) {
    if (safeExists(candidate)) return candidate;
  }
  return exeName;
}

function resolveRepoPath() {
  const configured = String(getConfig().get('repoPath') || '').trim();
  const candidates = [];

  if (configured) candidates.push(path.resolve(configured));

  const meta = readJsonSafe(path.join(__dirname, 'repo-path.json'));
  if (meta && typeof meta.repoPath === 'string' && meta.repoPath.trim()) {
    candidates.push(path.resolve(meta.repoPath));
  }

  try {
    candidates.push(path.resolve(rawFs.realpathSync(__dirname), '..'));
  } catch {
    candidates.push(path.resolve(__dirname, '..'));
  }

  for (const folder of vscode.workspace.workspaceFolders || []) {
    candidates.push(folder.uri.fsPath);
  }

  candidates.push(DEFAULT_REPO_DIR);

  const seen = new Set();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (safeExists(path.join(candidate, 'scripts', 'deploy.mjs'))) {
      return candidate;
    }
  }
  return null;
}

function resolveResourcesPath() {
  const configured = String(getConfig().get('resourcesPath') || '').trim();
  const platform = process.platform;
  const env = process.env;

  const candidates = configured
    ? [
        path.resolve(configured),
        path.resolve(configured, 'Contents', 'Resources'),
        path.resolve(configured, 'resources'),
      ]
    : platform === 'darwin'
      ? [
          '/Applications/Antigravity.app/Contents/Resources',
          path.join(os.homedir(), 'Applications/Antigravity.app/Contents/Resources'),
          '/Applications/Antigravity IDE.app/Contents/Resources',
        ]
      : platform === 'win32'
        ? [
            path.join(env.LOCALAPPDATA || os.homedir(), 'Programs', 'antigravity', 'resources'),
            path.join(env.LOCALAPPDATA || os.homedir(), 'Programs', 'Antigravity IDE', 'resources'),
          ]
        : [
            path.join(os.homedir(), '.local', 'share', 'Programs', 'antigravity', 'resources'),
            '/opt/antigravity/resources',
            '/usr/lib/antigravity/resources',
            '/usr/local/lib/antigravity/resources',
          ];

  return withNoAsar(() => {
    for (const candidate of candidates) {
      if (safeExists(path.join(candidate, 'app.asar'))) {
        try {
          return rawFs.realpathSync(candidate);
        } catch {
          return candidate;
        }
      }
    }
    return null;
  });
}

function resolveBackupRoot() {
  const homeDir =
    (process.platform === 'win32' ? process.env.USERPROFILE || process.env.HOME : process.env.HOME) ||
    os.homedir();
  return path.join(path.resolve(homeDir), '.gemini', 'antigravity', 'patch-backups');
}

function computeInstallKey(resourcesPath) {
  let canonical = resourcesPath;
  try {
    canonical = rawFs.realpathSync(resourcesPath);
  } catch {
    // Keep original path
  }
  const normalized = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
  return createHash('sha256').update(normalized).digest('hex').slice(0, 12);
}

function backupFolderName(version, original) {
  const slug = String(version || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 20) || 'unknown';
  const digest = createHash('sha256').update(JSON.stringify(original)).digest('hex').slice(0, 12);
  return `v-${slug}-${digest}`;
}

function inspectFile(filePath, scanMarkers) {
  return withNoAsar(() => {
    if (!safeExists(filePath)) return null;
    let stat;
    try {
      stat = rawFs.statSync(filePath);
    } catch {
      return null;
    }
    if (!stat.isFile()) return null;

    const cached = digestCache.get(filePath);
    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size &&
      (!scanMarkers || typeof cached.mode === 'string')
    ) {
      return { path: filePath, size: stat.size, mtimeMs: stat.mtimeMs, sha256: cached.sha256, mode: cached.mode };
    }

    const hash = createHash('sha256');
    const fd = rawFs.openSync(filePath, 'r');
    const chunkSize = 1024 * 1024;
    const buffer = Buffer.alloc(chunkSize);
    let originalFound = false;
    let patchedFound = false;
    let tail = Buffer.alloc(0);
    const overlap = Math.max(ORIGINAL_LS_URL.length, PATCHED_LS_URL.length) - 1;

    try {
      let bytesRead;
      while ((bytesRead = rawFs.readSync(fd, buffer, 0, chunkSize, null)) > 0) {
        const slice = buffer.subarray(0, bytesRead);
        hash.update(slice);
        if (scanMarkers && (!originalFound || !patchedFound)) {
          const windowBuf = tail.length ? Buffer.concat([tail, slice]) : slice;
          if (!originalFound && windowBuf.includes(ORIGINAL_LS_URL)) originalFound = true;
          if (!patchedFound && windowBuf.includes(PATCHED_LS_URL)) patchedFound = true;
          tail = windowBuf.subarray(Math.max(0, windowBuf.length - overlap));
        }
      }
    } finally {
      rawFs.closeSync(fd);
    }

    const sha256 = hash.digest('hex');
    const mode = scanMarkers
      ? patchedFound
        ? 'fixed'
        : originalFound
          ? 'dynamic'
          : 'unknown'
      : undefined;

    digestCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, sha256, mode });
    return { path: filePath, size: stat.size, mtimeMs: stat.mtimeMs, sha256, mode };
  });
}

function findLanguageServerBinary(resourcesPath) {
  const candidates =
    process.platform === 'win32'
      ? [path.join(resourcesPath, 'bin', 'language_server.exe')]
      : [
          path.join(resourcesPath, 'bin', 'language_server'),
          path.join(resourcesPath, 'language_server'),
        ];
  for (const c of candidates) {
    if (safeExists(c)) return c;
  }
  return candidates[0];
}

function inspectStatus() {
  const repoPath = resolveRepoPath();
  const resourcesPath = resolveResourcesPath();
  const nowIso = new Date().toISOString();

  const snapshot = {
    status: 'inactive',
    statusLabel: '未生效或已被更新覆盖',
    reason: '',
    repoPath,
    resourcesPath,
    version: null,
    archive: null,
    binary: null,
    backupExists: false,
    backupDir: null,
    deployLockExists: false,
    checkedAt: nowIso,
  };

  if (!resourcesPath) {
    snapshot.reason = '未找到 Antigravity Desktop resources 目录';
    return snapshot;
  }

  const archivePath = path.join(resourcesPath, 'app.asar');
  const binaryPath = findLanguageServerBinary(resourcesPath);
  const statePath = path.join(resourcesPath, STATE_DIR, 'state.json');
  const lockPath = path.join(resourcesPath, STATE_DIR, 'deploy.lock');

  snapshot.deployLockExists = safeExists(lockPath);
  snapshot.archive = inspectFile(archivePath, false);
  snapshot.binary = inspectFile(binaryPath, true);
  const patchState = readJsonSafe(statePath);

  if (patchState && patchState.schema === 1) {
    snapshot.version = patchState.version || null;
    const backupRoot = resolveBackupRoot();
    const key = computeInstallKey(resourcesPath);
    const externalBackup = path.join(backupRoot, key, backupFolderName(patchState.version, patchState.original));
    const legacyBackup = path.join(resourcesPath, STATE_DIR, 'backups', String(patchState.backupId || ''));

    if (safeExists(path.join(externalBackup, 'app.asar'))) {
      snapshot.backupExists = true;
      snapshot.backupDir = externalBackup;
    } else if (patchState.backupId && safeExists(path.join(legacyBackup, 'app.asar'))) {
      snapshot.backupExists = true;
      snapshot.backupDir = legacyBackup;
    } else {
      snapshot.backupExists = false;
      snapshot.backupDir = externalBackup;
    }

    const expectedArchive = patchState.patched && patchState.patched.archive;
    const expectedBinary = patchState.patched && patchState.patched.binary;
    const currentArchive = snapshot.archive ? snapshot.archive.sha256 : null;
    const currentBinary = snapshot.binary ? snapshot.binary.sha256 : null;

    const archiveOk = Boolean(expectedArchive && currentArchive && expectedArchive === currentArchive);
    const binaryOk =
      expectedBinary === null
        ? currentBinary === null
        : Boolean(expectedBinary && currentBinary && expectedBinary === currentBinary);
    const markerOk = !snapshot.binary || snapshot.binary.mode === 'fixed';

    if (archiveOk && binaryOk && markerOk) {
      snapshot.status = 'active';
      snapshot.statusLabel = '已生效';
      snapshot.reason = '';
    } else {
      const reasons = [];
      if (!archiveOk) reasons.push('app.asar 哈希与补丁记录不一致（可能已被客户端更新覆盖）');
      if (!binaryOk) reasons.push('language_server 哈希与补丁记录不一致');
      if (snapshot.binary && snapshot.binary.mode === 'dynamic') {
        reasons.push('language_server 已恢复为官方远端端点');
      }
      snapshot.reason = reasons.join('；') || '补丁状态校验未通过';
    }
  } else if (snapshot.binary && snapshot.binary.mode === 'fixed') {
    snapshot.reason = '检测到 language_server 已修补，但缺少 state.json 记录';
  } else {
    snapshot.reason = '未检测到有效补丁状态记录 (state.json)';
  }

  return snapshot;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function markerLabel(binary) {
  if (!binary) return '未找到';
  if (binary.mode === 'fixed') return '已修补 (localhost:45099)';
  if (binary.mode === 'dynamic') return '原厂未修补 (Cloud Code)';
  return '未知 / 非标准布局';
}

function renderStatusBar(snapshot) {
  if (!statusBarItem) return;
  if (isChecking) {
    statusBarItem.text = '$(sync~spin) AG: 检查中...';
    statusBarItem.backgroundColor = undefined;
    statusBarItem.tooltip = '正在执行检查...';
    statusBarItem.show();
    return;
  }

  if (snapshot && snapshot.status === 'active') {
    statusBarItem.text = '$(check) AG: 已生效';
    statusBarItem.backgroundColor = undefined;
    statusBarItem.tooltip = 'Antigravity Third-Party API 补丁已生效\n点击打开状态面板';
  } else {
    statusBarItem.text = '$(warning) AG: 未生效或已被更新覆盖';
    statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    const detail = snapshot && snapshot.reason ? `\n原因：${snapshot.reason}` : '';
    statusBarItem.tooltip = `Antigravity Third-Party API 补丁未生效或已被更新覆盖${detail}\n点击打开状态面板`;
  }
  statusBarItem.show();
}

function postPanelState() {
  if (!panel) return;
  panel.webview.postMessage({
    type: 'state',
    snapshot: latestSnapshot,
    busy: isChecking,
    logs: logLines.slice(-120),
  });
}

function refreshStatus(options = {}) {
  if (options.clearCache) digestCache.clear();
  const snapshot = inspectStatus();
  latestSnapshot = snapshot;
  renderStatusBar(snapshot);
  postPanelState();

  const notifyOnDrift = Boolean(getConfig().get('notifyOnDrift'));
  if (options.allowNotify && notifyOnDrift && snapshot.status !== 'active') {
    const key = `${snapshot.archive?.sha256 || 'none'}:${snapshot.binary?.sha256 || 'none'}`;
    if (key !== lastNotifiedKey) {
      lastNotifiedKey = key;
      vscode.window
        .showWarningMessage(
          `Antigravity Third-Party API 未生效或已被更新覆盖：${snapshot.reason || '请重新注入'}`,
          '打开状态面板',
          '一键重注并重启',
        )
        .then((choice) => {
          if (choice === '打开状态面板') openPanel();
          else if (choice === '一键重注并重启') repatchAndRestart();
        });
    }
  }

  return snapshot;
}

function runPreflightCheck() {
  if (isChecking) return;
  const repoPath = resolveRepoPath();
  if (!repoPath) {
    appendLog('[ERROR] 未找到 Antigravity-third-party-API 仓库目录。');
    vscode.window.showErrorMessage('未找到仓库目录，请在设置中配置 antigravityPatch.repoPath。');
    postPanelState();
    return;
  }

  const deployScript = path.join(repoPath, 'scripts', 'deploy.mjs');
  const args = [deployScript, '--check', '--patch-language-server'];
  const configuredResources = String(getConfig().get('resourcesPath') || '').trim();
  if (configuredResources) args.push('--resources', configuredResources);

  const nodeBin = resolveNodeBinary();
  isChecking = true;
  logLines = [];
  appendLog(`执行只读兼容性预检: ${path.basename(nodeBin)} scripts/deploy.mjs --check --patch-language-server`);
  renderStatusBar(latestSnapshot);
  postPanelState();

  let child;
  try {
    child = spawn(nodeBin, args, {
      cwd: repoPath,
      windowsHide: true,
      env: buildCleanEnv(),
    });
  } catch (err) {
    isChecking = false;
    appendLog(`[ERROR] 启动 Node 失败: ${err.message}`);
    renderStatusBar(latestSnapshot);
    postPanelState();
    return;
  }

  const pipeLines = (chunk) => {
    const text = chunk.toString('utf8');
    for (const raw of text.split(/\r?\n/)) {
      if (raw.length > 0) appendLog(raw);
    }
    postPanelState();
  };

  child.stdout.on('data', pipeLines);
  child.stderr.on('data', pipeLines);
  child.on('error', (err) => {
    isChecking = false;
    appendLog(`[ERROR] 预检执行失败: ${err.message}`);
    renderStatusBar(latestSnapshot);
    postPanelState();
  });
  child.on('close', (code) => {
    isChecking = false;
    appendLog(code === 0 ? '预检完成：通过 (exit 0)' : `预检结束：未通过 (exit ${code})`);
    refreshStatus({ clearCache: true });
  });
}

async function repatchAndRestart() {
  const repoPath = resolveRepoPath();
  if (!repoPath) {
    vscode.window.showErrorMessage('未找到仓库目录，无法启动外部重注脚本。');
    return;
  }

  if (process.platform === 'win32') {
    const batPath = path.join(repoPath, 'repatch.bat');
    if (!safeExists(batPath)) {
      vscode.window.showErrorMessage(`未找到 ${batPath}`);
      return;
    }

    const choice = await vscode.window.showWarningMessage(
      '将以独立外部进程启动 repatch.bat：自动关闭当前 Antigravity、校验备份与回滚保护、重新注入补丁并重启客户端。是否继续？',
      { modal: true },
      '确定重注并重启',
    );
    if (choice !== '确定重注并重启') return;

    appendLog(`启动独立外部进程: ${batPath}`);
    postPanelState();

    const child = spawn('cmd.exe', ['/c', 'start', '""', batPath], {
      cwd: repoPath,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: buildCleanEnv(),
    });
    child.unref();
    return;
  }

  const cmd = `cd "${repoPath}" && node scripts/deploy.mjs --patch-language-server`;
  const btn = await vscode.window.showInformationMessage(
    `当前平台请先完全关闭 Antigravity，然后在终端运行：${cmd}`,
    '复制命令',
  );
  if (btn === '复制命令') {
    await vscode.env.clipboard.writeText(cmd);
  }
}

function getWebviewHtml(nonce) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <title>Antigravity Third-Party API 注入状态</title>
  <style nonce="${nonce}">
    :root {
      --bg: #111114;
      --bg-elevated: rgba(255, 255, 255, 0.045);
      --bg-subtle: rgba(255, 255, 255, 0.025);
      --bg-hover: rgba(255, 255, 255, 0.075);
      --border: rgba(255, 255, 255, 0.08);
      --border-strong: rgba(255, 255, 255, 0.16);
      --text: #f4f4f5;
      --text-muted: rgba(244, 244, 245, 0.62);
      --text-faint: rgba(244, 244, 245, 0.38);
      --accent: #3b82f6;
      --accent-hover: #2563eb;
      --success: #22c55e;
      --success-soft: rgba(34, 197, 94, 0.12);
      --warning: #f59e0b;
      --warning-soft: rgba(245, 158, 11, 0.14);
      --radius: 14px;
      --radius-md: 10px;
      --radius-sm: 7px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px;
      background: var(--bg);
      color: var(--text);
      font: 13px/1.5 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .shell {
      max-width: 720px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 16px 18px;
      border-radius: var(--radius);
      border: 1px solid var(--border);
      background: var(--bg-elevated);
    }
    .title {
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .subtitle {
      font-size: 12px;
      color: var(--text-muted);
      margin-top: 2px;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
      border: 1px solid transparent;
    }
    .pill.active {
      background: var(--success-soft);
      color: var(--success);
      border-color: rgba(34, 197, 94, 0.28);
    }
    .pill.inactive {
      background: var(--warning-soft);
      color: var(--warning);
      border-color: rgba(245, 158, 11, 0.32);
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: currentColor;
    }
    .reason {
      padding: 10px 14px;
      border-radius: var(--radius-md);
      background: var(--warning-soft);
      border: 1px solid rgba(245, 158, 11, 0.28);
      color: #fde68a;
      font-size: 12px;
    }
    .reason.hidden { display: none; }
    .grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 560px) {
      .grid { grid-template-columns: 1fr; }
    }
    .card {
      padding: 13px 15px;
      border-radius: var(--radius-md);
      border: 1px solid var(--border);
      background: var(--bg-subtle);
    }
    .card-label {
      font-size: 11px;
      color: var(--text-faint);
      margin-bottom: 5px;
    }
    .card-value {
      font-size: 13px;
      font-weight: 500;
      word-break: break-all;
    }
    .card-meta {
      font-size: 11px;
      color: var(--text-muted);
      margin-top: 4px;
      word-break: break-all;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 9px;
    }
    button {
      appearance: none;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      padding: 8px 14px;
      font: inherit;
      font-weight: 500;
      color: var(--text);
      background: var(--bg-elevated);
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    button:hover:not(:disabled) { background: var(--bg-hover); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    button.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
    }
    button.primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    .log-box {
      border-radius: var(--radius-md);
      border: 1px solid var(--border);
      background: #0b0b0e;
      overflow: hidden;
    }
    .log-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border);
      font-size: 11px;
      color: var(--text-muted);
    }
    pre {
      margin: 0;
      padding: 12px;
      max-height: 280px;
      overflow: auto;
      font: 11.5px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: #d4d4d8;
      white-space: pre-wrap;
      word-break: break-word;
    }
  </style>
</head>
<body>
  <div class="shell">
    <div class="header">
      <div>
        <div class="title">Antigravity Third-Party API</div>
        <div class="subtitle">独立于 app.asar 的补丁状态监控与外部重注面板</div>
      </div>
      <div id="statusPill" class="pill inactive">
        <span class="dot"></span>
        <span id="statusText">检查中...</span>
      </div>
    </div>

    <div id="reasonBox" class="reason hidden"></div>

    <div class="grid">
      <div class="card">
        <div class="card-label">部署目标</div>
        <div id="targetValue" class="card-value">-</div>
        <div id="targetMeta" class="card-meta">-</div>
      </div>
      <div class="card">
        <div class="card-label">备份状态</div>
        <div id="backupValue" class="card-value">-</div>
        <div id="backupMeta" class="card-meta">-</div>
      </div>
      <div class="card">
        <div class="card-label">language_server 标记</div>
        <div id="lsValue" class="card-value">-</div>
        <div id="lsMeta" class="card-meta">-</div>
      </div>
      <div class="card">
        <div class="card-label">app.asar 与仓库</div>
        <div id="asarValue" class="card-value">-</div>
        <div id="repoMeta" class="card-meta">-</div>
      </div>
    </div>

    <div class="actions">
      <button id="btnCheck" type="button">只读兼容性预检</button>
      <button id="btnRepatch" class="primary" type="button">一键重注并重启</button>
      <button id="btnRefresh" type="button">刷新状态</button>
    </div>

    <div class="log-box">
      <div class="log-head">
        <span>输出日志</span>
        <span id="checkedAt">-</span>
      </div>
      <pre id="logOutput">暂无日志输出。</pre>
    </div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const statusPill = document.getElementById('statusPill');
    const statusText = document.getElementById('statusText');
    const reasonBox = document.getElementById('reasonBox');
    const targetValue = document.getElementById('targetValue');
    const targetMeta = document.getElementById('targetMeta');
    const backupValue = document.getElementById('backupValue');
    const backupMeta = document.getElementById('backupMeta');
    const lsValue = document.getElementById('lsValue');
    const lsMeta = document.getElementById('lsMeta');
    const asarValue = document.getElementById('asarValue');
    const repoMeta = document.getElementById('repoMeta');
    const logOutput = document.getElementById('logOutput');
    const checkedAt = document.getElementById('checkedAt');
    const btnCheck = document.getElementById('btnCheck');
    const btnRepatch = document.getElementById('btnRepatch');
    const btnRefresh = document.getElementById('btnRefresh');

    function fmtBytes(bytes) {
      if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '-';
      if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
      if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
      return bytes + ' B';
    }

    function fmtMarker(binary) {
      if (!binary) return '未找到';
      if (binary.mode === 'fixed') return '已修补 (localhost:45099)';
      if (binary.mode === 'dynamic') return '原厂未修补 (Cloud Code)';
      return '未知 / 非标准布局';
    }

    btnCheck.addEventListener('click', () => vscode.postMessage({ type: 'check' }));
    btnRepatch.addEventListener('click', () => vscode.postMessage({ type: 'repatch' }));
    btnRefresh.addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || msg.type !== 'state') return;
      const s = msg.snapshot;
      const busy = Boolean(msg.busy);

      btnCheck.disabled = busy;
      btnRefresh.disabled = busy;

      if (s) {
        const isActive = s.status === 'active';
        statusPill.className = 'pill ' + (isActive ? 'active' : 'inactive');
        statusText.textContent = busy ? '预检中...' : (s.statusLabel || (isActive ? '已生效' : '未生效或已被更新覆盖'));

        if (s.reason) {
          reasonBox.textContent = s.reason;
          reasonBox.classList.remove('hidden');
        } else {
          reasonBox.textContent = '';
          reasonBox.classList.add('hidden');
        }

        targetValue.textContent = s.version ? 'Antigravity ' + s.version : '版本未识别';
        targetMeta.textContent = s.resourcesPath || '未找到 resources 目录';

        backupValue.textContent = s.backupExists ? '已验证存在' : '缺失';
        backupMeta.textContent = s.backupDir || '无备份路径';

        lsValue.textContent = fmtMarker(s.binary);
        lsMeta.textContent = s.binary
          ? fmtBytes(s.binary.size) + ' · SHA256 ' + s.binary.sha256.slice(0, 12)
          : '未检测到 language_server';

        asarValue.textContent = s.archive
          ? fmtBytes(s.archive.size) + ' · SHA256 ' + s.archive.sha256.slice(0, 12)
          : '未找到 app.asar';
        repoMeta.textContent = s.repoPath ? '仓库: ' + s.repoPath : '未找到仓库目录';

        checkedAt.textContent = s.checkedAt ? new Date(s.checkedAt).toLocaleTimeString() : '-';
      }

      if (Array.isArray(msg.logs) && msg.logs.length > 0) {
        logOutput.textContent = msg.logs.join('\n');
        logOutput.scrollTop = logOutput.scrollHeight;
      } else {
        logOutput.textContent = '暂无日志输出。';
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}

function openPanel() {
  if (panel) {
    panel.reveal(vscode.ViewColumn.One);
    refreshStatus({ clearCache: true });
    return;
  }

  panel = vscode.window.createWebviewPanel(
    'antigravityPatchPanel',
    'Antigravity API 状态',
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      retainContextWhenHidden: false,
    },
  );

  const nonce = randomBytes(16).toString('base64');
  panel.webview.html = getWebviewHtml(nonce);

  panel.webview.onDidReceiveMessage((msg) => {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'ready' || msg.type === 'refresh') {
      refreshStatus({ clearCache: true });
    } else if (msg.type === 'check') {
      runPreflightCheck();
    } else if (msg.type === 'repatch') {
      repatchAndRestart();
    }
  });

  panel.onDidDispose(() => {
    panel = undefined;
  });

  refreshStatus({ clearCache: true });
}

function schedulePeriodicChecks() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
  const minutes = Number(getConfig().get('checkIntervalMinutes') ?? 5);
  if (Number.isFinite(minutes) && minutes > 0) {
    pollTimer = setInterval(() => {
      refreshStatus({ allowNotify: true });
    }, Math.max(1, minutes) * 60 * 1000);
  }
}

function activate(context) {
  outputChannel = vscode.window.createOutputChannel('Antigravity Third-Party API');
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'antigravityPatch.openPanel';
  statusBarItem.text = '$(sync~spin) AG: 检查中...';
  statusBarItem.show();

  context.subscriptions.push(
    outputChannel,
    statusBarItem,
    vscode.commands.registerCommand('antigravityPatch.openPanel', () => openPanel()),
    vscode.commands.registerCommand('antigravityPatch.refresh', () => refreshStatus({ clearCache: true, allowNotify: true })),
    vscode.commands.registerCommand('antigravityPatch.runCheck', () => {
      openPanel();
      runPreflightCheck();
    }),
    vscode.commands.registerCommand('antigravityPatch.repatchAndRestart', () => repatchAndRestart()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('antigravityPatch')) {
        schedulePeriodicChecks();
        refreshStatus({ clearCache: true });
      }
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) refreshStatus({ allowNotify: true });
    }),
  );

  schedulePeriodicChecks();
  refreshStatus({ allowNotify: true });
}

function deactivate() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
}

module.exports = {
  activate,
  deactivate,
  _internal: {
    buildCleanEnv,
    resolveNodeBinary,
    inspectStatus,
    markerLabel,
    getWebviewHtml,
  },
};
