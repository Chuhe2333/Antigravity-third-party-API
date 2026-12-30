'use strict';

const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');

const ORIGINAL_LS_URL = Buffer.from('https://daily-cloudcode-pa.googleapis.com');
const PATCHED_LS_URL = Buffer.from('http://localhost:50999/v1internal/xxxxxxx');
const STATE_DIR = '.antigravity-model-patch';
const GLOBAL_STATE_KEY = 'antigravityPatch.state.v1';
const LOCAL_STATE_FILE = path.join(os.homedir(), '.gemini', 'antigravity', 'extension_patch_state.json');
const DEFAULT_MODELS_FILE = path.join(os.homedir(), '.gemini', 'antigravity', 'hermes_models.yaml');
const DEFAULT_REPO_DIR = path.join(os.homedir(), '.antigravity-third-party-api');

/**
 * In-memory cache keyed by file path to avoid re-hashing large binaries when
 * mtimeMs and size are unchanged.
 * @type {Map<string, { mtimeMs: number, size: number, sha256: string, mode?: 'fixed' | 'dynamic' | 'unknown' }>}
 */
const fileDigestCache = new Map();

/** @type {vscode.StatusBarItem | undefined} */
let statusBarItem;
/** @type {vscode.OutputChannel | undefined} */
let outputChannel;
/** @type {NodeJS.Timeout | undefined} */
let pollTimer;
/** @type {boolean} */
let isRunningAction = false;
/** @type {string | null} */
let lastNotifiedDriftKey = null;
/** @type {object | null} */
let latestSnapshot = null;

function getConfig() {
  return vscode.workspace.getConfiguration('antigravityPatch');
}

function log(message) {
  if (!outputChannel) return;
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  outputChannel.appendLine(`[${ts}] ${message}`);
}

