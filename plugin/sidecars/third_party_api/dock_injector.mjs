// Minimal zero-dependency CDP sidebar injector for Antigravity Desktop.
// Mounts a compact patch status trigger row in the bottom-left sidebar above
// agy-accounts (when present) or the native Settings button, opening a dark
// Shadow DOM popover with status details and one-click actions.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_PORT_FILE =
  process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort')
    : process.platform === 'win32'
      ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort')
      : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Antigravity', 'DevToolsActivePort');

const TICK_INTERVAL_MS = 2500;
const BINDING_NAME = '__tpaPatchAction';

function buildInjectedScript(owner) {
  const fn = (ownerTs, bindingName) => {
    if (globalThis.__tpaPatchDock && globalThis.__tpaPatchDock.owner > ownerTs) {
      return 'superseded';
    }
    if (globalThis.__tpaPatchDock?.dispose) {
      try { globalThis.__tpaPatchDock.dispose(); } catch {}
    }

    const HOST_ID = 'tpa-patch-dock-host';
    const POPOVER_ID = 'tpa-patch-popover-host';

    const state = {
      payload: null,
      open: false,
      notice: '',
    };

    const CSS = `
      :host {
        display: block;
        width: 100%;
        box-sizing: border-box;
        font-family: "Google Sans Flex", "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", system-ui, -apple-system, sans-serif;
        -webkit-font-smoothing: antialiased;
        user-select: none;
        --tpa-bg: color-mix(in srgb, var(--foreground, #fff) 4%, var(--background, #161618));
        --tpa-hover: var(--secondary, color-mix(in srgb, var(--foreground, #fff) 7.5%, transparent));
        --tpa-border: color-mix(in srgb, var(--foreground, #fff) 12%, transparent);
        --tpa-divider: color-mix(in srgb, var(--foreground, #fff) 8%, transparent);
        --tpa-text: var(--foreground, #f4f4f5);
        --tpa-muted: color-mix(in srgb, var(--foreground, #fff) 62%, transparent);
        --tpa-dim: color-mix(in srgb, var(--foreground, #fff) 42%, transparent);
        --tpa-ok: #4ea84e;
        --tpa-warn: #d4940a;
        --tpa-err: #e5534b;
      }
      *, *::before, *::after { box-sizing: border-box; }
      button {
        font: inherit;
        color: inherit;
        cursor: pointer;
        border: 0;
        background: transparent;
        padding: 0;
      }
      button:disabled { opacity: 0.5; cursor: default; }

      .dock-wrap { padding: 0 0 2px; width: 100%; }
      .trigger {
        width: 100%;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 10px;
        border-radius: 8px;
        background: transparent;
        color: var(--tpa-text);
        text-align: left;
        font-size: 12.5px;
        line-height: 1.3;
        transition: background 0.14s ease;
      }
      .trigger:hover, .trigger[aria-expanded="true"] { background: var(--tpa-hover); }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        flex: none;
        background: var(--tpa-warn);
      }
      .dot.ok { background: var(--tpa-ok); }
      .trig-title { font-weight: 500; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .trig-state { font-size: 11px; color: var(--tpa-muted); flex: none; }
      .trig-state.ok { color: var(--tpa-ok); }
      .trig-state.warn { color: var(--tpa-warn); }

      .popover {
        position: fixed;
        width: 340px;
        max-width: calc(100vw - 16px);
        max-height: calc(100vh - 24px);
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px;
        border-radius: 12px;
        background: var(--tpa-bg);
        border: 1px solid var(--tpa-border);
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
        color: var(--tpa-text);
        pointer-events: auto;
        backdrop-filter: blur(18px);
      }
      .pop-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 8px;
        border-bottom: 1px solid var(--tpa-divider);
      }
      .pop-title { font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 7px; }
      .badge {
        font-size: 11px;
        padding: 2px 7px;
        border-radius: 999px;
        border: 1px solid var(--tpa-border);
        color: var(--tpa-warn);
      }
      .badge.ok { color: var(--tpa-ok); border-color: color-mix(in srgb, var(--tpa-ok) 45%, transparent); }
      .kv-list { display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
      .kv { display: flex; justify-content: space-between; gap: 10px; }
      .kv .k { color: var(--tpa-muted); flex: none; }
      .kv .v {
        text-align: right;
        word-break: break-all;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        color: var(--tpa-text);
      }
      .reason {
        font-size: 11.5px;
        color: var(--tpa-warn);
        background: color-mix(in srgb, var(--tpa-warn) 10%, transparent);
        border: 1px solid color-mix(in srgb, var(--tpa-warn) 30%, transparent);
        border-radius: 8px;
        padding: 6px 8px;
        line-height: 1.4;
      }
      .notice {
        font-size: 11.5px;
        color: var(--tpa-text);
        background: color-mix(in srgb, var(--foreground, #fff) 6%, transparent);
        border: 1px solid var(--tpa-border);
        border-radius: 8px;
        padding: 6px 8px;
        line-height: 1.4;
      }
      .actions { display: flex; gap: 6px; flex-wrap: wrap; }
      .btn {
        flex: 1 1 auto;
        min-width: 82px;
        padding: 6px 9px;
        border-radius: 7px;
        font-size: 12px;
        font-weight: 500;
        background: color-mix(in srgb, var(--foreground, #fff) 8%, transparent);
        border: 1px solid var(--tpa-border);
        text-align: center;
      }
      .btn:hover:not(:disabled) { background: var(--tpa-hover); }
      .btn.primary {
        background: color-mix(in srgb, var(--tpa-ok) 22%, transparent);
        border-color: color-mix(in srgb, var(--tpa-ok) 45%, transparent);
        color: var(--tpa-text);
      }
      .logs {
        max-height: 150px;
        overflow: auto;
        margin: 0;
        padding: 8px;
        border-radius: 8px;
        border: 1px solid var(--tpa-divider);
        background: rgba(0, 0, 0, 0.35);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 10.5px;
        line-height: 1.45;
        white-space: pre-wrap;
        word-break: break-word;
        user-select: text;
        color: var(--tpa-muted);
      }
      .foot { font-size: 10.5px; color: var(--tpa-dim); text-align: right; }
    `;

    function sendAction(type) {
      try {
        const fnCall = globalThis[bindingName];
        if (typeof fnCall === 'function') {
          fnCall(JSON.stringify({ type }));
        }
      } catch {}
    }

    function findAnchor() {
      const aaHost = document.getElementById('agy-accounts-dock-host');
      if (aaHost && aaHost.parentElement) {
        return { parent: aaHost.parentElement, before: aaHost };
      }
      const candidates = [...document.querySelectorAll('button, a, [role="button"]')];
      const settingsBtn = candidates.find((el) => {
        const text = (el.textContent || '').trim();
        if (text !== '设置' && text !== 'Settings') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left < 280 && r.bottom > window.innerHeight - 120;
      });
      if (!settingsBtn) return null;
      let target = settingsBtn;
      const p = settingsBtn.parentElement;
      if (p && p.children.length === 1 && p.parentElement) {
        target = p;
      }
      return { parent: target.parentElement, before: target };
    }

    function ensureTriggerHost() {
      const anchor = findAnchor();
      if (!anchor || !anchor.parent) return null;
      let host = document.getElementById(HOST_ID);
      if (!host) {
        host = document.createElement('div');
        host.id = HOST_ID;
        host.setAttribute('data-tpa-patch-dock', '1');
        const sr = host.attachShadow({ mode: 'open' });
        sr.innerHTML = `<style>${CSS}</style><div class="dock-wrap" id="wrap"></div>`;
      }
      if (host.parentElement !== anchor.parent || host.nextElementSibling !== anchor.before) {
        anchor.parent.insertBefore(host, anchor.before);
      }
      return host;
    }

    function ensurePopoverHost() {
      let pop = document.getElementById(POPOVER_ID);
      if (!pop) {
        pop = document.createElement('div');
        pop.id = POPOVER_ID;
        pop.setAttribute('data-tpa-patch-popover', '1');
        pop.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483001;';
        const sr = pop.attachShadow({ mode: 'open' });
        sr.innerHTML = `<style>${CSS}</style><div id="pop-root"></div>`;
        document.body.appendChild(pop);
      }
      return pop;
    }

    function el(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    function shortHash(hash) {
      return hash ? `${hash.slice(0, 12)}…` : '无';
    }

    function renderTrigger() {
      const host = ensureTriggerHost();
      if (!host) return false;
      const wrap = host.shadowRoot.getElementById('wrap');
      if (!wrap) return false;
      const snap = state.payload?.snapshot;
      const isOk = snap?.status === 'active';

      const btn = el('button', 'trigger');
      btn.type = 'button';
      btn.setAttribute('aria-expanded', state.open ? 'true' : 'false');
      btn.appendChild(el('span', isOk ? 'dot ok' : 'dot'));
      btn.appendChild(el('span', 'trig-title', 'API 补丁'));
      btn.appendChild(el('span', isOk ? 'trig-state ok' : 'trig-state warn', snap ? (isOk ? '已生效' : '未生效') : '检测中'));
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.open = !state.open;
        if (state.open) sendAction('refresh');
        renderTrigger();
        renderPopover();
      });

      wrap.replaceChildren(btn);
      return true;
    }

    function renderPopover() {
      const popHost = ensurePopoverHost();
      const root = popHost.shadowRoot.getElementById('pop-root');
      if (!root) return;
      if (!state.open) {
        root.replaceChildren();
        return;
      }

      const trigHost = document.getElementById(HOST_ID);
      if (!trigHost) {
        root.replaceChildren();
        return;
      }

      const payload = state.payload || {};
      const snap = payload.snapshot || {};
      const isOk = snap.status === 'active';
      const busy = Boolean(payload.busy);

      const pop = el('div', 'popover');
      pop.addEventListener('click', (e) => e.stopPropagation());

      const head = el('div', 'pop-head');
      const title = el('div', 'pop-title');
      title.appendChild(el('span', isOk ? 'dot ok' : 'dot'));
      title.appendChild(el('span', '', 'Third-Party API 补丁'));
      head.appendChild(title);
      head.appendChild(el('span', isOk ? 'badge ok' : 'badge', snap.statusLabel || '检测中'));
      pop.appendChild(head);

      const kvList = el('div', 'kv-list');
      const rows = [
        ['客户端目标', snap.resourcesPath || '未检测到'],
        ['app.asar', snap.archive ? shortHash(snap.archive.sha256) : '缺失'],
        ['备份状态', snap.backupExists ? '已就绪' : '缺失'],
        ['language_server', snap.binary ? `${snap.binary.mode || 'unknown'} (${shortHash(snap.binary.sha256)})` : '缺失'],
      ];
      for (const [k, v] of rows) {
        const row = el('div', 'kv');
        row.appendChild(el('span', 'k', k));
        row.appendChild(el('span', 'v', v));
        kvList.appendChild(row);
      }
      pop.appendChild(kvList);

      if (snap.reason && !isOk) {
        pop.appendChild(el('div', 'reason', snap.reason));
      }
      if (state.notice) {
        pop.appendChild(el('div', 'notice', state.notice));
      }

      const actions = el('div', 'actions');
      const refreshBtn = el('button', 'btn', '刷新状态');
      refreshBtn.type = 'button';
      refreshBtn.addEventListener('click', () => {
        state.notice = '正在刷新状态…';
        renderPopover();
        sendAction('refresh');
      });
      const checkBtn = el('button', 'btn', busy ? '预检中…' : '只读预检');
      checkBtn.type = 'button';
      checkBtn.disabled = busy;
      checkBtn.addEventListener('click', () => {
        state.notice = '正在执行只读兼容性预检…';
        renderPopover();
        sendAction('check');
      });
      const repatchBtn = el('button', 'btn primary', '一键重注并重启');
      repatchBtn.type = 'button';
      repatchBtn.disabled = busy;
      repatchBtn.addEventListener('click', () => {
        state.notice = '正在启动外部独立重注脚本…';
        renderPopover();
        sendAction('repatch');
      });
      actions.append(refreshBtn, checkBtn, repatchBtn);
      pop.appendChild(actions);

      if (Array.isArray(payload.logs) && payload.logs.length > 0) {
        const pre = el('pre', 'logs', payload.logs.join('\n'));
        pop.appendChild(pre);
        requestAnimationFrame(() => { pre.scrollTop = pre.scrollHeight; });
      }

      if (snap.checkedAt) {
        const d = new Date(snap.checkedAt);
        pop.appendChild(el('div', 'foot', `检查时间：${d.toLocaleTimeString()}`));
      }

      root.replaceChildren(pop);

      const trigRect = trigHost.getBoundingClientRect();
      const left = Math.max(8, Math.min(window.innerWidth - 348, trigRect.left));
      const bottom = Math.max(8, window.innerHeight - trigRect.top + 6);
      pop.style.left = `${Math.round(left)}px`;
      pop.style.bottom = `${Math.round(bottom)}px`;
    }

    const onDocClick = (e) => {
      if (!state.open) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (path.some((n) => n?.id === HOST_ID || n?.id === POPOVER_ID)) return;
      state.open = false;
      renderTrigger();
      renderPopover();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && state.open) {
        state.open = false;
        renderTrigger();
        renderPopover();
      }
    };
    const onResize = () => { if (state.open) renderPopover(); };

    document.addEventListener('click', onDocClick, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);

    globalThis.__tpaPatchDock = {
      owner: ownerTs,
      applyState(payload, notice = '') {
        state.payload = payload;
        if (notice) state.notice = notice;
        else if (payload?.message) state.notice = payload.message;
        else if (!payload?.busy && state.notice.includes('正在')) state.notice = '';
        renderTrigger();
        if (state.open) renderPopover();
      },
      ensureMounted() {
        const host = ensureTriggerHost();
        if (!host) return false;
        if (!host.shadowRoot.getElementById('wrap')?.firstElementChild) {
          return renderTrigger();
        }
        return true;
      },
      dispose() {
        document.removeEventListener('click', onDocClick, true);
        document.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('resize', onResize);
        document.getElementById(HOST_ID)?.remove();
        document.getElementById(POPOVER_ID)?.remove();
      },
    };

    renderTrigger();
    return 'mounted';
  };

  return `(${fn.toString()})(${owner}, ${JSON.stringify(BINDING_NAME)})`;
}

