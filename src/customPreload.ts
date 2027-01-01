/**
 * Hermes-style model configuration & discovery panel, thinking-level submenu expansion,
 * revert anti-deadlock guard, and model catalog injection. Sandboxed preloads require Electron only.
 */
import { ipcRenderer, webFrame } from 'electron';

interface HermesModelSummary {
  name: string;
  displayName?: string;
  baseDisplayName?: string;
  scopeKey?: string;
  modelKey?: string;
  provider: string;
  apiFormat?: string;
  apiMode?: string;
  apiUrl: string;
  externalModelName: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  reasoningEffort?: string;
  thinkingLevels?: string[];
  thinkingLevelVariant?: string;
  thinkingLevel?: number;
  supportsThinking?: boolean;
  supportsVision?: boolean;
  hasApiKey?: boolean;
  nativeRoles?: string[];
  source?: string;
  nativeCatalogId?: string;
  nativeModelId?: string;
  nativePickerAvailable?: boolean;
  nativeContextWindow?: number;
  nativeMaxOutputTokens?: number;
  nativeModelExperiments?: Record<string, unknown>;
  enabled?: boolean;
}

interface SlotUsageSummary {
  used: number;
  capacity: number;
  remaining: number;
  activeVariants: number;
}

interface LiveRefreshUiResult {
  attempted?: boolean;
  refreshed?: boolean;
  lsRefreshed?: boolean;
  uiRefreshed?: boolean;
  uiMethod?: string;
  reason?: string;
}

interface HermesStatusResult {
  success: boolean;
  error?: string;
  yamlPath?: string;
  envPath?: string;
  yamlExists?: boolean;
  envExists?: boolean;
  models?: HermesModelSummary[];
  warnings?: string[];
  slotUsage?: SlotUsageSummary;
  liveRefresh?: LiveRefreshUiResult;
}

interface EffortRoutePreviewUi {
  requested: string;
  effective?: string;
  redirected: boolean;
  stripped: boolean;
  adaptiveOnly?: boolean;
  source: 'passthrough' | 'static' | 'runtime';
  badgeText?: string;
  reason?: string;
}

interface SelectedModelUi {
  modelKey: string;
  externalModelName: string;
  displayName: string;
  defaultDisplayName?: string;
  hasCustomDisplayName?: boolean;
  contextWindow?: number;
  maxOutputTokens?: number;
  supportsThinking: boolean;
  supportsVision: boolean;
  thinkingMode: 'multi' | 'fixed' | 'off';
  thinkingLevels: string[];
  fixedEffort?: string;
  variantCount: number;
  nativeRoles?: string[];
  effortRoutes?: Record<string, EffortRoutePreviewUi>;
}

interface DiscoveredModelUi {
  id: string;
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  supportsThinking: boolean;
  supportsVision: boolean;
  isChatModel: boolean;
  source: 'live' | 'static-fallback';
}

interface ProviderUiState {
  scopeKey: string;
  providerId: string;
  name: string;
  description: string;
  apiMode: string;
  baseUrl: string;
  defaultBaseUrl: string;
  isBaseUrlOverridden: boolean;
  keyEnv: string;
  keyRequired: boolean;
  hasApiKey: boolean;
  maskedKey: string;
  configured: boolean;
  isCustom: boolean;
  enabled: boolean;
  selectedModels: SelectedModelUi[];
  cachedModels?: DiscoveredModelUi[];
  cachedFetchedAt?: number;
  cachedUsedFallback?: boolean;
}

interface DiscoveryResponse {
  success: boolean;
  scopeKey?: string;
  models?: DiscoveredModelUi[];
  usedFallback?: boolean;
  fromCache?: boolean;
  error?: string;
  providers?: ProviderUiState[];
}

interface ProvidersResponse {
  success: boolean;
  error?: string;
  providers?: ProviderUiState[];
  status?: HermesStatusResult;
  provider?: ProviderUiState;
  liveRefresh?: LiveRefreshUiResult;
}

const EFFORT_LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra',
  max: 'Max',
};

const ALL_THINKING_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const ALL_NATIVE_ROLES: Array<['orchestrator' | 'executor', string]> = [
  ['orchestrator', 'Orchestrator'],
  ['executor', 'Executor'],
];
const API_MODE_OPTIONS: Array<[string, string]> = [
  ['chat_completions', 'OpenAI 兼容 (/v1/chat/completions)'],
  ['codex_responses', 'OpenAI Responses (/v1/responses)'],
  ['anthropic_messages', 'Anthropic Messages (/v1/messages)'],
  ['gemini_native', 'Google Gemini 原生协议'],
];

const hermesAPI = {
  getCustomModels: (): Promise<HermesModelSummary[]> => ipcRenderer.invoke('storage:get-custom-models'),
  getStatus: (): Promise<HermesStatusResult> => ipcRenderer.invoke('hermes:get-status'),
  reloadModels: (): Promise<HermesStatusResult> => ipcRenderer.invoke('hermes:reload-models'),
  openConfigFile: (target: 'yaml' | 'env'): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('hermes:open-config-file', target),
  getProviders: (): Promise<ProvidersResponse> => ipcRenderer.invoke('hermes:get-providers'),
  saveProviderCredentials: (payload: Record<string, unknown>): Promise<ProvidersResponse> =>
    ipcRenderer.invoke('hermes:save-provider-credentials', payload),
  saveCustomProvider: (payload: Record<string, unknown>): Promise<ProvidersResponse> =>
    ipcRenderer.invoke('hermes:save-custom-provider', payload),
  deleteCustomProvider: (scopeKey: string): Promise<ProvidersResponse> =>
    ipcRenderer.invoke('hermes:delete-custom-provider', scopeKey),
  discoverModels: (payload: Record<string, unknown>): Promise<DiscoveryResponse> =>
    ipcRenderer.invoke('hermes:discover-models', payload),
  toggleModel: (payload: Record<string, unknown>): Promise<ProvidersResponse> =>
    ipcRenderer.invoke('hermes:toggle-model', payload),
  batchToggleModels: (payload: Record<string, unknown>): Promise<ProvidersResponse> =>
    ipcRenderer.invoke('hermes:batch-toggle-models', payload),
  updateModelThinking: (payload: Record<string, unknown>): Promise<ProvidersResponse> =>
    ipcRenderer.invoke('hermes:update-model-thinking', payload),
};