function safeExists(target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    return false;
  }
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeLocalState(state) {
  try {
    fs.mkdirSync(path.dirname(LOCAL_STATE_FILE), { recursive: true });
    fs.writeFileSync(LOCAL_STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');
  } catch (err) {
    log(`Warning: could not persist local state file: ${err.message}`);
  }
}

function readPersistedState(context) {
  const fromGlobal = context.globalState.get(GLOBAL_STATE_KEY);
  const fromFile = readJsonSafe(LOCAL_STATE_FILE);
  if (fromGlobal && fromFile) {
    const tGlobal = Date.parse(fromGlobal.lastCheckedAt || fromGlobal.lastInjectedAt || 0) || 0;
    const tFile = Date.parse(fromFile.lastCheckedAt || fromFile.lastInjectedAt || 0) || 0;
    return tFile > tGlobal ? fromFile : fromGlobal;
  }
  return fromGlobal || fromFile || {};
}

async function savePersistedState(context, state) {
  await context.globalState.update(GLOBAL_STATE_KEY, state);
  writeLocalState(state);
}

function resolveRepoPath() {
  const configured = String(getConfig().get('repoPath') || '').trim();
  const candidates = [];

  if (configured) candidates.push(path.resolve(configured));

  // If installed via install-extension.mjs --copy, it records repo-path.json
  const metaPath = path.join(__dirname, 'repo-path.json');
  const meta = readJsonSafe(metaPath);
  if (meta && typeof meta.repoPath === 'string' && meta.repoPath.trim()) {
    candidates.push(path.resolve(meta.repoPath));
  }

  // If symlinked/linked directly from <repo>/extension
  try {
    const realExtDir = fs.realpathSync(__dirname);
    candidates.push(path.resolve(realExtDir, '..'));
  } catch {
    candidates.push(path.resolve(__dirname, '..'));
  }

  // Workspace folders
  for (const folder of vscode.workspace.workspaceFolders || []) {
    candidates.push(folder.uri.fsPath);
  }

  // Standard one-click installer location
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

  for (const candidate of candidates) {
    if (safeExists(path.join(candidate, 'app.asar'))) {
      try {
        return fs.realpathSync(candidate);
      } catch {
        return candidate;
      }
    }
  }
  return null;
}

function resolveBackupRoot() {
  if (process.env.ANTIGRAVITY_PATCH_BACKUP_DIR) {
    return path.resolve(process.env.ANTIGRAVITY_PATCH_BACKUP_DIR);
  }
  const homeDir = (process.platform === 'win32' ? process.env.USERPROFILE || process.env.HOME : process.env.HOME) || os.homedir();
  return path.join(path.resolve(homeDir), '.gemini', 'antigravity', 'patch-backups');
}

function computeInstallKey(resourcesPath) {
  let canonical = resourcesPath;
  try {
    canonical = fs.realpathSync(resourcesPath);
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

/**
 * Compute SHA-256 of a file (and optional language_server marker scan) with
 * (mtimeMs, size) caching so repeated checks stay fast.
 */
function inspectFile(filePath, scanLanguageServerMarkers = false) {
  if (!safeExists(filePath)) return null;
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;

  const cached = fileDigestCache.get(filePath);
  if (
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.size === stat.size &&
    (!scanLanguageServerMarkers || typeof cached.mode === 'string')
  ) {
    return {
      path: filePath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      sha256: cached.sha256,
      mode: cached.mode,
    };
  }

  const hash = createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const chunkSize = 1024 * 1024;
  const buffer = Buffer.alloc(chunkSize);
  let originalFound = false;
  let patchedFound = false;
  let tail = Buffer.alloc(0);
  const overlap = Math.max(ORIGINAL_LS_URL.length, PATCHED_LS_URL.length) - 1;

  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buffer, 0, chunkSize, null)) > 0) {
      const slice = buffer.subarray(0, bytesRead);
      hash.update(slice);
      if (scanLanguageServerMarkers && (!originalFound || !patchedFound)) {
        const windowBuf = tail.length ? Buffer.concat([tail, slice]) : slice;
        if (!originalFound && windowBuf.includes(ORIGINAL_LS_URL)) originalFound = true;
        if (!patchedFound && windowBuf.includes(PATCHED_LS_URL)) patchedFound = true;
        tail = windowBuf.subarray(Math.max(0, windowBuf.length - overlap));
      }
    }
  } finally {
    fs.closeSync(fd);
  }

  const sha256 = hash.digest('hex');
  const mode = scanLanguageServerMarkers
    ? patchedFound
      ? 'fixed'
      : originalFound
        ? 'dynamic'
        : 'unknown'
    : undefined;

  fileDigestCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, sha256, mode });
  return {
    path: filePath,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    sha256,
    mode,
  };
}

function checkProxyHealth(proxyUrl, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(proxyUrl || 'http://127.0.0.1:50999');
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        resolve({ online: false, error: 'Unsupported protocol' });
        return;
      }
      parsed.pathname = '/health';
      parsed.search = '';
      parsed.hash = '';
    } catch (err) {
      resolve({ online: false, error: err.message });
      return;
    }

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(parsed, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        if (body.length < 4096) body += chunk.toString('utf8');
      });
      res.on('end', () => {
        const ok = res.statusCode >= 200 && res.statusCode < 300;
        resolve({ online: ok, statusCode: res.statusCode, url: parsed.toString() });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ online: false, error: 'Timeout', url: parsed.toString() });
    });
    req.on('error', (err) => {
      resolve({ online: false, error: err.code || err.message, url: parsed.toString() });
    });
  });
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatTime(iso) {
  if (!iso) return '从未';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}

function modeLabel(mode) {
  if (mode === 'fixed') return '已修补 (localhost:50999)';
  if (mode === 'dynamic') return '原厂未修补 (Cloud Code)';
  if (mode === 'unknown') return '未知/非标准布局';
  return '不存在';
}