export function startDockInjector({ getState, onAction, portFile = DEFAULT_PORT_FILE } = {}) {
  const owner = Date.now();
  let stopped = false;
  let busy = false;
  let cdpStatus = 'waiting_cdp';
  let timer = null;
  let ws = null;
  let currentDebuggerUrl = '';
  let lastSig = '';
  let pendingId = 1;
  const pending = new Map();

  const closeSocket = () => {
    for (const [, entry] of pending) {
      try { entry.reject(new Error('socket closed')); } catch {}
    }
    pending.clear();
    if (ws) {
      try { ws.close(); } catch {}
      ws = null;
    }
    currentDebuggerUrl = '';
    lastSig = '';
  };

  const cdpCall = (method, params = {}, timeoutMs = 6000) => {
    if (!ws || ws.readyState !== 1) return Promise.reject(new Error('CDP not connected'));
    const id = pendingId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (val) => { clearTimeout(t); resolve(val); },
        reject: (err) => { clearTimeout(t); reject(err); },
      });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(t);
        pending.delete(id);
        reject(err);
      }
    });
  };

  const evalJs = async (expression) => {
    const res = await cdpCall('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: false,
    });
    return res?.result?.value;
  };

  const connectTarget = async (debuggerUrl) => {
    closeSocket();
    const socket = new WebSocket(debuggerUrl);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('WS connect timeout')), 5000);
      socket.onopen = () => { clearTimeout(t); resolve(); };
      socket.onerror = (e) => { clearTimeout(t); reject(e?.error || new Error('WS error')); };
    });

    socket.onmessage = (ev) => {
      let msg = null;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
        else entry.resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === BINDING_NAME) {
        let payload = null;
        try { payload = JSON.parse(msg.params.payload || '{}'); } catch { return; }
        void handleAction(payload);
      }
    };

    socket.onclose = () => {
      if (ws === socket) closeSocket();
    };

    ws = socket;
    currentDebuggerUrl = debuggerUrl;
    await cdpCall('Runtime.enable');
    await cdpCall('Runtime.addBinding', { name: BINDING_NAME });
  };

  const pushState = async (overridePayload = null, notice = '') => {
    if (stopped || !ws || ws.readyState !== 1) return false;
    try {
      const data = overridePayload || await getState();
      if (!data) return false;
      const sig = JSON.stringify({
        status: data.snapshot?.status,
        checkedAt: data.snapshot?.checkedAt,
        busy: data.busy,
        logCount: data.logs?.length || 0,
        lastLog: data.logs?.[data.logs.length - 1] || '',
      });
      if (!notice && sig === lastSig) return true;
      lastSig = sig;
      await evalJs(`globalThis.__tpaPatchDock?.applyState(${JSON.stringify(data)}, ${JSON.stringify(notice)})`);
      return true;
    } catch {
      return false;
    }
  };

  const handleAction = async (payload) => {
    if (!onAction || !payload?.type) return;
    try {
      const res = await onAction(payload);
      if (res) await pushState(res, res.message || '');
    } catch (err) {
      await pushState(null, err?.message || '操作失败');
    }
  };

  const findTarget = async () => {
    if (!existsSync(portFile)) return null;
    const raw = readFileSync(portFile, 'utf8').trim();
    const port = Number(raw.split(/\r?\n/)[0]);
    if (!Number.isInteger(port) || port <= 0) return null;

    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 2500);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: controller.signal });
      if (!res.ok) return null;
      const list = await res.json();
      if (!Array.isArray(list)) return null;
      return (
        list.find((item) => item.type === 'page' && /^https?:\/\/(127\.0\.0\.1|localhost):\d+/i.test(item.url || '') && item.webSocketDebuggerUrl) ||
        list.find((item) => item.type === 'page' && !/^data:/i.test(item.url || '') && /antigravity|index\.html/i.test(`${item.url || ''} ${item.title || ''}`)) ||
        list.find((item) => item.type === 'page' && !/^data:/i.test(item.url || '') && item.webSocketDebuggerUrl) ||
        null
      );
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  };

  const tick = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      const target = await findTarget();
      if (!target?.webSocketDebuggerUrl) {
        cdpStatus = 'waiting_cdp';
        if (ws) closeSocket();
        return;
      }

      if (!ws || ws.readyState !== 1 || currentDebuggerUrl !== target.webSocketDebuggerUrl) {
        await connectTarget(target.webSocketDebuggerUrl);
      }

      const alive = await evalJs(`globalThis.__tpaPatchDock?.owner === ${owner} ? true : false`);
      if (!alive) {
        const res = await evalJs(buildInjectedScript(owner));
        if (res === 'superseded') {
          await stop();
          return;
        }
        lastSig = '';
        await pushState();
      } else {
        await evalJs('globalThis.__tpaPatchDock?.ensureMounted()');
        await pushState();
      }
      cdpStatus = 'connected';
    } catch {
      cdpStatus = 'unreachable';
      closeSocket();
    } finally {
      busy = false;
    }
  };

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (ws && ws.readyState === 1) {
      try {
        await evalJs(`globalThis.__tpaPatchDock?.owner === ${owner} && globalThis.__tpaPatchDock.dispose()`);
      } catch {}
    }
    closeSocket();
  };

  timer = setInterval(() => { void tick(); }, TICK_INTERVAL_MS);
  timer.unref?.();
  void tick();

  return {
    tick,
    stop,
    pushState,
    status: () => cdpStatus,
  };
}
