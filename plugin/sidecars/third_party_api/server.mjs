// Disable Electron virtual ASAR filesystem interception immediately when hosted by agy-node / Antigravity.exe
if (process.versions?.electron) {
  process.noAsar = true;
}

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Prefer original-fs inside Electron so app.asar is always treated as a real file on disk
let rawFs = nodeFs;
if (process.versions?.electron) {
  try {
    const req = createRequire(import.meta.url);
    rawFs = req('original-fs');
  } catch {
    rawFs = nodeFs;
  }
}

const {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  unwatchFile,
  watchFile,
  writeFileSync,
} = rawFs;

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');

const ORIGINAL_LS_URL = Buffer.from('https://daily-cloudcode-pa.googleapis.com');
const PATCHED_LS_URL = Buffer.from('http://localhost:45099/v1internal/xxxxxxx');
const STATE_DIR = '.antigravity-model-patch';
const LOCAL_STATE_FILE = join(homedir(), '.gemini', 'antigravity', 'extension_patch_state.json');
const DEFAULT_REPO_DIR = join(homedir(), '.antigravity-third-party-api');
const DEFAULT_PROXY_URL = process.env.ANTIGRAVITY_PROXY_URL || 'http://127.0.0.1:45099';
const MAX_LOGS = 200;

/** @type {Map<string, { mtimeMs: number, size: number, sha256: string, mode?: 'fixed' | 'dynamic' | 'unknown' }>} */
const fileDigestCache = new Map();

/** @type {Array<{ ts: string, level: string, text: string }>} */
const logBuffer = [];

let isRunningAction = false;
let currentAction = null;
let lastActionResult = null;
let cachedRealNode = null;