function statusMeta(status) {
  switch (status) {
    case 'injected':
      return { icon: '$(check)', text: 'AG: 已注入', label: '已注入', bg: undefined };
    case 'drift':
      return {
        icon: '$(warning)',
        text: 'AG: 需重注',
        label: '版本已变更需重注',
        bg: new vscode.ThemeColor('statusBarItem.warningBackground'),
      };
    case 'patching':
      return { icon: '$(sync~spin)', text: 'AG: 注入中...', label: '注入中', bg: undefined };
    case 'failed':
      return {
        icon: '$(error)',
        text: 'AG: 注入失败',
        label: '失败',
        bg: new vscode.ThemeColor('statusBarItem.errorBackground'),
      };
    case 'unpatched':
    default:
      return { icon: '$(circle-slash)', text: 'AG: 未注入', label: '未注入', bg: undefined };
  }
}

async function inspectCurrentState(context) {
  const prev = readPersistedState(context);
  const repoPath = resolveRepoPath();
  const resourcesPath = resolveResourcesPath();
  const proxyUrl = String(getConfig().get('proxyUrl') || 'http://127.0.0.1:50999').trim();

  const proxy = await checkProxyHealth(proxyUrl, 2000);
  const nowIso = new Date().toISOString();

  const snapshot = {
    status: 'unpatched',
    repoPath,
    resourcesPath,
    version: null,
    archive: null,
    binary: null,
    patchState: null,
    backupExists: false,
    backupDir: null,
    deployLockExists: false,
    proxy,
    lastCheckedAt: nowIso,
    lastInjectedAt: prev.lastInjectedAt || null,
    lastError: prev.lastError || null,
    lastKnownInjectedArchiveSha: prev.lastKnownInjectedArchiveSha || null,
    lastKnownInjectedBinarySha: prev.lastKnownInjectedBinarySha || null,
    driftReason: null,
  };

  if (!resourcesPath) {
    snapshot.status = prev.lastError ? 'failed' : 'unpatched';
    snapshot.driftReason = '未找到 Antigravity Desktop resources 目录';
    return snapshot;
  }

  const archivePath = path.join(resourcesPath, 'app.asar');
  const binaryPath = path.join(resourcesPath, 'bin', 'language_server.exe');
  const statePath = path.join(resourcesPath, STATE_DIR, 'state.json');
  const lockPath = path.join(resourcesPath, STATE_DIR, 'deploy.lock');

  snapshot.deployLockExists = safeExists(lockPath);
  snapshot.archive = inspectFile(archivePath, false);
  snapshot.binary = inspectFile(binaryPath, true);
  snapshot.patchState = readJsonSafe(statePath);

  if (snapshot.patchState && snapshot.patchState.schema === 1) {
    snapshot.version = snapshot.patchState.version || null;
    const backupRoot = resolveBackupRoot();
    const key = computeInstallKey(resourcesPath);
    const externalBackup = path.join(
      backupRoot,
      key,
      backupFolderName(snapshot.patchState.version, snapshot.patchState.original),
    );
    const legacyBackup = path.join(resourcesPath, STATE_DIR, 'backups', String(snapshot.patchState.backupId || ''));
    if (safeExists(path.join(externalBackup, 'app.asar'))) {
      snapshot.backupExists = true;
      snapshot.backupDir = externalBackup;
    } else if (snapshot.patchState.backupId && safeExists(path.join(legacyBackup, 'app.asar'))) {
      snapshot.backupExists = true;
      snapshot.backupDir = legacyBackup;
    } else {
      snapshot.backupExists = false;
      snapshot.backupDir = externalBackup;
    }

    const expectedArchive = snapshot.patchState.patched && snapshot.patchState.patched.archive;
    const expectedBinary = snapshot.patchState.patched && snapshot.patchState.patched.binary;
    const currentArchive = snapshot.archive ? snapshot.archive.sha256 : null;
    const currentBinary = snapshot.binary ? snapshot.binary.sha256 : null;

    const archiveMatches = Boolean(expectedArchive && currentArchive && expectedArchive === currentArchive);
    const binaryMatches =
      expectedBinary === null
        ? currentBinary === null
        : Boolean(expectedBinary && currentBinary && expectedBinary === currentBinary);
    const binaryPatched = !snapshot.binary || snapshot.binary.mode === 'fixed';

    if (archiveMatches && binaryMatches && binaryPatched) {
      snapshot.status = 'injected';
      snapshot.lastKnownInjectedArchiveSha = currentArchive;
      snapshot.lastKnownInjectedBinarySha = currentBinary;
      snapshot.lastError = null;
    } else {
      snapshot.status = 'drift';
      const reasons = [];
      if (!archiveMatches) reasons.push('app.asar 哈希与补丁记录不一致（客户端可能已更新）');
      if (!binaryMatches) reasons.push('language_server.exe 哈希与补丁记录不一致');
      if (snapshot.binary && snapshot.binary.mode === 'dynamic') {
        reasons.push('language_server.exe 已恢复为官方远端端点');
      }
      snapshot.driftReason = reasons.join('；') || '检测到文件指纹变更';
    }
  } else {
    // No state.json inside resources: check whether we previously saw an injected build
    const hadPreviousInjected = Boolean(prev.lastKnownInjectedArchiveSha || prev.lastInjectedAt);
    const currentArchive = snapshot.archive ? snapshot.archive.sha256 : null;
    if (hadPreviousInjected && currentArchive && currentArchive !== prev.lastKnownInjectedArchiveSha) {
      snapshot.status = 'drift';
      snapshot.driftReason = '检测到 app.asar 与上次注入记录不同，且补丁状态文件已丢失（客户端可能已重装或覆盖更新）';
    } else if (snapshot.binary && snapshot.binary.mode === 'fixed') {
      snapshot.status = 'drift';
      snapshot.driftReason = 'language_server.exe 包含本地代理标记，但缺少补丁状态记录 state.json';
    } else if (prev.lastStatus === 'failed' && prev.lastError) {
      snapshot.status = 'failed';
    } else {
      snapshot.status = 'unpatched';
    }
  }

  return snapshot;
}

