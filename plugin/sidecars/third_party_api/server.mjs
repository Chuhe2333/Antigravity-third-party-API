// Disable Electron ASAR interception immediately so app.asar is always treated as a regular file.
process.noAsar = true;

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startDockInjector } from './dock_injector.mjs';

const require = createRequire(import.meta.url);
let rawFs = fs;
try {
  rawFs = require('original-fs');
} catch {
  rawFs = fs;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_PATH = path.join(__dirname, 'ui.html');
const STATE_DIR = '.antigravity-model-patch';
const DEFAULT_REPO_DIR = path.join(os.homedir(), '.antigravity-third-party-api');
const ORIGINAL_LS_URL = Buffer.from('https://daily-cloudcode-pa.googleapis.com');
const PATCHED_LS_URL = Buffer.from('http://localhost:45099/v1internal/xxxxxxx');

/** @type {Map<string, { mtimeMs: number, size: number, sha256: string, mode?: 'fixed' | 'dynamic' | 'unknown' }>} */
const digestCache = new Map();

let isChecking = false;
let logLines = [];
let dockInjector = null;
let lastSnapshot = null;

function installEpipeGuard() {
  process.stdout?.on?.('error', (err) => {
    if (err && err.code === 'EPIPE') return;
    throw err;
  });
  process.stderr?.on?.('error', (err) => {
    if (err && err.code === 'EPIPE') return;
    throw err;
  });
}

function appendLog(line) {
  const ts = new Date().toTimeString().slice(0, 8);
  logLines.push(`[${ts}] ${line}`);
  if (logLines.length > 300) logLines = logLines.slice(-300);
}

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
 * Strip Electron ASAR flags and Antigravity sidecar variables before spawning
 * external Node.js or detached repatch processes.
 */
export function buildCleanEnv() {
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
export function resolveNodeBinary() {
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
  const candidates = [];
  const meta = readJsonSafe(path.join(__dirname, 'repo-path.json'));
  if (meta && typeof meta.repoPath === 'string' && meta.repoPath.trim()) {
    candidates.push(path.resolve(meta.repoPath));
  }
  try {
    candidates.push(path.resolve(rawFs.realpathSync(__dirname), '..', '..', '..'));
  } catch {
    candidates.push(path.resolve(__dirname, '..', '..', '..'));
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
  const platform = process.platform;
  const env = process.env;
  const candidates =
    platform === 'darwin'
      ? [
          '/Applications/Antigravity.app/Contents/Resources',
          path.join(os.homedir(), 'Applications', 'Antigravity.app', 'Contents', 'Resources'),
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
      : [path.join(resourcesPath, 'bin', 'language_server'), path.join(resourcesPath, 'language_server')];
  for (const c of candidates) {
    if (safeExists(c)) return c;
  }
  return candidates[0];
}

export function inspectStatus(options = {}) {
  if (options.clearCache) digestCache.clear();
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
    lastSnapshot = snapshot;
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

  lastSnapshot = snapshot;
  return snapshot;
}

function buildPayload(options = {}) {
  const snapshot = options.useCached && lastSnapshot ? lastSnapshot : inspectStatus(options);
  return {
    ok: true,
    snapshot,
    busy: isChecking,
    dockStatus: dockInjector?.status?.() || 'standalone',
    logs: logLines.slice(-150),
  };
}

function pushDockState(overridePayload = null, notice = '') {
  if (dockInjector?.pushState) {
    void dockInjector.pushState(overridePayload || buildPayload({ useCached: true }), notice);
  }
}

function startPreflightCheck() {
  if (isChecking) return buildPayload({ useCached: true });
  const repoPath = resolveRepoPath();
  if (!repoPath) {
    appendLog('[ERROR] 未找到 Antigravity-third-party-API 仓库目录。');
    return { ...buildPayload({ useCached: true }), ok: false, error: '未找到仓库目录' };
  }

  const deployScript = path.join(repoPath, 'scripts', 'deploy.mjs');
  const nodeBin = resolveNodeBinary();
  isChecking = true;
  logLines = [];
  appendLog(`执行只读兼容性预检: ${path.basename(nodeBin)} scripts/deploy.mjs --check --patch-language-server`);
  pushDockState(buildPayload({ useCached: true }), '正在执行只读兼容性预检…');

  let child;
  try {
    child = spawn(nodeBin, [deployScript, '--check', '--patch-language-server'], {
      cwd: repoPath,
      windowsHide: true,
      env: buildCleanEnv(),
    });
  } catch (err) {
    isChecking = false;
    appendLog(`[ERROR] 启动 Node 失败: ${err.message}`);
    const payload = { ...buildPayload({ useCached: true }), ok: false, error: err.message };
    pushDockState(payload, `启动 Node 失败: ${err.message}`);
    return payload;
  }

  const pipeLines = (chunk) => {
    const text = chunk.toString('utf8');
    let added = false;
    for (const raw of text.split(/\r?\n/)) {
      if (raw.length > 0) {
        appendLog(raw);
        added = true;
      }
    }
    if (added) pushDockState(buildPayload({ useCached: true }));
  };

  child.stdout.on('data', pipeLines);
  child.stderr.on('data', pipeLines);
  child.on('error', (err) => {
    isChecking = false;
    appendLog(`[ERROR] 预检执行失败: ${err.message}`);
    pushDockState(buildPayload({ useCached: true }), `预检失败: ${err.message}`);
  });
  child.on('close', (code) => {
    isChecking = false;
    appendLog(code === 0 ? '预检完成：通过 (exit 0)' : `预检结束：未通过 (exit ${code})`);
    digestCache.clear();
    pushDockState(buildPayload(), code === 0 ? '只读预检通过' : `预检未通过 (exit ${code})`);
  });

  return buildPayload({ useCached: true });
}

function launchDetachedRepatch() {
  const repoPath = resolveRepoPath();
  if (!repoPath) {
    appendLog('[ERROR] 未找到仓库目录，无法启动外部重注脚本。');
    return { ...buildPayload({ useCached: true }), ok: false, error: '未找到仓库目录' };
  }

  if (process.platform === 'win32') {
    const batPath = path.join(repoPath, 'repatch.bat');
    if (!safeExists(batPath)) {
      appendLog(`[ERROR] 未找到 ${batPath}`);
      return { ...buildPayload({ useCached: true }), ok: false, error: '未找到 repatch.bat' };
    }
    appendLog(`启动独立外部进程: ${batPath}`);
    const child = spawn('cmd.exe', ['/c', 'start', '""', batPath], {
      cwd: repoPath,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: buildCleanEnv(),
    });
    child.unref();
    return {
      ...buildPayload({ useCached: true }),
      launched: true,
      message: '已启动独立外部窗口执行 repatch.bat，Antigravity 将自动关闭、重注并重启。',
    };
  }

  const cmd = `cd "${repoPath}" && node scripts/deploy.mjs --patch-language-server`;
  appendLog(`当前平台请在关闭 Antigravity 后手动执行: ${cmd}`);
  return { ...buildPayload({ useCached: true }), launched: false, command: cmd, message: `请先完全关闭 Antigravity，再运行：${cmd}` };
}

function loadUiHtml() {
  return rawFs.readFileSync(UI_PATH, 'utf8');
}

async function handleApi(route, method) {
  if (route === '/api/status' && method === 'GET') return buildPayload();
  if (route === '/api/refresh' && method === 'POST') return buildPayload({ clearCache: true });
  if (route === '/api/check' && method === 'POST') return startPreflightCheck();
  if (route === '/api/repatch' && method === 'POST') return launchDetachedRepatch();
  return { ok: false, error: `Unknown route: ${method} ${route}` };
}

function initDockInjector() {
  dockInjector = startDockInjector({
    getState: async () => buildPayload(),
    onAction: async (payload) => {
      if (payload.type === 'refresh') return buildPayload({ clearCache: true });
      if (payload.type === 'check') return startPreflightCheck();
      if (payload.type === 'repatch') return launchDetachedRepatch();
      return null;
    },
  });

  const cleanup = () => {
    if (dockInjector) {
      Promise.resolve(dockInjector.stop()).finally(() => process.exit(0));
    } else {
      process.exit(0);
    }
  };
  process.once('SIGINT', cleanup);
  process.once('SIGTERM', cleanup);
}

async function startSidecar() {
  installEpipeGuard();
  const { SidecarApp } = await import('sidecar_sdk');
  const app = new SidecarApp();

  app.page('/', () => loadUiHtml());
  app.api('/api/status', async () => handleApi('/api/status', 'GET'), 'GET');
  app.api('/api/refresh', async () => handleApi('/api/refresh', 'POST'), 'POST');
  app.api('/api/check', async () => handleApi('/api/check', 'POST'), 'POST');
  app.api('/api/repatch', async () => handleApi('/api/repatch', 'POST'), 'POST');

  await app.run();
  // Warm status cache asynchronously after HTTP listener is up, then start CDP dock injector.
  setImmediate(() => {
    try { inspectStatus(); } catch {}
    initDockInjector();
  });
}

function startStandalone(port = 45199) {
  installEpipeGuard();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(loadUiHtml());
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      const payload = await handleApi(url.pathname, req.method || 'GET');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`[third-party-api] standalone listening on http://127.0.0.1:${port}`);
    setImmediate(() => {
      try { inspectStatus(); } catch {}
      initDockInjector();
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const standaloneIdx = process.argv.indexOf('--standalone');
  if (standaloneIdx >= 0) {
    const port = Number(process.argv[standaloneIdx + 1]) || 45199;
    startStandalone(port);
  } else {
    startSidecar().catch((err) => {
      console.error('[third-party-api] sidecar failed:', err);
      process.exit(1);
    });
  }
}