const MENDEL_POLLER_CAPTURE_SCRIPT = `(function () {
  try {
    if (window.__agMendelPollerInstalled) return;
    window.__agMendelPollerInstalled = true;
    var pollers = [];
    window.__agMendelPollers = pollers;
    var origSetInterval = window.setInterval;
    var origClearInterval = window.clearInterval;
    var origSetTimeout = window.setTimeout;
    var origClearTimeout = window.clearTimeout;
    var restored = false;
    var restoreTimers = function () {
      if (restored) return;
      restored = true;
      try {
        if (window.setInterval === wrappedSetInterval) window.setInterval = origSetInterval;
        if (window.clearInterval === wrappedClearInterval) window.clearInterval = origClearInterval;
      } catch (_e) {}
    };
    var wrappedSetInterval = function (fn, delay) {
      var id = origSetInterval.apply(window, arguments);
      try {
        if (Number(delay) === 300000 && typeof fn === 'function') {
          var src = Function.prototype.toString.call(fn);
          if (src.indexOf('visibilityState') === -1) {
            pollers.push({ id: id, fn: fn });
          }
        }
      } catch (_e) {}
      return id;
    };
    var wrappedClearInterval = function (id) {
      try {
        for (var i = pollers.length - 1; i >= 0; i--) {
          if (pollers[i].id === id) pollers.splice(i, 1);
        }
      } catch (_e) {}
      return origClearInterval.apply(window, arguments);
    };
    window.setInterval = wrappedSetInterval;
    window.clearInterval = wrappedClearInterval;
    var restoreTimer = origSetTimeout.call(window, restoreTimers, 30000);
    window.__agMendelPollerCleanup = function () {
      try {
        origClearTimeout.call(window, restoreTimer);
      } catch (_e) {}
      restoreTimers();
      pollers.length = 0;
    };

    if (typeof window.WebSocket === 'function' && !window.__agMendelWsPatched) {
      window.__agMendelWsPatched = true;
      var OrigWS = window.WebSocket;
      var DEFAULT_ORCH_ROLES = {
        orchestrators: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon', 'claude-opus-5-5'],
        executors: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon', 'claude-sonnet-5-5']
      };
      var EXTRA_ORCH_ROLES = {
        orchestrators: [
          'gemini-4-hydrogen',
          'gemini-4-hydrogen-tiered',
          'claude-sonnet-5-5',
          'gemini-helium',
          'gemini-helium-tiered'
        ],
        executors: ['gemini-4-carbon', 'claude-opus-5-5', 'gemini-4-hydrogen-tiered', 'gemini-helium-tiered']
      };
      var isLoopbackConnectWs = function (rawUrl) {
        try {
          var str =
            typeof rawUrl === 'string'
              ? rawUrl
              : rawUrl && typeof rawUrl.href === 'string'
                ? rawUrl.href
                : String(rawUrl || '');
          var UrlCtor = window.URL || (typeof URL === 'function' ? URL : null);
          if (UrlCtor) {
            var u = new UrlCtor(str);
            return (
              (u.protocol === 'ws:' || u.protocol === 'wss:') &&
              (u.hostname === '127.0.0.1' ||
                u.hostname === 'localhost' ||
                u.hostname === '::1' ||
                u.hostname === '[::1]') &&
              u.pathname === '/connect-websocket'
            );
          }
          return /^wss?:\\/\\/(?:127\\.0\\.0\\.1|localhost|\\[::1\\])(?::\\d+)?\\/connect-websocket(?:[?#]|$)/i.test(
            str
          );
        } catch (_e) {
          return false;
        }
      };
      var mergeRolesJson = function (rawStr) {
        var parsed = null;
        if (typeof rawStr === 'string' && rawStr.trim()) {
          try {
            var obj = JSON.parse(rawStr);
            if (obj && typeof obj === 'object' && Array.isArray(obj.orchestrators) && Array.isArray(obj.executors)) {
              parsed = obj;
            }
          } catch (_e) {}
        }
        var base = parsed || {
          orchestrators: DEFAULT_ORCH_ROLES.orchestrators.slice(),
          executors: DEFAULT_ORCH_ROLES.executors.slice()
        };
        var active = window.__agCustomOrchestratorRoles;
        var hasActive = Boolean(
          active && Array.isArray(active.orchestrators) && Array.isArray(active.executors)
        );
        var mergeList = function (existing, extras, customs) {
          var out = [];
          var seen = Object.create(null);
          var append = function (list, skipCustomPrefix) {
            if (!Array.isArray(list)) return;
            for (var i = 0; i < list.length; i++) {
              var id = list[i];
              if (typeof id !== 'string' || !id) continue;
              if (skipCustomPrefix && id.indexOf('custom-') === 0) continue;
              if (!seen[id]) {
                seen[id] = true;
                out.push(id);
              }
            }
          };
          append(existing, hasActive);
          append(extras, false);
          if (hasActive) append(customs, false);
          return out;
        };
        var nextObj = {};
        for (var k in base) {
          if (Object.prototype.hasOwnProperty.call(base, k)) nextObj[k] = base[k];
        }
        nextObj.orchestrators = mergeList(
          base.orchestrators,
          EXTRA_ORCH_ROLES.orchestrators,
          hasActive ? active.orchestrators : null
        );
        nextObj.executors = mergeList(
          base.executors,
          EXTRA_ORCH_ROLES.executors,
          hasActive ? active.executors : null
        );
        return JSON.stringify(nextObj);
      };
      var patchMendelPayload = function (payloadObj) {
        if (!payloadObj || typeof payloadObj !== 'object' || Array.isArray(payloadObj)) return payloadObj;
        var cfgKey =
          payloadObj.experiment_config && !payloadObj.experimentConfig ? 'experiment_config' : 'experimentConfig';
        if (
          !payloadObj[cfgKey] ||
          typeof payloadObj[cfgKey] !== 'object' ||
          Array.isArray(payloadObj[cfgKey])
        ) {
          payloadObj[cfgKey] = {};
        }
        var cfg = payloadObj[cfgKey];
        if (!Array.isArray(cfg.experiments)) {
          cfg.experiments = [];
        }
        var exps = cfg.experiments;
        var keyField = exps.some(function (e) {
          return e && typeof e === 'object' && 'key_string' in e && !('keyString' in e);
        })
          ? 'key_string'
          : 'keyString';
        var selEntry = null;
        var rolesEntry = null;
        var i18nEntry = null;
        for (var i = 0; i < exps.length; i++) {
          var entry = exps[i];
          if (!entry || typeof entry !== 'object') continue;
          var name = typeof entry.keyString === 'string' ? entry.keyString : entry.key_string;
          if (name === 'enable-orchestrator-model-selection') {
            selEntry = entry;
          } else if (name === 'orchestrator-model-roles') {
            rolesEntry = entry;
          } else if (name === 'enable-i18n') {
            i18nEntry = entry;
          }
        }
        if (selEntry) {
          selEntry.disabled = false;
        } else {
          var selNew = { disabled: false };
          selNew[keyField] = 'enable-orchestrator-model-selection';
          exps.push(selNew);
        }
        if (i18nEntry) {
          i18nEntry.disabled = false;
        } else {
          var i18nNew = { disabled: false };
          i18nNew[keyField] = 'enable-i18n';
          exps.push(i18nNew);
        }
        var mergedRoles = mergeRolesJson(
          rolesEntry && typeof rolesEntry.string === 'string' ? rolesEntry.string : ''
        );
        if (rolesEntry) {
          rolesEntry.disabled = false;
          rolesEntry.string = mergedRoles;
        } else {
          var rolesNew = { disabled: false, string: mergedRoles };
          rolesNew[keyField] = 'orchestrator-model-roles';
          exps.push(rolesNew);
        }
        return payloadObj;
      };
      var makeSyntheticMessageEvent = function (origEv, nextData) {
        var MsgEvt = window.MessageEvent || (typeof MessageEvent === 'function' ? MessageEvent : null);
        if (MsgEvt) {
          try {
            return new MsgEvt('message', {
              data: nextData,
              origin: (origEv && origEv.origin) || '',
              lastEventId: (origEv && origEv.lastEventId) || ''
            });
          } catch (_e) {}
        }
        return {
          type: 'message',
          data: nextData,
          origin: (origEv && origEv.origin) || '',
          lastEventId: (origEv && origEv.lastEventId) || '',
          target: origEv && origEv.target,
          currentTarget: origEv && origEv.currentTarget
        };
      };
      var attachMendelWsInterceptor = function (ws) {
        var origSend = typeof ws.send === 'function' ? ws.send : null;
        if (!origSend) return;
        var pending = new Map();
        var eventResults = typeof WeakMap === 'function' ? new WeakMap() : null;
        if (typeof ws.addEventListener === 'function') {
          try {
            ws.addEventListener('close', function () {
              pending.clear();
            });
          } catch (_e) {}
        }
        ws.send = function (data) {
          try {
            if (typeof data === 'string' && data.indexOf('GetMendelFlags') !== -1) {
              var frame = JSON.parse(data);
              if (
                frame &&
                frame.type === 'start' &&
                typeof frame.streamId === 'string' &&
                typeof frame.procedure === 'string' &&
                /(?:\\/|\\.)LanguageServerService\\/GetMendelFlags$/.test(frame.procedure)
              ) {
                pending.set(frame.streamId, { seenData: false });
              }
            }
          } catch (_e) {}
          return origSend.apply(this, arguments);
        };
        var resolveEvents = function (ev) {
          if (!ev || typeof ev.data !== 'string') return null;
          if (eventResults && typeof ev === 'object' && eventResults.has(ev)) {
            return eventResults.get(ev);
          }
          if (pending.size === 0) return null;
          var out = null;
          try {
            var msg = JSON.parse(ev.data);
            if (msg && typeof msg.streamId === 'string' && pending.has(msg.streamId)) {
              var state = pending.get(msg.streamId);
              if (msg.type === 'data') {
                state.seenData = true;
                if (!msg.payload || typeof msg.payload !== 'object' || Array.isArray(msg.payload)) {
                  msg.payload = {};
                }
                patchMendelPayload(msg.payload);
                out = [makeSyntheticMessageEvent(ev, JSON.stringify(msg))];
              } else if (msg.type === 'end') {
                pending.delete(msg.streamId);
                if (
                  !state.seenData &&
                  !msg.error &&
                  !(typeof msg.statusCode === 'number' && msg.statusCode >= 400)
                ) {
                  var synthPayload = {};
                  patchMendelPayload(synthPayload);
                  var synthFrame = { streamId: msg.streamId, type: 'data', payload: synthPayload };
                  out = [makeSyntheticMessageEvent(ev, JSON.stringify(synthFrame)), ev];
                }
              }
            }
          } catch (_e) {
            out = null;
          }
          if (eventResults && typeof ev === 'object') {
            eventResults.set(ev, out);
          }
          return out;
        };
        var wrapMessageHandler = function (fn) {
          return function (ev) {
            var events =
              pending.size > 0 || (eventResults && ev && typeof ev === 'object' && eventResults.has(ev))
                ? resolveEvents(ev)
                : null;
            if (!events) return fn.call(this, ev);
            for (var i = 0; i < events.length; i++) {
              fn.call(this, events[i]);
            }
          };
        };
        var protoDesc = null;
        var proto = typeof Object.getPrototypeOf === 'function' ? Object.getPrototypeOf(ws) : null;
        while (proto && !protoDesc) {
          protoDesc = Object.getOwnPropertyDescriptor(proto, 'onmessage') || null;
          proto = Object.getPrototypeOf(proto);
        }
        if (protoDesc && typeof protoDesc.set === 'function') {
          var userOnMessage = null;
          Object.defineProperty(ws, 'onmessage', {
            configurable: true,
            enumerable: true,
            get: function () {
              return userOnMessage;
            },
            set: function (fn) {
              userOnMessage = typeof fn === 'function' ? fn : null;
              protoDesc.set.call(ws, userOnMessage ? wrapMessageHandler(userOnMessage) : null);
            }
          });
        } else {
          var wrappedOnMessage = null;
          Object.defineProperty(ws, 'onmessage', {
            configurable: true,
            enumerable: true,
            get: function () {
              return wrappedOnMessage;
            },
            set: function (fn) {
              wrappedOnMessage = typeof fn === 'function' ? wrapMessageHandler(fn) : null;
            }
          });
        }
        if (typeof ws.addEventListener === 'function' && typeof ws.removeEventListener === 'function') {
          var origAdd = ws.addEventListener;
          var origRemove = ws.removeEventListener;
          var listenerMap = typeof WeakMap === 'function' ? new WeakMap() : null;
          var wrapEventListener = function (listener) {
            if (typeof listener === 'function') return wrapMessageHandler(listener);
            if (listener && typeof listener === 'object' && typeof listener.handleEvent === 'function') {
              return wrapMessageHandler(function (ev) {
                return listener.handleEvent(ev);
              });
            }
            return listener;
          };
          ws.addEventListener = function (type, listener) {
            if (
              type === 'message' &&
              listener &&
              (typeof listener === 'function' ||
                (typeof listener === 'object' && typeof listener.handleEvent === 'function'))
            ) {
              var wrapped = listenerMap && listenerMap.get(listener);
              if (!wrapped) {
                wrapped = wrapEventListener(listener);
                if (listenerMap) listenerMap.set(listener, wrapped);
              }
              var args = Array.prototype.slice.call(arguments);
              args[1] = wrapped;
              return origAdd.apply(this, args);
            }
            return origAdd.apply(this, arguments);
          };
          ws.removeEventListener = function (type, listener) {
            if (type === 'message' && listener && listenerMap && listenerMap.has(listener)) {
              var args = Array.prototype.slice.call(arguments);
              args[1] = listenerMap.get(listener);
              return origRemove.apply(this, args);
            }
            return origRemove.apply(this, arguments);
          };
        }
      };
      var WrappedWS = function WebSocket(url, protocols) {
        var ws = arguments.length > 1 ? new OrigWS(url, protocols) : new OrigWS(url);
        if (isLoopbackConnectWs(url)) {
          attachMendelWsInterceptor(ws);
        }
        return ws;
      };
      WrappedWS.prototype = OrigWS.prototype;
      try {
        WrappedWS.CONNECTING = OrigWS.CONNECTING;
        WrappedWS.OPEN = OrigWS.OPEN;
        WrappedWS.CLOSING = OrigWS.CLOSING;
        WrappedWS.CLOSED = OrigWS.CLOSED;
        if (typeof Object.setPrototypeOf === 'function') {
          Object.setPrototypeOf(WrappedWS, OrigWS);
        }
      } catch (_e) {}
      window.WebSocket = WrappedWS;
    }
    if (
      typeof window.fetch === 'function' &&
      typeof window.Response === 'function' &&
      typeof window.Headers === 'function' &&
      !window.__agZhCnFetchPatched
    ) {
      window.__agZhCnFetchPatched = true;
      var origFetch = window.fetch;
      var zhCnExactMap = {
        'Loading PDF viewer': '正在加载 PDF 查看器',
        'Unable to load PDF viewer.': '无法加载 PDF 查看器。',
        'Got it': '知道了',
        'Enjoy the reset!': '尽情享受本次额度重置！',
        'Happy holidays.': '节日快乐。',
        'Enjoy the reset! Happy holidays.': '尽情享受本次额度重置！节日快乐。',
        'Hide holiday hat': '隐藏节日帽',
        'Holiday gift': '节日礼遇',
        'Holiday reset gift': '节日重置礼遇',
        'A holiday reset, on us': '为您送上节日额度重置礼遇',
        'Your Gemini usage limits have been reset!': '您的 Gemini 用量限额已重置！'
      };
      var zhCnIdOverrides = {
        '5696981899281314975': 'None',
        '8994862757688248838': 'Low',
        '8203512856594066487': 'Medium',
        '7804136739694774178': 'High',
        '8565715711921200468': 'Extra',
        '6677704110634258611': 'Extra High',
        '568011029262335217': 'Max',
        '6538099442894763933': 'Beta'
      };
      var patchZhCnText = function (text, key) {
        if (key && Object.prototype.hasOwnProperty.call(zhCnIdOverrides, key)) return zhCnIdOverrides[key];
        if (typeof text !== 'string' || !text) return text;
        if (zhCnExactMap[text]) return zhCnExactMap[text];
        var out = text;
        if (out.indexOf('编排器') !== -1) {
          out = out.replace(/编排器(?=[\\u4e00-\\u9fff])/g, 'Orchestrator ').replace(/编排器/g, 'Orchestrator');
        }
        if (out.indexOf('执行器') !== -1) {
          out = out
            .replace(/([\\u4e00-\\u9fff])执行器(?=[\\u4e00-\\u9fff])/g, '$1 Executor ')
            .replace(/([\\u4e00-\\u9fff])执行器/g, '$1 Executor')
            .replace(/执行器(?=[\\u4e00-\\u9fff])/g, 'Executor ')
            .replace(/执行器/g, 'Executor');
        }
        return out;
      };
      var isZhCnCatalogUrl = function (input) {
        try {
          var raw =
            typeof input === 'string'
              ? input
              : input && typeof input.href === 'string'
                ? input.href
                : input && typeof input.url === 'string'
                  ? input.url
                  : String(input || '');
          if (!raw) return false;
          var base = (window.location && window.location.href) || 'http://127.0.0.1/';
          var UrlCtor = window.URL || (typeof URL === 'function' ? URL : null);
          if (UrlCtor) {
            var u = new UrlCtor(raw, base);
            if (
              u.hostname !== '127.0.0.1' &&
              u.hostname !== 'localhost' &&
              u.hostname !== '::1' &&
              u.hostname !== '[::1]'
            ) {
              return false;
            }
            return (u.pathname || '').toLowerCase().slice(-16) === '/i18n/zh-cn.json';
          }
          return raw.split('?')[0].toLowerCase().slice(-16) === '/i18n/zh-cn.json';
        } catch (_e) {
          return false;
        }
      };
      window.fetch = function (input, init) {
        var args = arguments;
        var p = origFetch.apply(this, args);
        if (!isZhCnCatalogUrl(input)) return p;
        return Promise.resolve(p).then(function (res) {
          if (!res || !res.ok || typeof res.clone !== 'function') return res;
          return res.clone().json().then(
            function (data) {
              if (!data || typeof data !== 'object' || Array.isArray(data)) return res;
              var changed = false;
              for (var k in data) {
                if (!Object.prototype.hasOwnProperty.call(data, k)) continue;
                var entry = data[k];
                if (typeof entry === 'string') {
                  var nextStr = patchZhCnText(entry, k);
                  if (nextStr !== entry) {
                    data[k] = nextStr;
                    changed = true;
                  }
                } else if (entry && typeof entry === 'object' && typeof entry.message === 'string') {
                  var nextMsg = patchZhCnText(entry.message, k);
                  if (nextMsg !== entry.message) {
                    entry.message = nextMsg;
                    changed = true;
                  }
                }
              }
              if (!changed) return res;
              var headers = new window.Headers(res.headers || {});
              headers.delete('content-length');
              headers.delete('content-encoding');
              headers.set('content-type', 'application/json; charset=utf-8');
              return new window.Response(JSON.stringify(data), {
                status: res.status,
                statusText: res.statusText,
                headers: headers
              });
            },
            function () {
              return res;
            }
          );
        });
      };
    }
  } catch (_e) {}
})();`;

function isLoopbackHubLocation(): boolean {
  try {
    if (typeof window === 'undefined' || !window.location) return false;
    const href = typeof window.location.href === 'string' ? window.location.href : '';
    if (href) {
      const parsed = new URL(href);
      return (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
      );
    }
    const proto = typeof window.location.protocol === 'string' ? window.location.protocol : '';
    const host = typeof window.location.hostname === 'string' ? window.location.hostname : '';
    return (proto === 'http:' || proto === 'https:') && (host === '127.0.0.1' || host === 'localhost');
  } catch {
    return false;
  }
}

function installMendelPollerCapture(): void {
  try {
    if (!isLoopbackHubLocation()) return;
    const frame = webFrame as unknown as { executeJavaScript?: (code: string) => Promise<unknown> } | undefined;
    if (typeof frame?.executeJavaScript !== 'function') return;
    void Promise.resolve(frame.executeJavaScript(MENDEL_POLLER_CAPTURE_SCRIPT)).catch(() => undefined);
  } catch {
    /* ignore */
  }
}

installMendelPollerCapture();