function buildTooltip(snapshot) {
  const meta = statusMeta(snapshot.status);
  const lines = [
    `Antigravity Third-Party API 状态: ${meta.label}`,
    `本地代理 (${snapshot.proxy?.url || '127.0.0.1:50999/health'}): ${snapshot.proxy?.online ? '在线 ●' : '未连接 ○'}`,
  ];
  if (snapshot.version) lines.push(`Antigravity 版本: ${snapshot.version}`);
  if (snapshot.resourcesPath) lines.push(`resources: ${snapshot.resourcesPath}`);
  if (snapshot.binary) {
    lines.push(`language_server: ${modeLabel(snapshot.binary.mode)} (${formatBytes(snapshot.binary.size)})`);
  }
  if (snapshot.patchState) {
    lines.push(`原厂备份: ${snapshot.backupExists ? '已验证存在' : '缺失'}`);
  }
  if (snapshot.lastInjectedAt) lines.push(`上次注入: ${formatTime(snapshot.lastInjectedAt)}`);
  if (snapshot.driftReason) lines.push(`原因: ${snapshot.driftReason}`);
  if (snapshot.lastError) lines.push(`上次错误: ${snapshot.lastError}`);
  lines.push('点击打开状态与操作菜单');
  return lines.join('\n');
}

function renderStatusBar(snapshot) {
  if (!statusBarItem) return;
  const meta = statusMeta(snapshot.status);
  const proxySuffix = snapshot.proxy?.online ? ' · 代理在线' : '';
  statusBarItem.text = `${meta.icon} ${meta.text}${proxySuffix}`;
  statusBarItem.backgroundColor = meta.bg;
  statusBarItem.tooltip = buildTooltip(snapshot);
  statusBarItem.show();
}