function pushLog(level, message) {
  const lines = String(message || '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const ts = new Date().toISOString().replace('T', ' ').slice(11, 19);
  for (const line of lines) {
    if (!line.trim()) continue;
    logBuffer.push({ ts, level, text: line });
    if (logBuffer.length > MAX_LOGS) {
      logBuffer.shift();
    }
  }
}

function safeExists(target) {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeLocalState(state) {
  try {
    mkdirSync(dirname(LOCAL_STATE_FILE), { recursive: true });
    writeFileSync(LOCAL_STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');
  } catch (err) {
    pushLog('warn', `写入状态文件失败: ${err.message}`);
  }
}

function isElectronBinary(exePath) {
  if (!exePath) return false;
  const lower = String(exePath).toLowerCase();
  return lower.includes('antigravity.exe') || lower.includes('agy-node') || lower.includes('electron.exe');
}

function resolveRealNodeExecutable() {
  if (cachedRealNode) return cachedRealNode;
  if (!process.versions?.electron && !isElectronBinary(process.execPath)) {
    cachedRealNode = { exe: process.execPath, isElectron: false };
    return cachedRealNode;
  }

  const candidates = [];
  if (process.env.ANTIGRAVITY_SYSTEM_NODE) {
    candidates.push(process.env.ANTIGRAVITY_SYSTEM_NODE);
  }

  if (process.platform === 'win32') {
    try {
      const out = execFileSync('where.exe', ['node'], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
      for (const line of out.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed && !isElectronBinary(trimmed)) {
          candidates.push(trimmed);
        }
      }
    } catch {
      // Fallback to standard paths below
    }
    candidates.push(
      'C:\\Program Files\\nodejs\\node.exe',
      'C:\\Program Files (x86)\\nodejs\\node.exe',
    );
    if (process.env.NVM_SYMLINK) {
      candidates.push(join(process.env.NVM_SYMLINK, 'node.exe'));
    }
    if (process.env.LOCALAPPDATA) {
      candidates.push(join(process.env.LOCALAPPDATA, 'Programs', 'node', 'node.exe'));
    }
  } else {
    try {
      const out = execFileSync('which', ['-a', 'node'], { encoding: 'utf8', timeout: 3000 });
      for (const line of out.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed && !isElectronBinary(trimmed)) {
          candidates.push(trimmed);
        }
      }
    } catch {
      // Fallback below
    }
    candidates.push('/usr/local/bin/node', '/opt/homebrew/bin/node', '/usr/bin/node');
  }

  for (const candidate of candidates) {
    if (candidate && safeExists(candidate) && !isElectronBinary(candidate)) {
      cachedRealNode = { exe: candidate, isElectron: false };
      return cachedRealNode;
    }
  }

  // Last resort: use Electron binary with ELECTRON_NO_ASAR=1
  cachedRealNode = { exe: process.execPath, isElectron: true };
  return cachedRealNode;
}

function buildChildEnv(useElectron) {
  const env = { ...process.env };
  if (useElectron) {
    env.ELECTRON_RUN_AS_NODE = '1';
    env.ELECTRON_NO_ASAR = '1';
  } else {
    delete env.ELECTRON_RUN_AS_NODE;
    env.ELECTRON_NO_ASAR = '1';
  }
  return env;
}

function resolveRepoPath() {
  const candidates = [];
  if (process.env.ANTIGRAVITY_API_REPO) {
    candidates.push(resolve(process.env.ANTIGRAVITY_API_REPO));
  }
  candidates.push(resolve(ROOT, '..'));
  candidates.push(DEFAULT_REPO_DIR);

  const seen = new Set();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (safeExists(join(candidate, 'scripts', 'deploy.mjs'))) {
      return candidate;
    }
  }
  return null;
}

function resolveResourcesPath() {
  const env = process.env;
  const configured = String(env.ANTIGRAVITY_RESOURCES_PATH || '').trim();
  const candidates = configured
    ? [resolve(configured), resolve(configured, 'Contents', 'Resources'), resolve(configured, 'resources')]
    : process.platform === 'darwin'
      ? [
          '/Applications/Antigravity.app/Contents/Resources',
          join(homedir(), 'Applications/Antigravity.app/Contents/Resources'),
          '/Applications/Antigravity IDE.app/Contents/Resources',
        ]
      : process.platform === 'win32'
        ? [
            join(env.LOCALAPPDATA || homedir(), 'Programs', 'antigravity', 'resources'),
            join(env.LOCALAPPDATA || homedir(), 'Programs', 'Antigravity IDE', 'resources'),
          ]
        : [
            join(homedir(), '.local', 'share', 'Programs', 'antigravity', 'resources'),
            '/opt/antigravity/resources',
            '/usr/lib/antigravity/resources',
            '/usr/local/lib/antigravity/resources',
          ];

  for (const candidate of candidates) {
    if (safeExists(join(candidate, 'app.asar'))) {
      try {
        return realpathSync(candidate);
      } catch {
        return candidate;
      }
    }
  }
  return null;
}

function resolveBackupRoot() {
  if (process.env.ANTIGRAVITY_PATCH_BACKUP_DIR) {
    return resolve(process.env.ANTIGRAVITY_PATCH_BACKUP_DIR);
  }
  const home =
    (process.platform === 'win32' ? process.env.USERPROFILE || process.env.HOME : process.env.HOME) || homedir();
  return join(resolve(home), '.gemini', 'antigravity', 'patch-backups');
}

function computeInstallKey(resourcesPath) {
  let canonical = resourcesPath;
  try {
    canonical = realpathSync(resourcesPath);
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

function inspectFile(filePath, scanLanguageServerMarkers = false) {
  if (!safeExists(filePath)) return null;
  let stat;
  try {
    stat = statSync(filePath);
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
  let fd;
  let originalFound = false;
  let patchedFound = false;
  try {
    fd = openSync(filePath, 'r');
    const chunkSize = 1024 * 1024;
    const buffer = Buffer.alloc(chunkSize);
    let tail = Buffer.alloc(0);
    const overlap = Math.max(ORIGINAL_LS_URL.length, PATCHED_LS_URL.length) - 1;

    let bytesRead;
    while ((bytesRead = readSync(fd, buffer, 0, chunkSize, null)) > 0) {
      const slice = buffer.subarray(0, bytesRead);
      hash.update(slice);
      if (scanLanguageServerMarkers && (!originalFound || !patchedFound)) {
        const windowBuf = tail.length ? Buffer.concat([tail, slice]) : slice;
        if (!originalFound && windowBuf.includes(ORIGINAL_LS_URL)) originalFound = true;
        if (!patchedFound && windowBuf.includes(PATCHED_LS_URL)) patchedFound = true;
        tail = windowBuf.subarray(Math.max(0, windowBuf.length - overlap));
      }
    }
  } catch (err) {
    pushLog('warn', `读取文件哈希失败 (${filePath}): ${err.message}`);
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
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

async function checkProxyHealth(proxyUrl, timeoutMs = 1800) {
  let target;
  try {
    const parsed = new URL(proxyUrl || DEFAULT_PROXY_URL);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return { online: false, error: 'Unsupported protocol', url: proxyUrl };
    }
    parsed.pathname = '/health';
    parsed.search = '';
    parsed.hash = '';
    target = parsed.toString();
  } catch (err) {
    return { online: false, error: err.message, url: proxyUrl };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(target, { signal: controller.signal });
    let data = null;
    try {
      const text = await res.text();
      if (text && text.length < 4096) {
        data = JSON.parse(text);
      }
    } catch {
      // Non-JSON /health is still fine
    }
    return {
      online: res.ok,
      statusCode: res.status,
      url: target,
      details: data,
    };
  } catch (err) {
    return {
      online: false,
      error: err?.name === 'AbortError' ? 'Timeout' : err?.cause?.code || err?.code || err?.message,
      url: target,
    };
  } finally {
    clearTimeout(timer);
  }
}

function readPackageVersion(resourcesPath) {
  if (!resourcesPath) return null;
  const candidates = [
    join(resourcesPath, 'app', 'package.json'),
    join(dirname(resourcesPath), 'package.json'),
  ];
  for (const p of candidates) {
    const j = readJsonSafe(p);
    if (j && typeof j.version === 'string') return j.version;
  }
  return null;
}

async function buildStatusSnapshot() {
  const prev = readJsonSafe(LOCAL_STATE_FILE) || {};
  const repoPath = resolveRepoPath();
  const resourcesPath = resolveResourcesPath();
  const proxyUrl = String(DEFAULT_PROXY_URL).trim();
  const proxy = await checkProxyHealth(proxyUrl, 1800);
  const nowIso = new Date().toISOString();
  const runtimeNode = resolveRealNodeExecutable();

  const snapshot = {
    ok: true,
    status: isRunningAction ? 'patching' : 'unpatched',
    isRunning: isRunningAction,
    currentAction,
    lastActionResult,
    repoPath,
    resourcesPath,
    runtime: {
      inElectron: Boolean(process.versions?.electron),
      noAsar: Boolean(process.noAsar),
      nodeExe: runtimeNode.exe,
      spawnUsesElectron: runtimeNode.isElectron,
    },
    version: null,
    archive: null,
    binary: null,
    patchState: null,
    backupExists: false,
    backupDir: null,
    deployLockExists: false,
    repatchBatExists: Boolean(repoPath && safeExists(join(repoPath, 'repatch.bat'))),
    proxy,
    lastCheckedAt: nowIso,
    lastInjectedAt: prev.lastInjectedAt || null,
    lastError: prev.lastError || null,
    lastKnownInjectedArchiveSha: prev.lastKnownInjectedArchiveSha || null,
    lastKnownInjectedBinarySha: prev.lastKnownInjectedBinarySha || null,
    driftReason: null,
    logs: logBuffer.slice(-120),
  };

  if (!resourcesPath) {
    if (!isRunningAction) {
      snapshot.status = prev.lastError ? 'failed' : 'unpatched';
    }
    snapshot.driftReason = '未找到 Antigravity Desktop resources 目录';
    return snapshot;
  }

  const archivePath = join(resourcesPath, 'app.asar');
  const binaryPath = join(resourcesPath, 'bin', 'language_server.exe');
  const statePath = join(resourcesPath, STATE_DIR, 'state.json');
  const lockPath = join(resourcesPath, STATE_DIR, 'deploy.lock');

  snapshot.deployLockExists = safeExists(lockPath);
  snapshot.archive = inspectFile(archivePath, false);
  snapshot.binary = inspectFile(binaryPath, true);
  snapshot.patchState = readJsonSafe(statePath);

  if (snapshot.patchState && snapshot.patchState.schema === 1) {
    snapshot.version = snapshot.patchState.version || readPackageVersion(resourcesPath);
    const backupRoot = resolveBackupRoot();
    const key = computeInstallKey(resourcesPath);
    const externalBackup = join(
      backupRoot,
      key,
      backupFolderName(snapshot.patchState.version, snapshot.patchState.original),
    );
    const legacyBackup = join(resourcesPath, STATE_DIR, 'backups', String(snapshot.patchState.backupId || ''));

    if (safeExists(join(externalBackup, 'app.asar'))) {
      snapshot.backupExists = true;
      snapshot.backupDir = externalBackup;
    } else if (snapshot.patchState.backupId && safeExists(join(legacyBackup, 'app.asar'))) {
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

    if (!isRunningAction) {
      if (archiveMatches && binaryMatches && binaryPatched) {
        snapshot.status = 'injected';
        snapshot.lastKnownInjectedArchiveSha = currentArchive;
        snapshot.lastKnownInjectedBinarySha = currentBinary;
        // Clear stale ENOENT ASAR errors once verified healthy
        if (snapshot.lastError && /ENOENT.*app\.asar/i.test(snapshot.lastError)) {
          snapshot.lastError = null;
        }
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
    }
  } else {
    snapshot.version = readPackageVersion(resourcesPath) || prev.version || null;
    const hadPreviousInjected = Boolean(prev.lastKnownInjectedArchiveSha || prev.lastInjectedAt);
    const currentArchive = snapshot.archive ? snapshot.archive.sha256 : null;
    if (!isRunningAction) {
      if (hadPreviousInjected && currentArchive && currentArchive !== prev.lastKnownInjectedArchiveSha) {
        snapshot.status = 'drift';
        snapshot.driftReason = 'app.asar 与上次注入记录不同，且 state.json 已丢失（客户端可能已更新）';
      } else if (snapshot.binary && snapshot.binary.mode === 'fixed') {
        snapshot.status = 'drift';
        snapshot.driftReason = 'language_server.exe 包含本地代理标记，但缺少 state.json 记录';
      } else if (prev.lastStatus === 'failed' && prev.lastError) {
        snapshot.status = 'failed';
      } else {
        snapshot.status = 'unpatched';
      }
    }
  }

  return snapshot;
}

function runDeployScript(args, actionName) {
  return new Promise((resolvePromise) => {
    const repoPath = resolveRepoPath();
    if (!repoPath) {
      const msg = '未找到 Antigravity-third-party-API 仓库目录（缺少 scripts/deploy.mjs）';
      pushLog('error', msg);
      resolvePromise({ ok: false, exitCode: -1, locked: false, stdout: '', stderr: msg, error: msg });
      return;
    }

    const scriptPath = join(repoPath, 'scripts', 'deploy.mjs');
    const resourcesPath = resolveResourcesPath();
    const fullArgs = [scriptPath, ...args];
    if (resourcesPath && !args.includes('--resources')) {
      fullArgs.push('--resources', resourcesPath);
    }

    const { exe, isElectron } = resolveRealNodeExecutable();
    isRunningAction = true;
    currentAction = actionName;
    pushLog('info', `▶ 执行: ${exe} scripts/deploy.mjs ${args.join(' ')}`);

    let stdout = '';
    let stderr = '';

    const child = spawn(exe, fullArgs, {
      cwd: repoPath,
      env: buildChildEnv(isElectron),
      windowsHide: true,
    });

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      pushLog('stdout', text);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderr += text;
      pushLog('stderr', text);
    });

    child.on('error', (err) => {
      isRunningAction = false;
      currentAction = null;
      const msg = err.message || String(err);
      pushLog('error', `启动进程失败: ${msg}`);
      lastActionResult = { action: actionName, ok: false, error: msg, locked: false, at: new Date().toISOString() };
      resolvePromise({ ok: false, exitCode: -1, locked: false, stdout, stderr, error: msg });
    });

    child.on('close', (code) => {
      isRunningAction = false;
      currentAction = null;
      const combined = `${stdout}\n${stderr}`;
      const locked = /EBUSY|EPERM|DEPLOY_LOCKED|being used by another process|resource busy or locked|Close Antigravity before deploying/i.test(combined);
      const ok = code === 0;
      pushLog(
        ok ? 'ok' : 'error',
        ok ? `✓ ${actionName} 完成 (exit 0)` : `✗ ${actionName} 失败 (exit ${code})${locked ? ' [文件被占用/锁定]' : ''}`,
      );
      lastActionResult = {
        action: actionName,
        ok,
        exitCode: code,
        locked,
        error: ok ? null : (stderr.trim().split('\n').slice(-1)[0] || `Exit code ${code}`),
        at: new Date().toISOString(),
      };
      resolvePromise({ ok, exitCode: code, locked, stdout, stderr, error: lastActionResult.error });
    });
  });
}

async function handleReinject() {
  if (isRunningAction) {
    return { ok: false, busy: true, message: '已有任务正在执行中', ...(await buildStatusSnapshot()) };
  }
  const res = await runDeployScript(['--patch-language-server'], '重新注入');
  const prev = readJsonSafe(LOCAL_STATE_FILE) || {};
  const snapshot = await buildStatusSnapshot();
  if (res.ok) {
    const nextState = {
      ...prev,
      lastStatus: snapshot.status,
      lastCheckedAt: snapshot.lastCheckedAt,
      lastInjectedAt: new Date().toISOString(),
      lastError: null,
      lastKnownInjectedArchiveSha: snapshot.archive?.sha256 || prev.lastKnownInjectedArchiveSha || null,
      lastKnownInjectedBinarySha: snapshot.binary?.sha256 || prev.lastKnownInjectedBinarySha || null,
      resourcesPath: snapshot.resourcesPath,
      version: snapshot.version,
    };
    writeLocalState(nextState);
    snapshot.lastInjectedAt = nextState.lastInjectedAt;
    snapshot.lastError = null;
  } else {
    const errMsg = res.locked
      ? 'Antigravity 正在运行并锁定了文件，请点击下方「外部重启并重注 (repatch.bat)」完成重注。'
      : res.error || '重新注入失败';
    writeLocalState({
      ...prev,
      lastStatus: res.locked ? snapshot.status : 'failed',
      lastCheckedAt: snapshot.lastCheckedAt,
      lastError: errMsg,
    });
    snapshot.lastError = errMsg;
  }
  return { ...snapshot, actionResult: res };
}

async function handleCheck() {
  if (isRunningAction) {
    return { ok: false, busy: true, message: '已有任务正在执行中', ...(await buildStatusSnapshot()) };
  }
  const res = await runDeployScript(['--check'], '兼容性预检');
  const snapshot = await buildStatusSnapshot();
  return { ...snapshot, actionResult: res };
}

async function handleRestore() {
  if (isRunningAction) {
    return { ok: false, busy: true, message: '已有任务正在执行中', ...(await buildStatusSnapshot()) };
  }
  const res = await runDeployScript(['--restore'], '还原原厂文件');
  const prev = readJsonSafe(LOCAL_STATE_FILE) || {};
  const snapshot = await buildStatusSnapshot();
  if (res.ok) {
    writeLocalState({
      ...prev,
      lastStatus: snapshot.status,
      lastCheckedAt: snapshot.lastCheckedAt,
      lastError: null,
    });
  } else if (res.locked) {
    snapshot.lastError = 'Antigravity 正在运行并锁定了文件，请先关闭客户端后再还原原厂文件。';
  }
  return { ...snapshot, actionResult: res };
}

function handleRepatchExternal() {
  if (process.platform !== 'win32') {
    return { ok: false, error: '外部 repatch.bat 仅支持 Windows' };
  }
  const repoPath = resolveRepoPath();
  if (!repoPath) {
    return { ok: false, error: '未找到 Antigravity-third-party-API 仓库目录' };
  }
  const batPath = join(repoPath, 'repatch.bat');
  if (!safeExists(batPath)) {
    return { ok: false, error: `未找到 ${batPath}` };
  }
  try {
    pushLog('info', `▶ 启动外部重注脚本: ${batPath}`);
    const cleanEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k === 'ELECTRON_RUN_AS_NODE' || k === 'ELECTRON_NO_ASAR' || k.startsWith('ANTIGRAVITY_')) {
        continue;
      }
      cleanEnv[k] = v;
    }
    const child = spawn('cmd.exe', ['/c', 'start', '""', batPath], {
      cwd: repoPath,
      env: cleanEnv,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return { ok: true, launched: true, scriptPath: batPath };
  } catch (err) {
    pushLog('error', `启动 repatch.bat 失败: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

function loadHtml({ standalone = false } = {}) {
  const htmlPath = join(ROOT, 'ui', 'app.html');
  if (!existsSync(htmlPath)) {
    return '<!doctype html><html><body><h3>ui/app.html not found</h3></body></html>';
  }
  let html = readFileSync(htmlPath, 'utf8');
  const svgPath = join(ROOT, 'assets', 'logo.svg');
  if (existsSync(svgPath)) {
    const b64 = readFileSync(svgPath).toString('base64');
    html = html.replace('src="/logo.svg"', `src="data:image/svg+xml;base64,${b64}"`);
  }
  if (standalone) {
    html = html.replace('<script src="/preload.js"></script>', '<script>window.__AGY_STANDALONE__=true;</script>');
  }
  return html;
}

function installEpipeGuard() {
  const ignore = () => {};
  process.stdout?.on?.('error', ignore);
  process.stderr?.on?.('error', ignore);
}

function startSelfReload(files, onChange) {
  let triggered = false;
  const trigger = () => {
    if (triggered) return;
    triggered = true;
    onChange();
  };
  for (const f of files) {
    if (!existsSync(f)) continue;
    watchFile(f, { interval: 2000 }, (curr, prev) => {
      if (curr.mtimeMs !== prev.mtimeMs) trigger();
    });
  }
  return () => files.forEach((f) => unwatchFile(f));
}

async function routeHandler(route, method) {
  if (route === '/api/status' && method === 'GET') {
    return await buildStatusSnapshot();
  }
  if (route === '/api/logs' && method === 'GET') {
    return { ok: true, isRunning: isRunningAction, currentAction, logs: logBuffer.slice(-150) };
  }
  if (route === '/api/reinject' && method === 'POST') {
    return await handleReinject();
  }
  if (route === '/api/repatch-external' && method === 'POST') {
    return handleRepatchExternal();
  }
  if (route === '/api/check' && method === 'POST') {
    return await handleCheck();
  }
  if (route === '/api/restore' && method === 'POST') {
    return await handleRestore();
  }
  return { ok: false, error: `Unknown route: ${method} ${route}` };
}

async function startSidecar() {
  installEpipeGuard();
  const { SidecarApp, Response } = await import('sidecar_sdk');
  const app = new SidecarApp();

  app.page('/', () => loadHtml({ standalone: false }));
  app.page('/logo.svg', () => {
    const svgPath = join(ROOT, 'assets', 'logo.svg');
    const body = existsSync(svgPath) ? readFileSync(svgPath, 'utf8') : '';
    return new Response(body, { contentType: 'image/svg+xml; charset=utf-8' });
  });

  const routes = [
    ['/api/status', 'GET'],
    ['/api/logs', 'GET'],
    ['/api/reinject', 'POST'],
    ['/api/repatch-external', 'POST'],
    ['/api/check', 'POST'],
    ['/api/restore', 'POST'],
  ];

  for (const [route, method] of routes) {
    app.api(route, async () => routeHandler(route, method), method);
  }

  const stopWatch = startSelfReload(
    [join(ROOT, 'ui', 'app.html'), join(ROOT, 'sidecars', 'third_party_api', 'server.mjs')],
    () => {
      if (isRunningAction) return;
      stopWatch();
      process.exit(0);
    },
  );

  app.run();
}

function startStandalone(port = 4198) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(loadHtml({ standalone: true }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/logo.svg') {
      const svgPath = join(ROOT, 'assets', 'logo.svg');
      if (existsSync(svgPath)) {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        res.end(readFileSync(svgPath));
        return;
      }
    }
    const validGet = ['/api/status', '/api/logs'];
    const validPost = ['/api/reinject', '/api/repatch-external', '/api/check', '/api/restore'];
    if (
      (req.method === 'GET' && validGet.includes(url.pathname)) ||
      (req.method === 'POST' && validPost.includes(url.pathname))
    ) {
      try {
        const result = await routeHandler(url.pathname, req.method);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`[antigravity-third-party-api] standalone listening on http://127.0.0.1:${port}`);
  });
}

const standaloneIdx = process.argv.indexOf('--standalone');
if (standaloneIdx >= 0) {
  const port = Number(process.argv[standaloneIdx + 1]) || 4198;
  startStandalone(port);
} else {
  startSidecar().catch((err) => {
    console.error('[antigravity-third-party-api] failed to start sidecar:', err);
    process.exit(1);
  });
}