window.addEventListener('DOMContentLoaded', () => {
  let renderVersion = 0;
  let pendingDeleteScope: string | null = null;
  let pendingDeleteTimer: ReturnType<typeof setTimeout> | undefined;
  let statusToastTimer: ReturnType<typeof setTimeout> | undefined;
  let providersSupported = true;
  let lastStatus: HermesStatusResult | undefined;
  let providerList: ProviderUiState[] = [];
  let providerSearchQuery = '';
  let showCustomForm = false;
  const expandedProviders = new Set<string>();
  const discoveryByScope = new Map<string, DiscoveryResponse>();
  const autoDiscoveredScopes = new Set<string>();
  const discoveringScopes = new Set<string>();
  const pendingToggleQueues = new Map<
    string,
    {
      isCustom: boolean;
      items: Map<string, Record<string, unknown>>;
      timer?: ReturnType<typeof setTimeout>;
    }
  >();

  function syncGlobalCounts(): void {
    const summaryPill = document.getElementById('agy-summary-pill');
    if (summaryPill) {
      const nodeCount = providerList.length;
      const selectedCount = providerList.reduce((acc, p) => acc + p.selectedModels.length, 0);
      summaryPill.textContent = `${nodeCount} 节点 · ${selectedCount} 模型`;
    }
    for (const p of providerList) {
      const card = document.querySelector<HTMLElement>(`[data-provider-card="${CSS.escape(p.scopeKey)}"]`);
      if (!card) continue;
      const badge = card.querySelector<HTMLElement>('.agy-badge-blue');
      if (p.selectedModels.length > 0) {
        if (badge) {
          badge.textContent = `已选 ${p.selectedModels.length}`;
        } else {
          const left = card.querySelector('.agy-provider-head .agy-inline');
          left?.append(element('span', 'agy-badge agy-badge-blue', `已选 ${p.selectedModels.length}`));
        }
      } else {
        badge?.remove();
      }
    }
  }

  function applyOptimisticSelection(p: ProviderUiState, m: DiscoveredModelUi, enabled: boolean): void {
    if (enabled) {
      if (!p.selectedModels.some((s) => s.modelKey === m.id)) {
        const autoAlias = (m.displayName || '').trim();
        p.selectedModels.push({
          modelKey: m.id,
          externalModelName: m.id,
          displayName: autoAlias && autoAlias.toLowerCase() !== m.id.toLowerCase() ? autoAlias : m.id,
          contextWindow: m.contextWindow,
          maxOutputTokens: m.maxOutputTokens,
          supportsThinking: true,
          supportsVision: Boolean(m.supportsVision),
          thinkingMode: 'multi',
          thinkingLevels: [...ALL_THINKING_LEVELS],
          variantCount: ALL_THINKING_LEVELS.length,
          nativeRoles: ['orchestrator', 'executor'],
        });
      }
    } else {
      p.selectedModels = p.selectedModels.filter((s) => s.modelKey !== m.id);
    }
    syncGlobalCounts();
  }

  async function flushPendingToggles(scopeKey: string, statusEl: HTMLElement | null, toastMsg?: string): Promise<void> {
    const queue = pendingToggleQueues.get(scopeKey);
    if (!queue) return;
    if (queue.timer) {
      clearTimeout(queue.timer);
      queue.timer = undefined;
    }
    const items = [...queue.items.values()];
    pendingToggleQueues.delete(scopeKey);
    if (!items.length) return;
    try {
      const res = await hermesAPI.batchToggleModels({
        scopeKey,
        isCustom: queue.isCustom,
        items,
      });
      if (!res.success) {
        setStatus(statusEl, res.error || '保存模型选择失败', true);
        await renderHermesPanel(true);
        return;
      }
      if (res.providers) providerList = res.providers;
      if (res.status) lastStatus = res.status;
      triggerNativeModelRefresh(res.liveRefresh);
      syncGlobalCounts();
      if (toastMsg) {
        setStatus(statusEl, formatStatusWithSync(toastMsg, res.liveRefresh));
      }
    } catch (err) {
      setStatus(statusEl, err instanceof Error ? err.message : String(err), true);
      await renderHermesPanel(true);
    }
  }

  function queueModelToggle(
    p: ProviderUiState,
    m: DiscoveredModelUi,
    enabled: boolean,
    statusEl: HTMLElement | null,
  ): void {
    const existing = p.selectedModels.find((s) => s.modelKey === m.id);
    const mergedRoles = enabled
      ? Array.from(new Set([...(existing?.nativeRoles || []), 'orchestrator', 'executor']))
      : undefined;
    const autoAlias = (m.displayName || '').trim();
    const itemPayload: Record<string, unknown> = {
      modelId: m.id,
      enabled,
      ...(enabled
        ? {
            ...(autoAlias && autoAlias.toLowerCase() !== m.id.toLowerCase() ? { displayName: autoAlias } : {}),
            ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
            ...(m.maxOutputTokens ? { maxOutputTokens: m.maxOutputTokens } : {}),
            ...(m.supportsVision !== undefined ? { supportsVision: m.supportsVision } : {}),
            supportsThinking: true,
            thinkingLevels: [...ALL_THINKING_LEVELS],
            nativeRoles: mergedRoles,
          }
        : {}),
    };
    let queue = pendingToggleQueues.get(p.scopeKey);
    if (!queue) {
      queue = { isCustom: p.isCustom, items: new Map() };
      pendingToggleQueues.set(p.scopeKey, queue);
    }
    queue.items.set(m.id, itemPayload);
    if (queue.timer) clearTimeout(queue.timer);
    queue.timer = setTimeout(() => {
      void flushPendingToggles(p.scopeKey, statusEl);
    }, 250);
  }

  async function syncDiscoveredAliases(
    p: ProviderUiState,
    models: DiscoveredModelUi[] | undefined,
  ): Promise<boolean> {
    if (!models?.length || !p.selectedModels.length) return false;
    const byId = new Map(models.map((m) => [m.id, m]));
    const updates: Array<Record<string, unknown>> = [];
    for (const sel of p.selectedModels) {
      if (sel.hasCustomDisplayName) continue;
      const found = byId.get(sel.modelKey);
      const autoAlias = (found?.displayName || '').trim();
      if (autoAlias && autoAlias.toLowerCase() !== sel.modelKey.toLowerCase()) {
        updates.push({
          modelId: sel.modelKey,
          enabled: true,
          displayName: autoAlias,
          ...(found?.contextWindow ? { contextWindow: found.contextWindow } : {}),
          ...(found?.maxOutputTokens ? { maxOutputTokens: found.maxOutputTokens } : {}),
        });
      }
    }
    if (!updates.length) return false;
    try {
      const res = await hermesAPI.batchToggleModels({
        scopeKey: p.scopeKey,
        isCustom: p.isCustom,
        items: updates,
      });
      if (res.success) {
        if (res.providers) providerList = res.providers;
        if (res.status) lastStatus = res.status;
        triggerNativeModelRefresh(res.liveRefresh);
        return true;
      }
    } catch {
      /* ignore silent alias sync error */
    }
    return false;
  }

  async function autoDiscoverNode(p: ProviderUiState, force = false): Promise<void> {
    if (!providersSupported) return;
    if (!p.baseUrl?.trim()) return;
    if (p.keyRequired && !p.hasApiKey) return;
    if (discoveringScopes.has(p.scopeKey)) return;
    if (!force && autoDiscoveredScopes.has(p.scopeKey)) return;
    autoDiscoveredScopes.add(p.scopeKey);
    discoveringScopes.add(p.scopeKey);
    try {
      const discovery = await hermesAPI.discoverModels({
        scopeKey: p.scopeKey,
        isCustom: p.isCustom,
        baseUrl: p.baseUrl,
        ...(p.isCustom ? { apiMode: p.apiMode } : {}),
        forceRefresh: force,
      });
      if (discovery?.success) {
        discoveryByScope.set(p.scopeKey, discovery);
        if (discovery.providers) providerList = discovery.providers;
        const latestNode = providerList.find((item) => item.scopeKey === p.scopeKey) || p;
        await syncDiscoveredAliases(latestNode, discovery.models);
        updatePanelVisuals();
      }
    } catch {
      /* background auto-discovery fails silently; manual button shows errors */
    } finally {
      discoveringScopes.delete(p.scopeKey);
    }
  }

  function autoDiscoverConfiguredProviders(force = false): void {
    if (!providersSupported) return;
    if (force) autoDiscoveredScopes.clear();
    for (const p of providerList) {
      if ((p.hasApiKey || !p.keyRequired) && p.baseUrl?.trim()) {
        void autoDiscoverNode(p, force);
      }
    }
  }
  const providerModelFilter = new Map<string, string>();
  const providerChatOnlyFilter = new Map<string, boolean>();
  const customModelsCache: { models: HermesModelSummary[]; ts: number } = { models: [], ts: 0 };

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function setStatus(target: HTMLElement | null, text: string, error = false): void {
    if (!target) return;
    if (statusToastTimer) {
      clearTimeout(statusToastTimer);
      statusToastTimer = undefined;
    }
    const clean = (text || '').trim();
    if (!clean) {
      target.textContent = '';
      target.className = 'agy-toast';
      return;
    }
    target.textContent = clean;
    target.className = `agy-toast agy-visible${error ? ' agy-error' : ''}`;
    if (!error) {
      statusToastTimer = setTimeout(() => {
        if (target.textContent === clean) {
          target.classList.remove('agy-visible');
        }
        statusToastTimer = undefined;
      }, 3000);
    }
  }

  function button(
    label: string,
    action: () => void | Promise<void>,
    status?: HTMLElement | null,
    primary = false,
  ): HTMLButtonElement {
    const node = element('button', `agy-btn${primary ? ' agy-primary' : ''}`, label);
    node.type = 'button';
    node.addEventListener('click', async () => {
      if (node.disabled) return;
      node.disabled = true;
      try {
        await action();
      } catch (error) {
        const target = status || document.getElementById('agy-main-status');
        setStatus(target, error instanceof Error ? error.message : String(error), true);
      } finally {
        node.disabled = false;
      }
    });
    return node;
  }

  function triggerNativeModelRefresh(liveRefresh?: LiveRefreshUiResult): void {
    customModelsCache.ts = 0;
    if (liveRefresh?.refreshed) return;
    const scope = document.getElementById('agy-custom-models-section')?.parentElement || document;
    const refresh = findRefreshButton(scope);
    refresh?.click();
  }

  function formatStatusWithSync(message: string, liveRefresh?: LiveRefreshUiResult): string {
    if (!liveRefresh?.attempted) return message;
    const base = message.replace(/[。.]$/, '');
    if (liveRefresh.refreshed) return `${base}（已实时生效）。`;
    if (liveRefresh.lsRefreshed) return `${base}（后端已更新，若下拉框未变化可稍候或重启 Antigravity）。`;
    return `${base}（已保存配置，若未即时生效可重启 Antigravity）。`;
  }

  function installStyles(): void {
    if (document.getElementById('agy-manager-style')) return;
    const style = element('style');
    style.id = 'agy-manager-style';
    style.textContent = `
      #agy-custom-models-section {
        --agy-bg: #111114;
        --agy-bg-elevated: rgba(255, 255, 255, 0.045);
        --agy-bg-subtle: rgba(255, 255, 255, 0.025);
        --agy-bg-hover: rgba(255, 255, 255, 0.07);
        --agy-border: rgba(255, 255, 255, 0.08);
        --agy-border-strong: rgba(255, 255, 255, 0.16);
        --agy-text: var(--foreground, #f4f4f5);
        --agy-text-muted: rgba(244, 244, 245, 0.56);
        --agy-text-faint: rgba(244, 244, 245, 0.36);
        --agy-accent: #3b82f6;
        --agy-accent-hover: #2563eb;
        --agy-accent-soft: rgba(59, 130, 246, 0.14);
        --agy-accent-text: #60a5fa;
        --agy-success: #22c55e;
        --agy-success-soft: rgba(34, 197, 94, 0.12);
        --agy-warning: #f59e0b;
        --agy-warning-soft: rgba(245, 158, 11, 0.14);
        --agy-danger: #ef4444;
        --agy-danger-soft: rgba(239, 68, 68, 0.12);
        --agy-radius: 14px;
        --agy-radius-md: 10px;
        --agy-radius-sm: 7px;
        position: relative;
        font: 13px/1.5 var(--font-sans, "Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
        color: var(--agy-text);
        box-sizing: border-box;
        margin: 20px 0;
        padding: 18px 20px 14px;
        border: 1px solid var(--agy-border);
        border-radius: var(--agy-radius);
        background: linear-gradient(180deg, rgba(255, 255, 255, 0.028) 0%, rgba(17, 17, 20, 0.98) 100%);
        box-shadow: 0 8px 32px -12px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.04);
        min-width: 0;
      }
      #agy-custom-models-section *,
      #agy-custom-models-section *::before,
      #agy-custom-models-section *::after {
        box-sizing: border-box;
      }
      #agy-custom-models-section h2 {
        font-size: 16px;
        letter-spacing: -0.01em;
        margin: 0;
        color: var(--agy-text);
        font-weight: 650;
        line-height: 1.3;
      }
      .agy-toolbar, .agy-actions, .agy-row, .agy-inline {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }
      .agy-toolbar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-wrap: nowrap;
        gap: 10px;
        margin-bottom: 14px;
        min-width: 0;
      }
      .agy-brand {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1 1 auto;
        overflow: hidden;
      }
      .agy-brand h2 {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .agy-header-actions {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-wrap: nowrap;
        flex-shrink: 0;
      }
      .agy-ghost-btn {
        appearance: none;
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        color: var(--agy-text-muted);
        background: transparent;
        border: 1px solid var(--agy-border);
        border-radius: 999px;
        padding: 5px 11px;
        cursor: pointer;
        white-space: nowrap;
        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
      }
      .agy-ghost-btn:hover:not(:disabled) {
        color: var(--agy-text);
        background: var(--agy-bg-hover);
        border-color: var(--agy-border-strong);
      }
      .agy-ghost-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .agy-pill-primary {
        appearance: none;
        font: inherit;
        font-size: 12px;
        font-weight: 550;
        color: #ffffff;
        background: #2563eb;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 999px;
        padding: 5px 13px;
        cursor: pointer;
        white-space: nowrap;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.16);
        transition: background 0.14s ease, transform 0.1s ease;
      }
      .agy-pill-primary:hover:not(:disabled) {
        background: #3b82f6;
      }
      .agy-pill-primary:active:not(:disabled) {
        transform: translateY(0.5px);
      }
      .agy-toast {
        display: none;
        align-items: center;
        gap: 6px;
        margin: -4px 0 10px;
        padding: 6px 11px;
        border-radius: var(--agy-radius-sm);
        font-size: 11.5px;
        line-height: 1.4;
        color: #86efac;
        background: rgba(34, 197, 94, 0.08);
        border: 1px solid rgba(34, 197, 94, 0.22);
        transition: opacity 0.2s ease;
      }
      .agy-toast.agy-visible {
        display: flex;
      }
      .agy-toast.agy-error {
        color: #fca5a5;
        background: rgba(239, 68, 68, 0.08);
        border-color: rgba(239, 68, 68, 0.26);
      }
      .agy-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 14px;
        padding-top: 11px;
        border-top: 1px solid var(--agy-border);
        font-size: 11px;
        color: var(--agy-text-faint);
      }
      .agy-footer-left {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
        flex-wrap: wrap;
      }
      .agy-footer-status {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        cursor: default;
      }
      .agy-footer-links {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .agy-link-btn {
        appearance: none;
        border: 0;
        background: transparent;
        color: var(--agy-text-muted);
        font: inherit;
        font-size: 11px;
        padding: 2px 4px;
        border-radius: 4px;
        cursor: pointer;
        transition: color 0.14s ease, background 0.14s ease;
      }
      .agy-link-btn:hover {
        color: var(--agy-text);
        background: var(--agy-bg-hover);
      }
      .agy-checklist::-webkit-scrollbar {
        width: 6px;
        height: 6px;
      }
      .agy-checklist::-webkit-scrollbar-track {
        background: transparent;
      }
      .agy-checklist::-webkit-scrollbar-thumb {
        background: rgba(255, 255, 255, 0.12);
        border-radius: 999px;
      }
      .agy-checklist::-webkit-scrollbar-thumb:hover {
        background: rgba(255, 255, 255, 0.22);
      }
      .agy-summary-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 9px;
        border-radius: 999px;
        background: var(--agy-bg-elevated);
        border: 1px solid var(--agy-border);
        font-size: 11px;
        color: var(--agy-text-muted);
        font-variant-numeric: tabular-nums;
      }
      .agy-proto-tag {
        display: inline-flex;
        align-items: center;
        padding: 1px 7px;
        border-radius: 999px;
        background: var(--agy-bg-elevated);
        border: 1px solid var(--agy-border);
        font-size: 10.5px;
        font-weight: 500;
        color: var(--agy-text-muted);
        letter-spacing: 0.01em;
      }
      .agy-key-pill {
        display: inline-flex;
        align-items: center;
        padding: 1px 8px;
        border-radius: 999px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 10.5px;
        color: var(--agy-text-muted);
        background: color-mix(in srgb, var(--agy-text) 5%, transparent);
        border: 1px solid var(--agy-border);
      }
      .agy-key-pill.ok {
        color: #86efac;
        background: var(--agy-success-soft);
        border-color: color-mix(in srgb, var(--agy-success) 30%, transparent);
      }
      .agy-search-row {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 10px;
      }
      .agy-model-toolbar {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-top: 10px;
        flex-wrap: wrap;
      }
      .agy-model-toolbar .agy-input {
        height: 30px;
        padding: 0 10px;
      }
      .agy-model-toolbar .agy-level-chip {
        height: 30px;
        padding: 0 11px;
        display: inline-flex;
        align-items: center;
        white-space: nowrap;
      }
      .agy-mini-btn {
        appearance: none;
        font: inherit;
        font-size: 11.5px;
        font-weight: 500;
        height: 30px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        color: var(--agy-text-muted);
        background: var(--agy-bg-elevated);
        border: 1px solid var(--agy-border-strong);
        border-radius: 999px;
        padding: 0 12px;
        cursor: pointer;
        white-space: nowrap;
        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
      }
      .agy-mini-btn:hover:not(:disabled) {
        color: var(--agy-text);
        background: var(--agy-bg-hover);
      }
      .agy-mini-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .agy-effort-select {
        font: inherit;
        font-size: 11px;
        color: var(--agy-accent-text);
        background: var(--agy-accent-soft);
        border: 1px solid color-mix(in srgb, var(--agy-accent) 32%, transparent);
        border-radius: 999px;
        padding: 1px 7px;
        cursor: pointer;
        outline: none;
      }
      .agy-effort-select option {
        background: #18181b;
        color: #f4f4f5;
      }
      .agy-brand {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }
      .agy-brand-icon {
        width: 24px;
        height: 24px;
        border-radius: 7px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--agy-accent-soft);
        color: var(--agy-accent-text);
        flex-shrink: 0;
      }
      .agy-subtitle {
        margin: 0 0 14px;
        font-size: 12px;
        color: var(--agy-text-muted);
        line-height: 1.5;
      }
      .agy-slot-wrap {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 9px;
        border-radius: 999px;
        background: var(--agy-bg-elevated);
        border: 1px solid var(--agy-border);
        font-size: 11px;
        color: var(--agy-text-muted);
        font-variant-numeric: tabular-nums;
      }
      .agy-slot-bar {
        width: 36px;
        height: 4px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--agy-text) 12%, transparent);
        overflow: hidden;
      }
      .agy-slot-fill {
        height: 100%;
        border-radius: 999px;
        background: var(--agy-accent);
        transition: width 0.25s ease;
      }
      .agy-muted {
        color: var(--agy-text-muted);
        font-size: 12px;
        overflow-wrap: anywhere;
      }
      .agy-hint-banner {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        margin-top: 8px;
        padding: 8px 11px;
        border-radius: var(--agy-radius-sm);
        background: var(--agy-accent-soft);
        border: 1px solid color-mix(in srgb, var(--agy-accent) 28%, transparent);
        color: color-mix(in srgb, var(--agy-text) 85%, transparent);
        font-size: 11.5px;
        line-height: 1.5;
      }
      .agy-empty-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: 6px;
        padding: 32px 20px;
        margin: 2px 0;
        border: 1px dashed var(--agy-border);
        border-radius: var(--agy-radius-md);
        background: var(--agy-bg-subtle);
      }
      .agy-empty-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--agy-text);
        margin: 2px 0 0;
      }
      .agy-empty-icon {
        width: 38px;
        height: 38px;
        border-radius: 10px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--agy-bg-elevated);
        border: 1px solid var(--agy-border);
        color: var(--agy-text-muted);
        font-size: 18px;
      }
      .agy-empty-state p {
        margin: 0;
        max-width: 460px;
      }
      .agy-paths {
        margin: 14px 0 10px;
        padding: 10px 13px;
        border-radius: var(--agy-radius-md);
        background: var(--agy-bg-subtle);
        border: 1px solid var(--agy-border);
        font-size: 11.5px;
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .agy-path-row {
        display: flex;
        align-items: center;
        gap: 8px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        color: var(--agy-text-muted);
        overflow-wrap: anywhere;
      }
      .agy-path-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: var(--agy-text-faint);
        flex-shrink: 0;
      }
      .agy-path-dot.ready {
        background: var(--agy-success);
        box-shadow: 0 0 0 2px var(--agy-success-soft);
      }
      .agy-actions {
        margin: 8px 0 0;
        padding-top: 2px;
      }
      .agy-row {
        justify-content: space-between;
        align-items: flex-start;
        border: 1px solid var(--agy-border);
        border-radius: var(--agy-radius-md);
        padding: 13px 14px;
        margin-top: 10px;
        background: var(--agy-bg-elevated);
        transition: border-color 0.16s ease, background 0.16s ease;
      }
      .agy-row:hover {
        border-color: var(--agy-border-strong);
      }
      .agy-row-info {
        flex: 1;
        min-width: 220px;
        overflow-wrap: anywhere;
      }
      .agy-row-head {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .agy-row-head strong {
        font-size: 13.5px;
        font-weight: 600;
        color: var(--agy-text);
      }
      .agy-row-meta {
        margin-top: 3px;
        font-size: 11.5px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        color: var(--agy-text-muted);
        overflow-wrap: anywhere;
      }
      .agy-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 500;
        line-height: 1.4;
        background: color-mix(in srgb, var(--agy-text) 8%, transparent);
        color: color-mix(in srgb, var(--agy-text) 82%, transparent);
        border: 1px solid color-mix(in srgb, var(--agy-text) 8%, transparent);
      }
      .agy-badge-blue {
        background: var(--agy-accent-soft);
        color: var(--agy-accent-text);
        border-color: color-mix(in srgb, var(--agy-accent) 30%, transparent);
      }
      .agy-badge-green {
        background: var(--agy-success-soft);
        color: #4ade80;
        border-color: color-mix(in srgb, var(--agy-success) 26%, transparent);
      }
      .agy-form-card {
        margin: 10px 0 12px;
        padding: 14px;
        border-radius: var(--agy-radius-md);
        border: 1px solid color-mix(in srgb, var(--agy-accent) 36%, var(--agy-border));
        background: color-mix(in srgb, var(--agy-accent) 4%, var(--agy-bg));
      }
      .agy-form-title {
        font-size: 12.5px;
        font-weight: 600;
        margin: 0 0 8px;
        color: var(--agy-text);
      }
      .agy-provider-card {
        border: 1px solid var(--agy-border);
        border-radius: var(--agy-radius-md);
        margin-top: 8px;
        background: var(--agy-bg-subtle);
        overflow: hidden;
        transition: border-color 0.16s ease, background 0.16s ease;
      }
      .agy-provider-card:hover {
        border-color: var(--agy-border-strong);
      }
      .agy-provider-card.expanded {
        border-color: color-mix(in srgb, var(--agy-accent) 65%, var(--agy-border));
        background: color-mix(in srgb, var(--agy-accent) 3.5%, var(--agy-bg));
      }
      .agy-provider-head {
        width: 100%;
        appearance: none;
        border: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        padding: 11px 14px;
        cursor: pointer;
        text-align: left;
        transition: background 0.15s ease;
      }
      .agy-provider-head:hover {
        background: var(--agy-bg-hover);
      }
      .agy-provider-head strong {
        font-weight: 600;
        font-size: 13px;
      }
      .agy-provider-right {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        color: var(--agy-text-muted);
      }
      .agy-provider-body {
        padding: 12px 14px 14px;
        border-top: 1px solid var(--agy-border);
      }
      .agy-dot {
        display: inline-block;
        width: 8px;
        height: 8px;
        border-radius: 999px;
        background: var(--agy-text-faint);
        flex-shrink: 0;
      }
      .agy-dot.active {
        background: var(--agy-accent);
        box-shadow: 0 0 0 3px var(--agy-accent-soft);
      }
      .agy-field {
        display: flex;
        flex-direction: column;
        gap: 5px;
        margin-top: 10px;
      }
      .agy-field-label {
        font-size: 11.5px;
        font-weight: 500;
        color: var(--agy-text-muted);
      }
      .agy-input, .agy-select {
        font: inherit;
        font-size: 12.5px;
        color: var(--agy-text);
        background: color-mix(in srgb, #000000 18%, var(--agy-bg));
        border: 1px solid var(--agy-border-strong);
        border-radius: var(--agy-radius-sm);
        padding: 6px 10px;
        min-width: 0;
        outline: none;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
      }
      .agy-input:focus, .agy-select:focus {
        border-color: var(--agy-accent);
        box-shadow: 0 0 0 2px var(--agy-accent-soft);
      }
      .agy-input {
        flex: 1;
      }
      .agy-checklist {
        max-height: 264px;
        overflow-y: auto;
        border: 1px solid var(--agy-border);
        border-radius: var(--agy-radius-sm);
        padding: 4px 6px;
        margin-top: 8px;
        background: color-mix(in srgb, #000000 14%, var(--agy-bg));
      }
      .agy-check-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 8px;
        border-radius: 6px;
        border-bottom: 1px solid color-mix(in srgb, var(--agy-border) 40%, transparent);
        font-size: 12px;
        transition: background 0.12s ease;
      }
      .agy-check-item:hover {
        background: var(--agy-bg-hover);
      }
      .agy-check-item:last-child {
        border-bottom: 0;
      }
      .agy-check-label {
        display: flex;
        align-items: center;
        gap: 8px;
        cursor: pointer;
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .agy-levels-box {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        align-items: center;
        margin-top: 8px;
        font-size: 12px;
      }
      .agy-level-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 9px;
        border: 1px solid var(--agy-border-strong);
        border-radius: 999px;
        background: var(--agy-bg-subtle);
        cursor: pointer;
        font-size: 11.5px;
        transition: border-color 0.14s ease, background 0.14s ease;
        user-select: none;
      }
      .agy-level-chip:hover {
        border-color: var(--agy-accent);
        background: var(--agy-accent-soft);
      }
      .agy-level-chip:has(input:checked) {
        border-color: color-mix(in srgb, var(--agy-accent) 60%, transparent);
        background: var(--agy-accent-soft);
        color: var(--agy-text);
      }
      .agy-route-tag {
        font-size: 10.5px;
        padding: 0 5px;
        border-radius: 999px;
        background: var(--agy-warning-soft);
        color: #fbbf24;
        font-weight: 500;
      }
      .agy-route-tag-runtime {
        background: var(--agy-success-soft);
        color: #34d399;
      }
      .agy-rename-row {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
        margin-top: 8px;
        padding: 8px 10px;
        border-radius: var(--agy-radius-sm);
        background: var(--agy-bg-subtle);
        border: 1px solid var(--agy-border);
      }
      .agy-row-actions {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-shrink: 0;
      }
      #agy-custom-models-section .agy-btn {
        appearance: none;
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        color: var(--agy-text);
        background: var(--agy-bg-elevated);
        border: 1px solid var(--agy-border-strong);
        border-radius: var(--agy-radius-sm);
        padding: 5px 11px;
        cursor: pointer;
        white-space: nowrap;
        transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
      }
      #agy-custom-models-section .agy-primary {
        background: var(--agy-accent);
        color: #ffffff;
        border-color: var(--agy-accent);
        font-weight: 600;
      }
      #agy-custom-models-section .agy-btn:hover:not(:disabled) {
        background: var(--agy-bg-hover);
      }
      #agy-custom-models-section .agy-primary:hover:not(:disabled) {
        background: #2563eb;
        border-color: #2563eb;
      }
      #agy-custom-models-section .agy-btn-danger:hover:not(:disabled) {
        background: var(--agy-danger-soft);
        border-color: color-mix(in srgb, var(--agy-danger) 55%, transparent);
        color: #fca5a5;
      }
      #agy-custom-models-section .agy-btn:disabled {
        opacity: 0.5;
        cursor: wait;
      }
      .agy-status {
        margin: 0 0 10px;
        padding: 8px 11px;
        border-radius: var(--agy-radius-sm);
        background: var(--agy-success-soft);
        border: 1px solid color-mix(in srgb, var(--agy-success) 30%, transparent);
        color: #86efac;
        font-size: 12px;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .agy-status:empty {
        display: none;
      }
      .agy-error {
        background: var(--agy-danger-soft);
        border-color: color-mix(in srgb, var(--agy-danger) 35%, transparent);
        color: #fca5a5;
      }
      .agy-controls-row {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
        margin-top: 9px;
      }
      .agy-section-divider {
        height: 1px;
        background: var(--agy-border);
        margin: 12px 0 8px;
      }
    `;
    document.head.append(style);
  }

  const nonSettingsContent =
    '#agy-custom-models-section,button,nav,[role="tablist"],article,[role="article"],pre,code,' +
    '[data-testid="conversation-view"],[data-testid="autoscroll-viewport"],[role="log"]';

  function isSettingsContent(node: HTMLElement): boolean {
    if (node.closest(nonSettingsContent)) return false;
    for (let ancestor: HTMLElement | null = node; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.hidden || ancestor.getAttribute('aria-hidden') === 'true') return false;
      const style = window.getComputedStyle(ancestor);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  }

  function findRefreshButton(root: ParentNode): HTMLButtonElement | null {
    return (
      Array.from(root.querySelectorAll('button')).find(
        (node) =>
          !node.closest('#agy-custom-models-section') &&
          isSettingsContent(node.parentElement || node) &&
          (node.textContent?.trim() === 'Refresh' ||
            node.textContent?.trim() === '刷新' ||
            /refresh quota|刷新/i.test(`${node.getAttribute('aria-label') || ''} ${node.title || ''}`)),
      ) || null
    );
  }

  function findSettingsMount(): HTMLElement | null {
    const settingsRoot = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[role="dialog"][aria-label="Settings"],[role="dialog"][aria-label="系统设置"],[role="dialog"][aria-label="设置"],.settings-modal-container,[data-testid="settings-view"],[data-testid="settings-panel"]',
      ),
    ).find(isSettingsContent);
    const settingsRoute =
      /^\/settings(?:\/|$)/i.test(window.location.pathname) || /^#\/?settings(?:\/|\?|$)/i.test(window.location.hash);
    const root = settingsRoot || (settingsRoute ? document.body : null);
    if (!root) return null;
    const headings = Array.from(root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,[role="heading"],div,span'));
    const isSemanticHeading = (node: HTMLElement): boolean =>
      /^H[1-4]$/.test(node.tagName) || node.getAttribute('role') === 'heading';
    const heading = headings.find((node) => {
      if (!isSettingsContent(node)) return false;
      const text = node.textContent?.trim() || '';
      if (
        node.children.length === 0 &&
        /^(Models\s*(?:&|and)\s*Usage|Model Settings|MCP Servers|MCP|模型与用量|模型设置|MCP 服务器)$/i.test(text)
      ) {
        return true;
      }
      return isSemanticHeading(node) && !node.querySelector('button') && /^(Models|模型配置|模型)$/i.test(text);
    });
    if (heading) {
      const section = heading.closest('section');
      if (section && root.contains(section)) return section;
      const panel = heading.closest('[role="tabpanel"]');
      if (panel && root.contains(panel)) return panel as HTMLElement;
      let content: HTMLElement = heading;
      while (content.parentElement && content.parentElement !== root) {
        if (content.parentElement.classList.contains('overflow-y-auto')) return content;
        content = content.parentElement;
      }
      const fallback = heading.parentElement?.parentElement || heading.parentElement;
      return fallback && root.contains(fallback) ? fallback : root;
    }
    const refresh = findRefreshButton(root);
    const legacy = refresh?.parentElement?.parentElement?.parentElement;
    if (
      legacy &&
      root.contains(legacy) &&
      isSettingsContent(legacy) &&
      /MCP|Model Context Protocol/i.test(legacy.textContent || '')
    )
      return legacy;
    return null;
  }

  interface LogicalModelGroup {
    groupId: string;
    scopeKey?: string;
    modelKey?: string;
    displayName: string;
    provider: string;
    apiMode: string;
    externalModelName: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    hasApiKey: boolean;
    supportsThinking: boolean;
    supportsVision: boolean;
    reasoningEffort?: string;
    thinkingLevels?: string[];
    nativeRoles?: string[];
    variantCount: number;
  }

  function groupLogicalModels(models: HermesModelSummary[]): LogicalModelGroup[] {
    const groups = new Map<string, LogicalModelGroup>();
    for (const m of models) {
      const groupId = m.scopeKey && m.modelKey ? `${m.scopeKey}::${m.modelKey}` : m.name;
      const existing = groups.get(groupId);
      if (!existing) {
        groups.set(groupId, {
          groupId,
          scopeKey: m.scopeKey,
          modelKey: m.modelKey,
          displayName: m.baseDisplayName || m.displayName || m.externalModelName || m.name,
          provider: m.provider,
          apiMode: m.apiMode || m.apiFormat || 'openai',
          externalModelName: m.externalModelName,
          contextWindow: m.contextWindow,
          maxOutputTokens: m.maxOutputTokens,
          hasApiKey: Boolean(m.hasApiKey),
          supportsThinking: Boolean(m.supportsThinking),
          supportsVision: Boolean(m.supportsVision),
          reasoningEffort: m.reasoningEffort,
          thinkingLevels: m.thinkingLevels ? [...m.thinkingLevels] : undefined,
          nativeRoles: m.nativeRoles ? [...m.nativeRoles] : undefined,
          variantCount: 1,
        });
      } else {
        existing.variantCount += 1;
      }
    }
    return [...groups.values()];
  }

  // Shared helper: single checkbox, 全选, 取消全选, and manual-add all reuse this path.

  async function applyModelToggle(
    p: ProviderUiState,
    modelId: string,
    enabled: boolean,
    meta?: {
      displayName?: string;
      contextWindow?: number;
      maxOutputTokens?: number;
      supportsThinking?: boolean;
      supportsVision?: boolean;
    },
  ) {
    const existing = p.selectedModels.find((m) => m.modelKey === modelId);
    const mergedRoles = enabled
      ? Array.from(new Set([...(existing?.nativeRoles || []), 'orchestrator', 'executor']))
      : undefined;
    const autoAlias = (meta?.displayName || '').trim();
    const res = await hermesAPI.toggleModel({
      scopeKey: p.scopeKey,
      modelId,
      isCustom: p.isCustom,
      enabled,
      ...(enabled
        ? {
            ...(autoAlias && autoAlias.toLowerCase() !== modelId.toLowerCase() ? { displayName: autoAlias } : {}),
            ...(meta?.contextWindow ? { contextWindow: meta.contextWindow } : {}),
            ...(meta?.maxOutputTokens ? { maxOutputTokens: meta.maxOutputTokens } : {}),
            ...(meta?.supportsVision !== undefined ? { supportsVision: meta.supportsVision } : {}),
            supportsThinking: true,
            thinkingLevels: [...ALL_THINKING_LEVELS],
            nativeRoles: mergedRoles,
          }
        : {}),
    });
    if (res.success) {
      if (res.providers) providerList = res.providers;
      if (res.status) lastStatus = res.status;
    }
    return res;
  }

    function renderProvidersTab(container: HTMLElement, statusEl: HTMLElement | null): void {
    container.replaceChildren();
    if (!providersSupported) {
      container.append(element('p', 'agy-muted', '当前运行环境仅启用只读状态视图。'));
      return;
    }

    const headerAddBtn = document.getElementById('agy-add-custom-header-btn');
    if (headerAddBtn) {
      headerAddBtn.textContent = showCustomForm ? '收起' : '+ 添加节点';
    }

    let searchInput: HTMLInputElement | null = null;
    if (providerList.length > 1 || providerSearchQuery.trim()) {
      const searchRow = element('div', 'agy-search-row');
      searchInput = element('input', 'agy-input');
      searchInput.type = 'search';
      searchInput.placeholder = '搜索已添加的节点或模型...';
      searchInput.value = providerSearchQuery;
      searchInput.setAttribute('data-testid', 'hermes-provider-search');
      searchRow.append(searchInput);
      container.append(searchRow);
    }

    if (showCustomForm) {
      const form = element('div', 'agy-form-card');
      form.setAttribute('data-testid', 'custom-provider-form');
      form.append(element('div', 'agy-form-title', '新增自定义 OpenAI / Anthropic / Gemini 兼容节点'));
      const nameInput = element('input', 'agy-input');
      nameInput.placeholder = '节点名称（例如：我的中转站）';
      nameInput.setAttribute('data-field', 'name');

      const modeSelect = element('select', 'agy-select');
      modeSelect.setAttribute('data-field', 'apiMode');
      for (const [val, label] of API_MODE_OPTIONS) {
        const opt = element('option', '', label);
        opt.value = val;
        modeSelect.append(opt);
      }

      const urlInput = element('input', 'agy-input');
      urlInput.type = 'url';
      urlInput.placeholder = '接口 Base URL（例如：https://api.example.com/v1）';
      urlInput.setAttribute('data-field', 'baseUrl');

      const keyInput = element('input', 'agy-input');
      keyInput.type = 'password';
      keyInput.placeholder = 'API Key（可留空，如本地代理）';
      keyInput.setAttribute('data-field', 'apiKey');

      const row1 = element('div', 'agy-inline');
      row1.append(nameInput, modeSelect);
      const row2 = element('div', 'agy-inline');
      row2.style.marginTop = '8px';
      row2.append(urlInput, keyInput);
      const row3 = element('div', 'agy-inline');
      row3.style.marginTop = '8px';
      row3.append(
        button(
          '保存自定义节点',
          async () => {
            const res = await hermesAPI.saveCustomProvider({
              name: nameInput.value,
              baseUrl: urlInput.value,
              apiKey: keyInput.value,
              apiMode: modeSelect.value,
            });
            if (!res.success) {
              setStatus(statusEl, res.error || '添加自定义节点失败', true);
              return;
            }
            showCustomForm = false;
            if (res.providers) providerList = res.providers;
            if (res.status) lastStatus = res.status;
            if (res.provider?.scopeKey) expandedProviders.add(res.provider.scopeKey);
            triggerNativeModelRefresh(res.liveRefresh);
            updatePanelVisuals();
            setStatus(
              statusEl,
              formatStatusWithSync(`已保存自定义节点「${nameInput.value.trim()}」。`, res.liveRefresh),
            );
          },
          statusEl,
          true,
        ),
        button('取消', () => {
          showCustomForm = false;
          renderProvidersTab(container, statusEl);
        }),
      );
      form.append(row1, row2, row3);
      container.append(form);
    }

    const listBox = element('div');
    container.append(listBox);
    if (searchInput) {
      const inputEl = searchInput;
      inputEl.addEventListener('input', () => {
        providerSearchQuery = inputEl.value;
        renderProviderCards(listBox, statusEl);
      });
    }
    renderProviderCards(listBox, statusEl);
  }

  function renderProviderCards(listBox: HTMLElement, statusEl: HTMLElement | null): void {
    listBox.replaceChildren();
    const q = providerSearchQuery.trim().toLowerCase();
    const visible = q
      ? providerList.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.scopeKey.toLowerCase().includes(q) ||
            p.providerId.toLowerCase().includes(q) ||
            p.baseUrl.toLowerCase().includes(q) ||
            p.selectedModels.some(
              (m) => m.modelKey.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q),
            ),
        )
      : providerList;

    if (!visible.length) {
      if (q) {
        listBox.append(element('p', 'agy-muted', '未找到匹配的节点或模型。'));
      } else {
        const empty = element('div', 'agy-empty-state');
        empty.append(
          element('div', 'agy-empty-icon', '+'),
          element('div', 'agy-empty-title', '还没有自定义节点'),
          element('p', 'agy-muted', '点击右上角「+ 添加节点」，添加兼容 OpenAI / Anthropic / Gemini 的节点后即可拉取模型。'),
        );
        listBox.append(empty);
      }
      return;
    }

    for (const p of visible) {
      const isExpanded = expandedProviders.has(p.scopeKey);
      const card = element('div', `agy-provider-card${isExpanded ? ' expanded' : ''}`);
      card.setAttribute('data-provider-card', p.scopeKey);

      const head = element('button', 'agy-provider-head');
      head.type = 'button';
      head.setAttribute('data-testid', `provider-toggle-${p.scopeKey}`);

      const left = element('span', 'agy-inline');
      const dot = element('span', `agy-dot${p.configured ? ' active' : ''}`);
      const title = element('strong', '', p.name);
      const protoLabel =
        p.apiMode === 'anthropic_messages'
          ? 'Anthropic'
          : p.apiMode === 'gemini_native'
            ? 'Gemini'
            : p.apiMode === 'codex_responses'
              ? 'Responses'
              : 'Chat';
      left.append(dot, title, element('span', 'agy-proto-tag', protoLabel));
      if (p.selectedModels.length > 0) {
        left.append(element('span', 'agy-badge agy-badge-blue', `已选 ${p.selectedModels.length}`));
      }

      const right = element('span', 'agy-provider-right');
      const keyPill = element(
        'span',
        `agy-key-pill${p.hasApiKey ? ' ok' : ''}`,
        p.maskedKey || (p.keyRequired ? '未填密钥' : '免密钥'),
      );
      const chevron = element('span', '', isExpanded ? '▲' : '▼');
      chevron.style.fontSize = '10px';
      right.append(keyPill, chevron);
      head.append(left, right);
      head.addEventListener('click', () => {
        if (expandedProviders.has(p.scopeKey)) expandedProviders.delete(p.scopeKey);
        else expandedProviders.add(p.scopeKey);
        renderProviderCards(listBox, statusEl);
      });
      card.append(head);

      if (isExpanded) {
        const body = element('div', 'agy-provider-body');
        body.setAttribute('data-provider-body', p.scopeKey);

        const keyField = element('div', 'agy-field');
        keyField.append(element('span', 'agy-field-label', `API 密钥（存储于 .env → ${p.keyEnv}）`));
        const keyRow = element('div', 'agy-inline');
        const keyInput = element('input', 'agy-input');
        keyInput.type = 'password';
        keyInput.setAttribute('data-role', 'api-key');
        keyInput.placeholder = p.maskedKey ? `已保存 (${p.maskedKey})，留空则保持不变` : `粘贴 ${p.name} 密钥`;

        const urlField = element('div', 'agy-field');
        urlField.append(
          element('span', 'agy-field-label', `Base URL 覆盖${p.defaultBaseUrl ? `（默认：${p.defaultBaseUrl}）` : ''}`),
        );
        const urlInput = element('input', 'agy-input');
        urlInput.type = 'url';
        urlInput.setAttribute('data-role', 'base-url');
        urlInput.value = p.baseUrl;
        urlInput.placeholder = p.defaultBaseUrl || 'https://api.example.com/v1';

        let cardModeSelect: HTMLSelectElement | null = null;
        if (p.isCustom) {
          cardModeSelect = element('select', 'agy-select');
          cardModeSelect.setAttribute('data-role', 'api-mode');
          for (const [val, label] of API_MODE_OPTIONS) {
            const opt = element('option', '', label);
            opt.value = val;
            opt.selected = p.apiMode === val;
            cardModeSelect.append(opt);
          }
        }

        const saveCreds = async (silentSuccess = false): Promise<boolean> => {
          const typedKey = keyInput.value.trim();
          const typedUrl = urlInput.value.trim();
          const selectedApiMode = cardModeSelect?.value;
          const res = await hermesAPI.saveProviderCredentials({
            scopeKey: p.scopeKey,
            providerId: p.providerId,
            isCustom: p.isCustom,
            ...(typedKey ? { apiKey: typedKey } : {}),
            ...(selectedApiMode ? { apiMode: selectedApiMode } : {}),
            baseUrl: typedUrl,
          });
          if (!res.success) {
            setStatus(statusEl, res.error || '保存凭据失败', true);
            return false;
          }
          if (res.providers) providerList = res.providers;
          if (res.status) lastStatus = res.status;
          keyInput.value = '';
          triggerNativeModelRefresh(res.liveRefresh);
          if (!silentSuccess) {
            updatePanelVisuals();
            setStatus(statusEl, formatStatusWithSync(`已保存「${p.name}」的密钥与接口地址。`, res.liveRefresh));
            const updatedNode = providerList.find((item) => item.scopeKey === p.scopeKey);
            if (updatedNode) void autoDiscoverNode(updatedNode, true);
          }
          return true;
        };

        const saveBtn = button(
          '保存密钥',
          async () => {
            await saveCreds(false);
          },
          statusEl,
        );
        const discoverBtn = button(
          '识别所有模型',
          async () => {
            const typedKey = keyInput.value.trim();
            const typedUrl = urlInput.value.trim();
            const selectedApiMode = cardModeSelect?.value;
            if (typedKey || typedUrl !== p.baseUrl || (selectedApiMode && selectedApiMode !== p.apiMode)) {
              const ok = await saveCreds(true);
              if (!ok) return;
            }
            const latest = providerList.find((item) => item.scopeKey === p.scopeKey);
            const discovery = await hermesAPI.discoverModels({
              scopeKey: p.scopeKey,
              isCustom: p.isCustom,
              apiKey: typedKey || undefined,
              baseUrl: typedUrl || latest?.baseUrl || p.baseUrl,
              ...(selectedApiMode ? { apiMode: selectedApiMode } : {}),
              forceRefresh: true,
            });
            discoveryByScope.set(p.scopeKey, discovery);
            if (discovery.providers) providerList = discovery.providers;
            const latestNodeAfterDiscover = providerList.find((item) => item.scopeKey === p.scopeKey) || p;
            if (discovery.success) {
              await syncDiscoveredAliases(latestNodeAfterDiscover, discovery.models);
            }
            updatePanelVisuals();
            if (discovery.success) {
              setStatus(
                statusEl,
                `「${p.name}」识别到 ${discovery.models?.length || 0} 个模型` +
                  (discovery.usedFallback ? '（官方未开放枚举，已加载内置推荐清单）' : '，勾选即可加入对话窗口。'),
              );
            } else {
              setStatus(statusEl, discovery.error || '识别模型失败', true);
            }
          },
          statusEl,
          true,
        );

        const deleteCfgBtn = button(
          pendingDeleteScope === p.scopeKey ? '确认删除？' : '删除配置文件',
          async () => {
            if (pendingDeleteScope !== p.scopeKey) {
              pendingDeleteScope = p.scopeKey;
              if (pendingDeleteTimer) clearTimeout(pendingDeleteTimer);
              pendingDeleteTimer = setTimeout(() => {
                if (pendingDeleteScope === p.scopeKey) {
                  pendingDeleteScope = null;
                  updatePanelVisuals();
                }
              }, 4000);
              deleteCfgBtn.textContent = '确认删除？';
              setStatus(
                statusEl,
                `再次点击「确认删除？」将从 hermes_models.yaml 和 .env 中删除「${p.name}」的配置文件与密钥。`,
              );
              return;
            }
            if (pendingDeleteTimer) {
              clearTimeout(pendingDeleteTimer);
              pendingDeleteTimer = undefined;
            }
            pendingDeleteScope = null;
            const res = await hermesAPI.deleteCustomProvider(p.scopeKey);
            if (!res.success) {
              setStatus(statusEl, res.error || '删除配置文件失败', true);
              return;
            }
            expandedProviders.delete(p.scopeKey);
            discoveryByScope.delete(p.scopeKey);
            providerModelFilter.delete(p.scopeKey);
            providerChatOnlyFilter.delete(p.scopeKey);
            if (res.providers) providerList = res.providers;
            if (res.status) lastStatus = res.status;
            triggerNativeModelRefresh(res.liveRefresh);
            updatePanelVisuals();
            setStatus(statusEl, formatStatusWithSync(`已删除「${p.name}」的配置文件与对应密钥。`, res.liveRefresh));
          },
          statusEl,
        );
        deleteCfgBtn.classList.add('agy-btn-danger');
        deleteCfgBtn.setAttribute('data-testid', `delete-config-${p.scopeKey}`);
        keyRow.append(keyInput, saveBtn, discoverBtn, deleteCfgBtn);

        keyField.append(keyRow);
        if (cardModeSelect) {
          const urlRow = element('div', 'agy-inline');
          urlRow.append(urlInput, cardModeSelect);
          urlField.append(urlRow);
        } else {
          urlField.append(urlInput);
        }
        body.append(keyField, urlField);

        // Manual model addition (helpful for endpoints without /models listing)
        const manualRow = element('div', 'agy-inline');
        manualRow.style.marginTop = '10px';
        const manualInput = element('input', 'agy-input');
        manualInput.setAttribute('data-role', 'manual-model-id');
        manualInput.placeholder = '手动添加模型 ID（如 gemini-4-argon 或 custom/model）';
        const addManual = async () => {
          const modelId = manualInput.value.trim();
          if (!modelId) return;
          const res = await applyModelToggle(p, modelId, true);
          if (!res.success) {
            setStatus(statusEl, res.error || '添加模型失败', true);
            return;
          }
          manualInput.value = '';
          triggerNativeModelRefresh(res.liveRefresh);
          updatePanelVisuals();
          setStatus(
            statusEl,
            formatStatusWithSync(
              `已添加并启用模型「${modelId}」。`,
              res.liveRefresh,
            ),
          );
        };
        manualInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void addManual();
          }
        });
        manualRow.append(manualInput, button('添加模型', addManual, statusEl));
        body.append(manualRow);

        // Discovered + selected model checklist
        const liveResult = discoveryByScope.get(p.scopeKey);
        const discoveredModels: DiscoveredModelUi[] = liveResult?.models || p.cachedModels || [];
        const selectedMap = new Map(p.selectedModels.map((m) => [m.modelKey, m]));

        const combinedList: DiscoveredModelUi[] = [...discoveredModels];
        const seenIds = new Set(discoveredModels.map((m) => m.id));
        for (const sel of p.selectedModels) {
          if (!seenIds.has(sel.modelKey)) {
            seenIds.add(sel.modelKey);
            combinedList.push({
              id: sel.modelKey,
              displayName: sel.displayName,
              contextWindow: sel.contextWindow,
              maxOutputTokens: sel.maxOutputTokens,
              supportsThinking: sel.supportsThinking,
              supportsVision: sel.supportsVision,
              isChatModel: true,
              source: 'live',
            });
          }
        }

        if (liveResult?.error && !liveResult.success) {
          body.append(element('div', 'agy-status agy-error', `识别失败：${liveResult.error}`));
        } else if (liveResult?.usedFallback && liveResult.error) {
          body.append(element('div', 'agy-muted', liveResult.error));
        }

        if (combinedList.length > 0) {
          const filterBar = element('div', 'agy-model-toolbar');
          const filterInput = element('input', 'agy-input');
          filterInput.type = 'search';
          filterInput.setAttribute('data-role', 'model-filter');
          filterInput.placeholder = `筛选 ${combinedList.length} 个模型 ID...`;
          filterInput.value = providerSearchOrDefault(providerModelFilter.get(p.scopeKey));

          const chatOnlyLabel = element('label', 'agy-level-chip');
          const chatOnlyCb = element('input');
          chatOnlyCb.type = 'checkbox';
          const chatOnly = providerChatOnlyFilter.get(p.scopeKey) ?? false;
          chatOnlyCb.checked = chatOnly;
          chatOnlyLabel.append(chatOnlyCb, document.createTextNode('仅显示对话模型'));

          const getVisibleItems = (): DiscoveredModelUi[] => {
            const fq = (providerModelFilter.get(p.scopeKey) || '').trim().toLowerCase();
            const onlyChat = providerChatOnlyFilter.get(p.scopeKey) ?? false;
            return combinedList.filter((m) => {
              if (onlyChat && !m.isChatModel && !selectedMap.has(m.id)) return false;
              if (fq && !m.id.toLowerCase().includes(fq) && !(m.displayName || '').toLowerCase().includes(fq))
                return false;
              return true;
            });
          };

          const toggleAllBtn = document.createElement('button');
          toggleAllBtn.type = 'button';
          toggleAllBtn.className = 'agy-mini-btn';
          toggleAllBtn.setAttribute('data-testid', 'toggle-all-models-btn');

          const syncToggleAllLabel = () => {
            const items = getVisibleItems();
            const allSelected = items.length > 0 && items.every((m) => selectedMap.has(m.id));
            toggleAllBtn.textContent = allSelected ? '取消全选' : '全选';
            toggleAllBtn.disabled = items.length === 0;
          };

          toggleAllBtn.addEventListener('click', () => {
            if (toggleAllBtn.disabled) return;
            const items = getVisibleItems();
            if (!items.length) return;
            const allSelected = items.every((m) => selectedMap.has(m.id));
            const targetEnabled = !allSelected;
            const targets = allSelected
              ? items.filter((m) => selectedMap.has(m.id))
              : items.filter((m) => !selectedMap.has(m.id));
            if (!targets.length) return;

            // 1) Instant frame-0 optimistic UI update (no scroll jump, no full DOM teardown)
            for (const m of targets) {
              applyOptimisticSelection(p, m, targetEnabled);
              if (targetEnabled) {
                selectedMap.set(m.id, p.selectedModels.find((s) => s.modelKey === m.id)!);
              } else {
                selectedMap.delete(m.id);
              }
              const rowCb = checklist.querySelector<HTMLInputElement>(
                `[data-model-check="${CSS.escape(m.id)}"] input[type="checkbox"]`,
              );
              if (rowCb) rowCb.checked = targetEnabled;
              queueModelToggle(p, m, targetEnabled, statusEl);
            }
            syncToggleAllLabel();

            // 2) Flush as 1 single atomic YAML write immediately
            void flushPendingToggles(
              p.scopeKey,
              statusEl,
              targetEnabled
                ? `已全选 ${targets.length} 个当前筛选模型。`
                : `已取消勾选 ${targets.length} 个当前筛选模型。`,
            );
          });

          syncToggleAllLabel();
          filterBar.append(filterInput, toggleAllBtn, chatOnlyLabel);
          body.append(filterBar);

          const checklist = element('div', 'agy-checklist');
          const renderChecklist = () => {
            checklist.replaceChildren();
            const visibleItems = getVisibleItems();
            if (!visibleItems.length) {
              checklist.append(
                element('div', 'agy-muted', '当前筛选条件下无匹配模型（可取消勾选“仅显示对话模型”查看全部）。'),
              );
              return;
            }
            for (const m of visibleItems) {
              const item = element('div', 'agy-check-item');
              item.setAttribute('data-model-check', m.id);
              const label = element('label', 'agy-check-label');
              const cb = element('input');
              cb.type = 'checkbox';
              const selected = selectedMap.get(m.id);
              cb.checked = Boolean(selected);
              cb.addEventListener('change', () => {
                const enabled = cb.checked;
                applyOptimisticSelection(p, m, enabled);
                if (enabled) {
                  selectedMap.set(m.id, p.selectedModels.find((s) => s.modelKey === m.id)!);
                } else {
                  selectedMap.delete(m.id);
                }
                syncToggleAllLabel();
                queueModelToggle(p, m, enabled, statusEl);
              });
              const cleanDisplayName = (m.displayName || '').trim();
              const hasAutoName =
                Boolean(cleanDisplayName) &&
                cleanDisplayName.toLowerCase() !== m.id.toLowerCase() &&
                !cleanDisplayName.toLowerCase().startsWith(`${m.id.toLowerCase()} (`);
              const primaryLabel = hasAutoName ? cleanDisplayName : m.id;
              const idSpan = element('strong', '', primaryLabel);
              label.append(cb, idSpan);
              if (hasAutoName) {
                const rawIdSpan = element('span', 'agy-muted', `· ${m.id}`);
                rawIdSpan.style.fontSize = '11.5px';
                label.append(rawIdSpan);
              }

              const metaWrap = element('span', 'agy-inline');
              if (m.supportsThinking) metaWrap.append(element('span', 'agy-badge', '思考'));
              if (m.supportsVision) metaWrap.append(element('span', 'agy-badge', '视觉'));
              if (m.contextWindow)
                metaWrap.append(element('span', 'agy-badge', `${Math.round(m.contextWindow / 1024)}K`));
              if (selected) {
                const effortSelect = element('select', 'agy-effort-select');
                effortSelect.setAttribute('data-testid', `effort-select-${m.id}`);
                effortSelect.title = '切换思考等级模式';
                const effortOptions: Array<[string, string]> = [
                  ['multi', selected.variantCount ? `${selected.variantCount}档菜单` : '多档菜单'],
                  ['off', '关闭思考'],
                  ['low', 'Low'],
                  ['medium', 'Medium'],
                  ['high', 'High'],
                  ['xhigh', 'Extra'],
                  ['max', 'Max'],
                ];
                const currentVal =
                  selected.thinkingMode === 'multi'
                    ? 'multi'
                    : selected.thinkingMode === 'fixed'
                      ? selected.fixedEffort || 'high'
                      : 'off';
                for (const [val, label] of effortOptions) {
                  const opt = element('option', '', label);
                  opt.value = val;
                  opt.selected = val === currentVal;
                  effortSelect.append(opt);
                }
                effortSelect.addEventListener('click', (e) => e.stopPropagation());
                effortSelect.addEventListener('change', async () => {
                  const chosen = effortSelect.value;
                  effortSelect.disabled = true;
                  try {
                    const res = await hermesAPI.updateModelThinking(
                      chosen === 'multi'
                        ? {
                            scopeKey: p.scopeKey,
                            modelKey: m.id,
                            isCustom: p.isCustom,
                            thinkingMode: 'multi',
                            thinkingLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
                          }
                        : chosen === 'off'
                          ? {
                              scopeKey: p.scopeKey,
                              modelKey: m.id,
                              isCustom: p.isCustom,
                              thinkingMode: 'off',
                            }
                          : {
                              scopeKey: p.scopeKey,
                              modelKey: m.id,
                              isCustom: p.isCustom,
                              thinkingMode: 'fixed',
                              fixedEffort: chosen as 'low' | 'medium' | 'high' | 'xhigh' | 'max',
                            },
                    );
                    if (!res.success) {
                      setStatus(statusEl, res.error || '更新思考等级失败', true);
                      return;
                    }
                    if (res.providers) providerList = res.providers;
                    if (res.status) lastStatus = res.status;
                    triggerNativeModelRefresh(res.liveRefresh);
                    updatePanelVisuals();
                    setStatus(statusEl, formatStatusWithSync(`已更新「${m.id}」思考等级。`, res.liveRefresh));
                  } finally {
                    effortSelect.disabled = false;
                  }
                });
                metaWrap.append(effortSelect);
              }
              item.append(label, metaWrap);
              checklist.append(item);
            }
          };

          filterInput.addEventListener('input', () => {
            providerModelFilter.set(p.scopeKey, filterInput.value);
            syncToggleAllLabel();
            renderChecklist();
          });
          chatOnlyCb.addEventListener('change', () => {
            providerChatOnlyFilter.set(p.scopeKey, chatOnlyCb.checked);
            syncToggleAllLabel();
            renderChecklist();
          });
          renderChecklist();
          body.append(checklist);
        } else {
          body.append(
            element(
              'p',
              'agy-muted',
              '点击上方「识别所有模型」即可自动探测可用模型并在此勾选；若使用未提供 /models 接口的中转站，也可直接手动添加模型 ID。',
            ),
          );
        }

        card.append(body);
      }

      listBox.append(card);
    }
  }

  function providerSearchOrDefault(value: string | undefined): string {
    return value || '';
  }

  function updatePanelVisuals(): void {
    const content = document.getElementById('agy-custom-models-content');
    const footerStatus = document.getElementById('agy-footer-status');
    const slotBadge = document.getElementById('agy-slot-badge');
    const statusEl = document.getElementById('agy-main-status');

    if (!content) return;

    const res = lastStatus;
    const summaryPill = document.getElementById('agy-summary-pill');
    if (summaryPill) {
      const nodeCount = providerList.length;
      const selectedCount = providerList.reduce((acc, p) => acc + p.selectedModels.length, 0);
      summaryPill.textContent = `${nodeCount} 节点 · ${selectedCount} 模型`;
    }
    if (footerStatus && res) {
      footerStatus.replaceChildren();
      const yamlChip = element('span', 'agy-footer-status');
      yamlChip.title = res.yamlPath || 'hermes_models.yaml';
      yamlChip.append(
        element('span', `agy-path-dot${res.yamlExists ? ' ready' : ''}`),
        element('span', '', `YAML ${res.yamlExists ? '已就绪' : '未创建'}`),
      );
      const envChip = element('span', 'agy-footer-status');
      envChip.title = res.envPath || '.env';
      envChip.append(
        element('span', `agy-path-dot${res.envExists ? ' ready' : ''}`),
        element('span', '', `.env ${res.envExists ? '已就绪' : '未创建'}`),
      );
      footerStatus.append(yamlChip, element('span', '', '·'), envChip);
    }
    if (slotBadge && res?.slotUsage) {
      slotBadge.replaceChildren();
      const used = res.slotUsage.used || 0;
      const cap = res.slotUsage.capacity || 1;
      const pct = Math.min(100, Math.round((used / cap) * 100));
      slotBadge.title = `原生槽位使用情况：${used} / ${cap}`;
      const bar = element('span', 'agy-slot-bar');
      const fill = element('span', 'agy-slot-fill');
      fill.style.width = `${pct}%`;
      bar.append(fill);
      slotBadge.append(bar, element('span', '', `${used}/${cap}`));
    }

    renderProvidersTab(content, statusEl);
  }

  async function renderHermesPanel(reload = false): Promise<void> {
    const version = ++renderVersion;
    const statusEl = document.getElementById('agy-main-status');

    try {
      if (!reload) {
        try {
          const provRes = await hermesAPI.getProviders();
          if (version !== renderVersion) return;
          if (provRes?.success && provRes.providers) {
            providersSupported = true;
            providerList = provRes.providers;
            if (provRes.status) lastStatus = provRes.status;
          } else if (provRes?.error) {
            providersSupported = false;
          }
        } catch {
          providersSupported = false;
        }
      }

      if (reload || !lastStatus) {
        const res = reload ? await hermesAPI.reloadModels() : await hermesAPI.getStatus();
        if (version !== renderVersion) return;
        lastStatus = res;
        if (providersSupported) {
          try {
            const provRes = await hermesAPI.getProviders();
            if (version !== renderVersion) return;
            if (provRes?.success && provRes.providers) {
              providerList = provRes.providers;
            }
          } catch {
            /* ignore if read-only */
          }
        }
      }

      updatePanelVisuals();
      autoDiscoverConfiguredProviders(reload);

      if (reload && statusEl) {
        triggerNativeModelRefresh(lastStatus?.liveRefresh);
        const variantCount = lastStatus?.models?.length || 0;
        const logicalCount = groupLogicalModels(lastStatus?.models || []).length;
        setStatus(
          statusEl,
          formatStatusWithSync(
            logicalCount !== variantCount
              ? `已重新加载 Hermes 配置（共 ${logicalCount} 个模型，${variantCount} 个档位变体）。`
              : `已重新加载 Hermes 配置（共 ${variantCount} 个模型）。`,
            lastStatus?.liveRefresh,
          ),
        );
      }
    } catch (error) {
      setStatus(statusEl, error instanceof Error ? error.message : String(error), true);
    }
  }

  function injectCustomModelsSection(): void {
    const mount = findSettingsMount();
    const existing = document.getElementById('agy-custom-models-section');
    if (existing && mount && existing.parentElement === mount) return;
    existing?.remove();
    if (!mount) return;
    installStyles();
    const section = element('section');
    section.id = 'agy-custom-models-section';
    section.setAttribute('aria-label', 'Hermes Models');

    const status = element('div', 'agy-toast');
    status.id = 'agy-main-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    const header = element('div', 'agy-toolbar');
    const titleWrap = element('div', 'agy-brand');
    const iconBox = element('span', 'agy-brand-icon');
    iconBox.innerHTML =
      '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAJSklEQVR42u1Za4xdVRX+1tr7vO5jXu1MUIkaXpVWsbUxNAadIQJCCCFCzpAQfCfwR/GHURoLnF5JfGHwEWNSMAYTTczcxKiNYoJCb0DkYW2LtipGeYuUTud57z2PvdfyxzAxkYLtdFox6fp5zs0661vrW99ae1/glJ2yU/Z/bXQinKqCdm0fNxPLDw6MKdptIUBf9xnRqdS86rv01d+t1OxqOssyME22/fM73rB2DdUnZDo4BzOBBt3oz4uL5f30/fasZmBqQV5vFCLVjIha8uzOdZ+u9/H5es+OBXMWNBMAMxblHD9fdNEaaD90l6apoXbbr8aHeZVow0Qt2ferd34rHqp9Y1bjsWf7gX82D9w/SuNe9OxLY97UTOI7F6684DZqt/1q0em4AUxNpYYm2/7++7d80g4NfOqJmaR6yTdknptmnut20dRs38Zmnqwc9lo1asnNc1eMX7daII6LQpmCtwP6s0cufqvx2I+cQj9PHPSZgkWDaAGIFwnJgiLpCsKul4ESMLmfg5dzGzvvOwiACCvvieOqwIZ2SkTQOZdkvXg4+Wfe1GkM0Us6hEMYxDQPYYYHMGuamLd19IMaz3IocVIbrtRsJUCRpvQ/qUCmGbeoJd954KozwNGBfm5D3w+AIiDuW4Q9RtIDaj1Fo+vQ7Dk0eiXq/VIHygpBUSzC0dmn7dz5oi5VQU+ujO4CA5BFqn/MJs1oeh5OJLIiIVhCBDCIQaiTIGePyhRwtoAEOYnP3elJrdnv964F8HWMjxt0Ou5kVoAAIPtjGsihkQMVNc5cWAjElQn7IgYVIYI8QJQT6rmimTsM9gsM5TkG8z4Gip4fcxWjt7D3rB//YPPLDvWk9UA6lTIAzadHt+TB0JnT3ZrMuyGec8OYcyOYdWswI2txWEcxjVFM0ygO2VEcsmsxHazBTDBiXuAG+vHwxicmbziPANUs45NGofWj6wkAuq75QbUjWCyN5FWDq6oO72qAj8E+QKgGJYCKHRwX8DaHSA+iCZwmvhE52+vNXglg366XKXnSKJRqyo1fvuOPJQ+/bWE+lrJscFU14Ks6tIrBlYV1FlEF1JxHw5UYrHIMVn0MlYsYrBb9aVoZ2zv8yMV3b9uiUCKQnnAKZZoxADX3bNzQ0+Fz5hfqmleDnFdDKKpBFNUAStdEIUPIZQB9DKBLg1jgIcyZEczaEcyEazATreUX7CDmktGN99zw9bcSSLMV0OiYKbRc6sINvp/iUe4XxlWuaZeyX4O4BPAxIAFEGQpASQF2gKkAiqAUQTkm4dhFtZEoXzw0AeBuYIKBlpxQABMTkA6AvGxeItJEUVryrglX1SCuBvUJ1IcgsYAyoASCgEhApgJRCFAIcAjPEeKAQQ6XALh7w4aX9MT2gCqBSC/44Q+HLcV/83542PUT9a5By8GLDwEJADVgZbASrCosBJF6xOpQ0woNKVDXXEbIc1jOPfdGm5/9sdaFOaCEY+iFY+Jc2m7zEo7mFm/Ghot+It41SHwD6mtQHwESqor1KtaJGhGwOLLOwfqKQhQcoW9idG0NXdvgwxRrXhs7/SkMvgsA0rTNJ4xCB0dHCQDKqv4By8MQp6K+wepiwEdQCQQSsI0iAwLgl0psDJgUqPqVEgjMhkgNAAtl66Na3YrSxQAeWr/+2HajYwLQuXDCI8vYlclF6kOIM7zUsDFUrJCpM6DwhfwU4HsIeEoFpOTPZKbLbRhc5hUofCXEzAQDgClAADa1SwC0gO1yYnogU0aL5LzvPvp29rV9KBIinxB8DPVWTNBgdfK0qPnI3puocyQX53+5usxa+z1LOI2dk4jAMZzGrBSpKwzcuu99duTpLFNutUhWtQLj2MUdQLSsXY5ojKVbOpbIQqywSUidPO+K6sLHb7FPjmdqAWBsw9J+c3D/UqI6W+med39BL0INHWvtcOmcEgek6lxQb0ZVr/cBQO/ahaOfykcNoLN9wqMFuCq8imChQqQSKCFUgNVX/prHb0me3LxDg84NVB1xBck0fOxW2n/+F/XDnODnIPYlYBSG+gIA5mqA7pyASmdVVShTBpGee8dfNzDVN0vfKUloICwmjowU8rV928LfbL5eg92vEjwAHGhRuXmHBo98nn5R5biLEjaVwFdg0y0UJdv3pd/QN7daJFmmvGoAxpd/R9F1Jlhj4AMPNcI2Ztd1T0t46LY0VbN7B/7rTr/7ejhkygixtejjJbVMTiGlV6exifveX7N03MBqAVDqbIffvOP5Gqn9kOYVWC1DjLI1BKHPPf7ZN3SRAqCjGEBEOg7ww5+hw77CLQjAXlkqgPMSKD19YvMODTrb4ZeG2nECGM9gQKT5Aq618eibUIqHsNo4Nq7nOvu22ak0VdOepKO+5+m04NNUzVvOxneLHvYggPUCzQt4JLxueN5dASIdz2COE4BS50Bbz/rmExEQ3oTCK6kFUQB14ljtjQDQXsE9GFKgPUmeUN3oFBBi9SooHdQJ35xlyssqtmIA4xkM2pM+ygdvDJK1Z6GoBMoa1AKDUr60Zxs9nk6pQZuO+ZatPUk+nVLzyNbwQZfj25TAemUtcggS3nRf7D/eniS/LMnHPMjSqSVarPvKc+vCcHg3OU7g4G0cB5L7hwdz896xDdD2JAQrOIgsL4fpJPjv6xFRjEdthA1aoDIWhhWzZRfvfLRFz73WYKPX2jrPu31vXenMB42tb9R+XnKQhPDyT1Y+f/dWemZ5Oh/fjfCSj01f0HNtgt8SMKilVGHCgVTyYNjjC5ca+sgiwUcMfjvoLdmTMXDGT2zY2Ki9fmHCJCSVWVT+it1b6Zk0VXPcwQNAiySdUrPnVvpTVeJKBXoUclD0paCIL+gn8qN0EpxtBx1JlV4BIJ0Eo0UyUFt7h42bF/luP7f1WgTF01XB799zc/i7dEpNewW8f61+GM/U7t1GHV/iUgFeNDWOii76nPDVT22SW1stknTqlfHyf2a/3SZ/3u0v1EntR5mAIEpiLWSnLvTe84eb6ffLvbHaf1R0WuTGM7W/30YPFIt4j6vwa46RIACE+HIAaO9/pSrRkfkPbPyyu9TGdpPL3WN7twb3LpVnZYpzTIem9N/V3fRVvTQIcZYUuPd3N9FflntzRWoBVcLJsqPcg/6rjB7cD1qSyhOb9VcboukU+OB+UAeQVRGMU3bKTtnrz/4F7PXD0m19SVkAAAAASUVORK5CYII=" alt="Antigravity" width="22" height="22" style="display:block;width:22px;height:22px;object-fit:contain" />';
    const summaryPill = element('span', 'agy-summary-pill', '0 节点 · 0 模型');
    summaryPill.id = 'agy-summary-pill';
    titleWrap.append(iconBox, element('h2', '', 'Hermes 模型接入'), summaryPill);

    const headerActions = element('div', 'agy-header-actions');
    const reloadBtn = element('button', 'agy-ghost-btn', '刷新');
    reloadBtn.type = 'button';
    reloadBtn.id = 'agy-reload-hermes';
    reloadBtn.title = '重新加载配置';
    reloadBtn.addEventListener('click', async () => {
      if (reloadBtn.disabled) return;
      reloadBtn.disabled = true;
      try {
        await renderHermesPanel(true);
      } finally {
        reloadBtn.disabled = false;
      }
    });

    const addCustomHeaderBtn = element('button', 'agy-pill-primary', showCustomForm ? '收起' : '+ 添加节点');
    addCustomHeaderBtn.type = 'button';
    addCustomHeaderBtn.id = 'agy-add-custom-header-btn';
    addCustomHeaderBtn.setAttribute('data-testid', 'add-custom-provider-btn');
    addCustomHeaderBtn.addEventListener('click', () => {
      showCustomForm = !showCustomForm;
      updatePanelVisuals();
    });
    headerActions.append(reloadBtn, addCustomHeaderBtn);
    header.append(titleWrap, headerActions);

    const content = element('div');
    content.id = 'agy-custom-models-content';

    const footer = element('div', 'agy-footer');
    const footerLeft = element('div', 'agy-footer-left');
    const footerStatus = element('span', 'agy-footer-left');
    footerStatus.id = 'agy-footer-status';
    const slotBadge = element('span', 'agy-slot-wrap');
    slotBadge.id = 'agy-slot-badge';
    slotBadge.style.padding = '1px 7px';
    slotBadge.style.fontSize = '10.5px';
    footerLeft.append(footerStatus, slotBadge);

    const footerLinks = element('div', 'agy-footer-links');
    const openYamlBtn = element('button', 'agy-link-btn', '打开 YAML');
    openYamlBtn.type = 'button';
    openYamlBtn.addEventListener('click', async () => {
      const res = await hermesAPI.openConfigFile('yaml');
      if (!res.success) setStatus(status, res.error || '打开失败', true);
    });
    const openEnvBtn = element('button', 'agy-link-btn', '打开 .env');
    openEnvBtn.type = 'button';
    openEnvBtn.addEventListener('click', async () => {
      const res = await hermesAPI.openConfigFile('env');
      if (!res.success) setStatus(status, res.error || '打开失败', true);
    });
    footerLinks.append(openYamlBtn, element('span', '', '·'), openEnvBtn);
    footer.append(footerLeft, footerLinks);

    section.append(header, status, content, footer);
    mount.append(section);
    void renderHermesPanel(false);
  }

  function setupInjectionObserver(): void {
    injectCustomModelsSection();
    if (!document.body) return;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = undefined;
        injectCustomModelsSection();
          }, 150);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'aria-hidden', 'class', 'style', 'data-state'],
    });

    // Preserve runtime revert-button anti-deadlock protection:
    // stop active generation before opening revert modal so PENDING/GENERATING steps settle cleanly.
    let autoStoppingForRevert = false;
    const handleRevertClickDuringRun = (event: MouseEvent) => {
      if (autoStoppingForRevert) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const revertBtn = target.closest<HTMLElement>('[data-testid="revert-button"]');
      if (!revertBtn || revertBtn.getAttribute('aria-disabled') === 'true') return;
      const scope = revertBtn.closest('[data-side-panel-focus-scope="true"]') || document;
      const cancelBtn = scope.querySelector<HTMLButtonElement>('[data-testid="input-cancel-button"]');
      if (!cancelBtn || cancelBtn.disabled) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      autoStoppingForRevert = true;
      try {
        cancelBtn.click();
      } catch {
        autoStoppingForRevert = false;
        return;
      }
      const startedAt = Date.now();
      const poll = () => {
        const stillRunning = scope.querySelector<HTMLButtonElement>('[data-testid="input-cancel-button"]');
        if (!stillRunning || Date.now() - startedAt >= 600) {
          setTimeout(() => {
            try {
              if (revertBtn.isConnected) revertBtn.click();
            } finally {
              autoStoppingForRevert = false;
            }
          }, 120);
          return;
        }
        setTimeout(poll, 50);
      };
      setTimeout(poll, 60);
    };
    document.addEventListener('click', handleRevertClickDuringRun, true);
    window.addEventListener(
      'pagehide',
      () => {
        observer.disconnect();
        document.removeEventListener('click', handleRevertClickDuringRun, true);
        if (pending) clearTimeout(pending);
      },
      { once: true },
    );
  }

  // --- Network Interceptor for Model Injection --------------------------

  function isSafeToIntercept(url: string): boolean {
    if (url.includes('exa.language_server_pb.')) return false;
    if (url.includes('/LanguageServerService/')) return false;
    return true;
  }

  function isJsonResponse(contentType: string | null): boolean {
    return contentType?.split(';', 1)[0].trim().toLowerCase() === 'application/json';
  }

  function injectMissingCustomModels(parsed: Record<string, unknown>, customModels: HermesModelSummary[]): boolean {
    const key =
      ['models', 'availableModels', 'available_models'].find((name) => parsed[name] !== undefined) || 'models';
    const collection = parsed[key];
    if (collection !== undefined && (!collection || typeof collection !== 'object' || Array.isArray(collection)))
      return false;
    const modelsObj = (collection || {}) as Record<string, Record<string, unknown>>;
    const legacySlug = (model: HermesModelSummary) =>
      'custom-' +
      String(model.externalModelName || model.name || '')
        .replace(/^models\//, '')
        .replace(/[^a-zA-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .toLowerCase();
    const usedLabels = new Set(
      Object.values(modelsObj)
        .map((entry) => entry?.displayName)
        .filter((label): label is string => typeof label === 'string'),
    );
    let modelsChanged = false;
    const groupedCandidates: { name: string; slug: string; displayName: string }[] = [];
    for (const model of customModels) {
      if (model.nativePickerAvailable === false) continue;
      const authoritative = typeof model.nativeCatalogId === 'string' && typeof model.nativeModelId === 'string';
      const slug = authoritative ? model.nativeCatalogId! : legacySlug(model);
      if (!authoritative && customModels.filter((other) => legacySlug(other) === slug).length !== 1) continue;
      const placeholder = authoritative
        ? model.nativeModelId!
        : 'MODEL_PLACEHOLDER_M' +
          (400 + (hashCodeStr(String(model.displayName || model.name || 'custom-model').toLowerCase()) % 200));
      const baseLabel = model.displayName || model.name;
      const existingAliasEntry = !Object.prototype.hasOwnProperty.call(modelsObj, slug)
        ? Object.entries(modelsObj).find(
            ([id, entry]) =>
              id.startsWith('custom-') && entry?.model === placeholder && entry.displayName === baseLabel,
          )
        : undefined;
      if (Object.prototype.hasOwnProperty.call(modelsObj, slug) || existingAliasEntry) {
        const matchedSlug = Object.prototype.hasOwnProperty.call(modelsObj, slug) ? slug : existingAliasEntry![0];
        const matchedEntry = modelsObj[matchedSlug];
        const matchedLabel = typeof matchedEntry?.displayName === 'string' ? matchedEntry.displayName : baseLabel;
        groupedCandidates.push({ name: model.name, slug: matchedSlug, displayName: matchedLabel });
        continue;
      }
      let displayName = baseLabel;
      if (
        usedLabels.has(displayName) ||
        customModels.filter((entry) => (entry.displayName || entry.name) === baseLabel).length > 1
      )
        displayName = `${baseLabel} (${String(model.name).replace(/^models\//, '')})`;
      let suffix = 2;
      while (usedLabels.has(displayName))
        displayName = `${baseLabel} (${String(model.name).replace(/^models\//, '')} #${suffix++})`;
      usedLabels.add(displayName);
      modelsObj[slug] = {
        displayName,
        recommended: true,
        maxTokens: model.nativeContextWindow || model.contextWindow || 1048576,
        maxOutputTokens: model.nativeMaxOutputTokens || model.maxOutputTokens || 65536,
        tokenizerType: 'LLAMA_WITH_SPECIAL',
        model: placeholder,
        apiProvider: 'API_PROVIDER_GOOGLE_GEMINI',
        modelProvider: 'MODEL_PROVIDER_GOOGLE',
        ...(model.supportsThinking !== undefined ? { supportsThinking: model.supportsThinking } : {}),
        ...(typeof model.thinkingLevel === 'number' ? { thinkingLevel: model.thinkingLevel } : {}),
        ...(authoritative && model.nativeModelExperiments ? { modelExperiments: model.nativeModelExperiments } : {}),
      };
      groupedCandidates.push({ name: model.name, slug, displayName });
      modelsChanged = true;
    }
    const levelOrder = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
    const levelLabels: Record<string, string> = {
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      xhigh: 'Extra High',
      max: 'Max',
    };
    const groups = new Map<string, { displayName: string; levels: Set<string> }>();
    for (const item of groupedCandidates) {
      const m = /^(.+)@(low|medium|high|xhigh|max)$/i.exec(item.name);
      if (!m) continue;
      const lvl = m[2].toLowerCase();
      const suffix = `-${lvl}`;
      if (!item.slug.endsWith(suffix)) continue;
      const groupKey = item.slug.slice(0, -suffix.length);
      if (!groupKey) continue;
      const cleanName =
        item.displayName
          .replace(/\s*\((?:low|medium|high|xhigh|extra(?:\s+high)?|max)(?:\s+thinking)?\)\s*$/i, '')
          .trim() || item.displayName;
      let grp = groups.get(groupKey);
      if (!grp) {
        grp = { displayName: cleanName, levels: new Set<string>() };
        groups.set(groupKey, grp);
      }
      grp.levels.add(lvl);
    }
    const existingGrouped =
      parsed.groupedModels && typeof parsed.groupedModels === 'object' && !Array.isArray(parsed.groupedModels)
        ? (parsed.groupedModels as Record<string, unknown>)
        : undefined;
    const nextGrouped: Record<string, unknown> = existingGrouped ? { ...existingGrouped } : {};
    let groupedChanged = false;
    for (const [groupKey, grp] of groups) {
      if (grp.levels.size < 2) continue;
      if (Object.prototype.hasOwnProperty.call(nextGrouped, groupKey)) continue;
      nextGrouped[groupKey] = {
        displayName: grp.displayName,
        supportedThinkingLevels: levelOrder
          .filter((lvl) => grp.levels.has(lvl))
          .map((lvl) => ({ thinkingSuffix: lvl, thinkingDisplayName: levelLabels[lvl] })),
        ...(grp.levels.has('high') ? { defaultThinkingSuffix: 'high' } : {}),
      };
      groupedChanged = true;
    }
    for (const [groupKey, rawEntry] of Object.entries(nextGrouped)) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
      const entry = rawEntry as Record<string, unknown>;
      const levels = Array.isArray(entry.supportedThinkingLevels)
        ? entry.supportedThinkingLevels
        : Array.isArray(entry.supported_thinking_levels)
          ? entry.supported_thinking_levels
          : undefined;
      if (!Array.isArray(levels)) continue;
      const supportsHigh = levels.some((item) => {
        if (!item || typeof item !== 'object') return false;
        const levelObj = item as Record<string, unknown>;
        const rawSuffix =
          typeof levelObj.thinkingSuffix === 'string'
            ? levelObj.thinkingSuffix
            : typeof levelObj.thinking_suffix === 'string'
              ? levelObj.thinking_suffix
              : '';
        return rawSuffix.trim().toLowerCase() === 'high';
      });
      if (!supportsHigh) continue;
      const suffixKey =
        'supported_thinking_levels' in entry && !('supportedThinkingLevels' in entry)
          ? 'default_thinking_suffix'
          : 'defaultThinkingSuffix';
      if (entry[suffixKey] !== 'high') {
        nextGrouped[groupKey] = { ...entry, [suffixKey]: 'high' };
        groupedChanged = true;
      }
    }
    if (groupedChanged) {
      parsed.groupedModels = nextGrouped;
    }
    if (modelsChanged) parsed[key] = modelsObj;
    return modelsChanged || groupedChanged;
  }

  async function getCustomModelsForInjection(): Promise<HermesModelSummary[]> {
    if (Date.now() - customModelsCache.ts < 30000) return customModelsCache.models;
    try {
      customModelsCache.models = (await hermesAPI.getCustomModels()).filter((model) => model.enabled !== false);
      customModelsCache.ts = Date.now();
    } catch {
      /* ignore */
    }
    return customModelsCache.models;
  }

  interface InterceptedXHR extends XMLHttpRequest {
    _agy_url?: string;
    _agy_method?: string;
    _agy_async?: boolean;
  }

  const origXHROpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (
    this: InterceptedXHR,
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null,
  ) {
    this._agy_url = typeof url === 'string' ? url : url.toString();
    this._agy_method = method;
    this._agy_async = async !== false;
    return origXHROpen.call(this, method, url, async !== false, username, password);
  };

  const origXHRSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (this: InterceptedXHR, body?: Document | XMLHttpRequestBodyInit | null) {
    const url = this._agy_url || '';

    if ((url.includes('GetAvailableModels') || url.includes('fetchAvailableModels')) && isSafeToIntercept(url)) {
      if (this._agy_async) void getCustomModelsForInjection();
      const origOnReady = this.onreadystatechange;
      this.onreadystatechange = (ev: Event) => {
        if (
          this.readyState === 4 &&
          this.status === 200 &&
          (this.responseType === '' || this.responseType === 'text') &&
          isJsonResponse(this.getResponseHeader('content-type'))
        ) {
          const customModels = customModelsCache.models || [];
          try {
            const responseText = this.responseText;
            if (responseText && responseText.length > 10) {
              const parsed = JSON.parse(responseText) as Record<string, unknown>;
              if (injectMissingCustomModels(parsed, customModels)) {
                Object.defineProperty(this, 'responseText', { value: JSON.stringify(parsed), writable: true });
                Object.defineProperty(this, 'response', { value: JSON.stringify(parsed), writable: true });
              }
            }
          } catch {
            /* ignore parse errors */
          }
        }
        if (origOnReady) origOnReady.call(this, ev);
      };
    }
    return origXHRSend.call(this, body);
  };

  const origFetch = window.fetch;
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const response = await origFetch.call(window, input, init);

    if (
      (url.includes('GetAvailableModels') || url.includes('fetchAvailableModels')) &&
      isSafeToIntercept(url) &&
      response.ok
    ) {
      if (!isJsonResponse(response.headers.get('content-type'))) {
        return response;
      }
      const customModels = (await getCustomModelsForInjection()) || [];
      try {
        const cloned = response.clone();
        const text = await cloned.text();
        if (text && text.length > 10) {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          if (!injectMissingCustomModels(parsed, customModels)) return response;
          return new Response(JSON.stringify(parsed), {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        }
      } catch {
        /* ignore parse errors */
      }
    }
    return response;
  };

  function hashCodeStr(s: string): number {
    let h = 5381;
    for (let i = 0; i < s.length; i++) {
      h = (h << 5) + h + s.charCodeAt(i);
      h = h & h;
    }
    return Math.abs(h);
  }

  setupInjectionObserver();
});