async function refreshStatus(context, options = {}) {
  if (isRunningAction && !options.force) return latestSnapshot;
  const snapshot = await inspectCurrentState(context);
  latestSnapshot = snapshot;

  const prev = readPersistedState(context);
  await savePersistedState(context, {
    ...prev,
    lastStatus: snapshot.status,
    lastCheckedAt: snapshot.lastCheckedAt,
    lastInjectedAt: snapshot.lastInjectedAt,
    lastError: snapshot.status === 'injected' ? null : snapshot.lastError,
    lastKnownInjectedArchiveSha: snapshot.lastKnownInjectedArchiveSha,
    lastKnownInjectedBinarySha: snapshot.lastKnownInjectedBinarySha,
    resourcesPath: snapshot.resourcesPath,
    version: snapshot.version,
    binaryPath: snapshot.binary ? snapshot.binary.path : null,
    binaryMode: snapshot.binary ? snapshot.binary.mode : null,
    binarySize: snapshot.binary ? snapshot.binary.size : null,
    binaryMtimeMs: snapshot.binary ? snapshot.binary.mtimeMs : null,
    binarySha256Prefix: snapshot.binary ? snapshot.binary.sha256.slice(0, 16) : null,
    archiveSha256Prefix: snapshot.archive ? snapshot.archive.sha256.slice(0, 16) : null,
    backupExists: snapshot.backupExists,
    backupDir: snapshot.backupDir,
    proxyOnline: Boolean(snapshot.proxy && snapshot.proxy.online),
  });

  renderStatusBar(snapshot);

  const notifyOnDrift = Boolean(getConfig().get('notifyOnDrift'));
  if (options.allowNotify && notifyOnDrift && snapshot.status === 'drift') {
    const driftKey = `${snapshot.archive?.sha256 || 'none'}:${snapshot.binary?.sha256 || 'none'}`;
    if (driftKey !== lastNotifiedDriftKey) {
      lastNotifiedDriftKey = driftKey;
      const choice = await vscode.window.showWarningMessage(
        `检测到 Antigravity 已更新或补丁失效：${snapshot.driftReason || '需要重新注入'}`,
        '重新注入',
        '外部重启重注',
        '查看详情',
        '暂不提醒',
      );
      if (choice === '重新注入') {
        await runDeployCommand(context, ['--patch-language-server'], 'reinject');
      } else if (choice === '外部重启重注') {
        await runExternalRepatch(context);
      } else if (choice === '查看详情') {
        await showMenu(context);
      }
    }
  }

  return snapshot;
}

function resolveNodeExecutable() {
  return process.platform === 'win32' ? 'node.exe' : 'node';
}

function runDeployCommand(context, args, actionKind) {
  return new Promise(async (resolve) => {
    if (isRunningAction) {
      vscode.window.showInformationMessage('另一个补丁任务正在执行中，请稍候。');
      resolve(false);
      return;
    }

    const repoPath = resolveRepoPath();
    if (!repoPath) {
      const msg = '未找到 Antigravity-third-party-API 仓库目录。请在设置中配置 antigravityPatch.repoPath。';
      vscode.window.showErrorMessage(msg, '打开设置').then((btn) => {
        if (btn === '打开设置') {
          vscode.commands.executeCommand('workbench.action.openSettings', 'antigravityPatch.repoPath');
        }
      });
      resolve(false);
      return;
    }

    const configuredResources = String(getConfig().get('resourcesPath') || '').trim();
    const fullArgs = [];
    const scriptPath =
      actionKind === 'doctor'
        ? path.join(repoPath, 'scripts', 'doctor.mjs')
        : path.join(repoPath, 'scripts', 'deploy.mjs');

    fullArgs.push(scriptPath, ...args);
    if (configuredResources && (actionKind === 'reinject' || actionKind === 'check' || actionKind === 'restore' || actionKind === 'doctor')) {
      fullArgs.push('--resources', configuredResources);
    }

    isRunningAction = true;
    outputChannel.show(true);
    log(`>>> Running: node ${fullArgs.join(' ')}`);

    renderStatusBar({
      ...(latestSnapshot || {}),
      status: 'patching',
      proxy: latestSnapshot?.proxy || { online: false },
    });

    let combinedOutput = '';
    const nodeExe = resolveNodeExecutable();

    let child;
    try {
      child = spawn(nodeExe, fullArgs, {
        cwd: repoPath,
        windowsHide: true,
        env: { ...process.env },
      });
    } catch (err) {
      isRunningAction = false;
      const errMsg = `无法启动 node: ${err.message}`;
      log(`[ERROR] ${errMsg}`);
      const prev = readPersistedState(context);
      await savePersistedState(context, { ...prev, lastStatus: 'failed', lastError: errMsg });
      latestSnapshot = { ...(latestSnapshot || {}), status: 'failed', lastError: errMsg };
      renderStatusBar(latestSnapshot);
      vscode.window.showErrorMessage(errMsg);
      resolve(false);
      return;
    }

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      combinedOutput += text;
      outputChannel.append(text);
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      combinedOutput += text;
      outputChannel.append(text);
    });

    child.on('error', async (err) => {
      isRunningAction = false;
      const errMsg = `执行失败: ${err.message}`;
      log(`[ERROR] ${errMsg}`);
      const prev = readPersistedState(context);
      await savePersistedState(context, { ...prev, lastStatus: 'failed', lastError: errMsg });
      await refreshStatus(context, { force: true });
      vscode.window.showErrorMessage(errMsg);
      resolve(false);
    });

    child.on('close', async (code) => {
      isRunningAction = false;
      log(`<<< Exit code: ${code}`);
      const prev = readPersistedState(context);

      if (code === 0) {
        lastNotifiedDriftKey = null;
        if (actionKind === 'reinject') {
          await savePersistedState(context, {
            ...prev,
            lastStatus: 'injected',
            lastInjectedAt: new Date().toISOString(),
            lastError: null,
          });
          fileDigestCache.clear();
          await refreshStatus(context, { force: true });
          const btn = await vscode.window.showInformationMessage(
            '补丁重新注入成功！请重启 Antigravity 以加载更新后的内核与语言服务器。',
            '重新加载窗口',
            '查看日志',
          );
          if (btn === '重新加载窗口') {
            vscode.commands.executeCommand('workbench.action.reloadWindow');
          } else if (btn === '查看日志') {
            outputChannel.show(true);
          }
        } else if (actionKind === 'restore') {
          await savePersistedState(context, { ...prev, lastStatus: 'unpatched', lastError: null });
          fileDigestCache.clear();
          await refreshStatus(context, { force: true });
          vscode.window.showInformationMessage('已还原 Antigravity 官方原厂文件。请重启客户端。');
        } else {
          await refreshStatus(context, { force: true });
          vscode.window.showInformationMessage(
            actionKind === 'doctor' ? '健康诊断完成，详情已输出到日志面板。' : '只读兼容性预检通过。',
            '查看日志',
          ).then((btn) => {
            if (btn === '查看日志') outputChannel.show(true);
          });
        }
        resolve(true);
        return;
      }

      const trimmedErr = combinedOutput.trim().split(/\r?\n/).slice(-3).join(' | ') || `Exit code ${code}`;
      const isLocked = /EBUSY|EPERM|EACCES|DEPLOY_LOCKED|being used by another process|另一个进程/i.test(combinedOutput);

      await savePersistedState(context, {
        ...prev,
        lastStatus: 'failed',
        lastError: trimmedErr.slice(0, 300),
      });
      await refreshStatus(context, { force: true });
      if (latestSnapshot) {
        latestSnapshot.status = 'failed';
        latestSnapshot.lastError = trimmedErr.slice(0, 300);
        renderStatusBar(latestSnapshot);
      }

      if (isLocked && process.platform === 'win32') {
        const btn = await vscode.window.showErrorMessage(
          '注入被占用阻止（Antigravity 或 language_server.exe 正在运行）。可使用外部脚本 repatch.bat 自动关闭、重注并重启。',
          '启动外部重启重注',
          '查看日志',
        );
        if (btn === '启动外部重启重注') {
          await runExternalRepatch(context);
        } else if (btn === '查看日志') {
          outputChannel.show(true);
        }
      } else {
        vscode.window.showErrorMessage(`操作失败: ${trimmedErr.slice(0, 180)}`, '查看日志').then((btn) => {
          if (btn === '查看日志') outputChannel.show(true);
        });
      }
      resolve(false);
    });
  });
}

async function runExternalRepatch() {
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
    const confirm = await vscode.window.showWarningMessage(
      '外部重注脚本 repatch.bat 将自动关闭当前 Antigravity 与 language_server 进程、重新注入补丁并自动重启客户端。是否继续？',
      { modal: true },
      '确定重启并重注',
    );
    if (confirm !== '确定重启并重注') return;

    log(`Launching detached external repatch: ${batPath}`);
    const child = spawn('cmd.exe', ['/c', 'start', '""', batPath], {
      cwd: repoPath,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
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
    vscode.window.showInformationMessage('命令已复制到剪贴板。');
  }
}

async function showMenu(context) {
  const snapshot = await refreshStatus(context, { force: true });
  const meta = statusMeta(snapshot.status);

  const items = [
    {
      label: `${meta.icon} 状态: ${meta.label}`,
      description: snapshot.version ? `Antigravity ${snapshot.version}` : '版本未识别',
      detail: snapshot.driftReason || snapshot.lastError || (snapshot.resourcesPath ? `resources: ${snapshot.resourcesPath}` : '未找到安装目录'),
      kind: vscode.QuickPickItemKind.Default,
      action: 'refresh',
    },
    {
      label: `${snapshot.proxy?.online ? '$(pass-filled)' : '$(circle-outline)'} 本地代理: ${snapshot.proxy?.online ? '在线' : '未连接'}`,
      description: snapshot.proxy?.url || 'http://127.0.0.1:50999/health',
      detail: snapshot.proxy?.online ? '健康检查响应正常' : (snapshot.proxy?.error || '未检测到运行中的本地回环代理'),
      action: 'refresh',
    },
    {
      label: '$(file-binary) Language Server',
      description: snapshot.binary ? modeLabel(snapshot.binary.mode) : '未找到 language_server.exe',
      detail: snapshot.binary
        ? `${snapshot.binary.path} · ${formatBytes(snapshot.binary.size)} · SHA256:${snapshot.binary.sha256.slice(0, 12)}`
        : '非 Windows 或未包含 bin/language_server.exe',
      action: 'refresh',
    },
    {
      label: '$(archive) 原厂备份与上次注入',
      description: snapshot.backupExists ? '备份已就绪' : '无有效备份',
      detail: `上次注入: ${formatTime(snapshot.lastInjectedAt)}${snapshot.backupDir ? ` · ${snapshot.backupDir}` : ''}`,
      action: 'refresh',
    },
    { label: '操作', kind: vscode.QuickPickItemKind.Separator },
    {
      label: '$(rocket) 一键重新注入补丁',
      description: 'node scripts/deploy.mjs --patch-language-server',
      detail: '就地执行非破坏性增量重注，并实时输出日志',
      action: 'reinject',
    },
    {
      label: '$(debug-restart) 外部脚本关闭重启并重注',
      description: process.platform === 'win32' ? 'repatch.bat' : '复制终端重注命令',
      detail: '当 language_server.exe 被占用锁定时推荐使用',
      action: 'reinjectExternal',
    },
    {
      label: '$(checklist) 只读兼容性预检',
      description: 'node scripts/deploy.mjs --check --patch-language-server',
      action: 'check',
    },
    {
      label: '$(pulse) 运行健康诊断 (doctor)',
      description: 'node scripts/doctor.mjs',
      action: 'doctor',
    },
    {
      label: '$(refresh) 刷新状态',
      action: 'refresh',
    },
    {
      label: '$(history) 还原官方原厂文件 (--restore)',
      action: 'restore',
    },
    {
      label: '$(output) 查看补丁日志',
      action: 'output',
    },
    {
      label: '$(file-code) 打开模型配置 (hermes_models.yaml)',
      action: 'openConfig',
    },
    {
      label: '$(gear) 插件设置',
      action: 'settings',
    },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    title: 'Antigravity Third-Party API 状态与重注',
    placeHolder: '查看当前补丁/代理状态或选择操作',
  });
  if (!picked || !picked.action) return;

  switch (picked.action) {
    case 'reinject':
      await runDeployCommand(context, ['--patch-language-server'], 'reinject');
      break;
    case 'reinjectExternal':
      await runExternalRepatch();
      break;
    case 'check':
      await runDeployCommand(context, ['--check', '--patch-language-server'], 'check');
      break;
    case 'doctor':
      await runDeployCommand(context, [], 'doctor');
      break;
    case 'restore': {
      const confirm = await vscode.window.showWarningMessage(
        '确认从外置备份还原 Antigravity 官方原厂文件？',
        { modal: true },
        '确定还原',
      );
      if (confirm === '确定还原') {
        await runDeployCommand(context, ['--restore'], 'restore');
      }
      break;
    }
    case 'output':
      outputChannel.show(true);
      break;
    case 'openConfig':
      await openModelsConfig();
      break;
    case 'settings':
      await vscode.commands.executeCommand('workbench.action.openSettings', 'antigravityPatch');
      break;
    case 'refresh':
    default:
      await refreshStatus(context, { force: true });
      break;
  }
}

async function openModelsConfig() {
  if (!safeExists(DEFAULT_MODELS_FILE)) {
    vscode.window.showInformationMessage(`未找到配置文件：${DEFAULT_MODELS_FILE}`);
    return;
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(DEFAULT_MODELS_FILE));
  await vscode.window.showTextDocument(doc);
}

function schedulePeriodicChecks(context) {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
  const minutes = Number(getConfig().get('checkIntervalMinutes') ?? 5);
  if (Number.isFinite(minutes) && minutes > 0) {
    pollTimer = setInterval(() => {
      refreshStatus(context, { allowNotify: true }).catch((err) => log(`Periodic check error: ${err.message}`));
    }, Math.max(1, minutes) * 60 * 1000);
  }
}

function activate(context) {
  outputChannel = vscode.window.createOutputChannel('Antigravity Third-Party API');
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'antigravityPatch.showMenu';
  statusBarItem.text = '$(sync~spin) AG: 检查中...';
  statusBarItem.show();

  context.subscriptions.push(
    outputChannel,
    statusBarItem,
    vscode.commands.registerCommand('antigravityPatch.showMenu', () => showMenu(context)),
    vscode.commands.registerCommand('antigravityPatch.checkStatus', () => refreshStatus(context, { force: true, allowNotify: true })),
    vscode.commands.registerCommand('antigravityPatch.reinject', () => runDeployCommand(context, ['--patch-language-server'], 'reinject')),
    vscode.commands.registerCommand('antigravityPatch.reinjectExternal', () => runExternalRepatch()),
    vscode.commands.registerCommand('antigravityPatch.runCheck', () => runDeployCommand(context, ['--check', '--patch-language-server'], 'check')),
    vscode.commands.registerCommand('antigravityPatch.runDoctor', () => runDeployCommand(context, [], 'doctor')),
    vscode.commands.registerCommand('antigravityPatch.restore', async () => {
      const confirm = await vscode.window.showWarningMessage(
        '确认从外置备份还原 Antigravity 官方原厂文件？',
        { modal: true },
        '确定还原',
      );
      if (confirm === '确定还原') {
        await runDeployCommand(context, ['--restore'], 'restore');
      }
    }),
    vscode.commands.registerCommand('antigravityPatch.openOutput', () => outputChannel.show(true)),
    vscode.commands.registerCommand('antigravityPatch.openConfig', () => openModelsConfig()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('antigravityPatch')) {
        schedulePeriodicChecks(context);
        refreshStatus(context, { force: true }).catch((err) => log(`Config refresh error: ${err.message}`));
      }
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        refreshStatus(context, { allowNotify: true }).catch((err) => log(`Focus check error: ${err.message}`));
      }
    }),
  );

  schedulePeriodicChecks(context);

  const autoCheck = Boolean(getConfig().get('autoCheckOnStartup'));
  if (autoCheck) {
    refreshStatus(context, { allowNotify: true }).catch((err) => {
      log(`Startup check failed: ${err.message}`);
    });
  } else {
    statusBarItem.text = '$(circle-outline) AG: 待检查';
    statusBarItem.tooltip = '点击查看 Antigravity Third-Party API 状态与操作菜单';
  }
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
};
