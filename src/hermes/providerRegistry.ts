/**
 * Single source of truth for Hermes-style provider identity, aliases, and wire-mode routing.
 * Ported directly from Hermes Agent (`hermes_cli/auth.py`, `hermes_cli/providers.py`,
 * `hermes_cli/config_providers.py`, `hermes_cli/runtime_provider.py`).
 */

export type ApiFormat = 'openai' | 'anthropic' | 'google' | 'responses';
export type HermesApiMode = 'chat_completions' | 'anthropic_messages' | 'codex_responses' | 'gemini_native';
export type ThinkingLevelKey = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const THINKING_LEVEL_ORDER: readonly ThinkingLevelKey[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const DEFAULT_THINKING_LEVELS: readonly ThinkingLevelKey[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const THINKING_LEVEL_SUFFIX: Record<ThinkingLevelKey, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};
export const NATIVE_THINKING_LEVEL_VALUE: Record<ThinkingLevelKey, number> = {
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 100,
  max: 100,
};

export interface HermesProviderDef {
  id: string;
  name: string;
  defaultBaseUrl: string;
  apiKeyEnvVars: readonly string[];
  baseUrlEnvVar?: string;
  apiMode: HermesApiMode;
  keyRequired: boolean;
  defaultHeaders?: Record<string, string>;
  description?: string;
  staticFallbackModels?: readonly string[];
}

const providerDef = (
  id: string,
  name: string,
  defaultBaseUrl: string,
  apiKeyEnvVars: readonly string[],
  baseUrlEnvVar = '',
  apiMode: HermesApiMode = 'chat_completions',
  keyRequired = true,
  defaultHeaders?: Record<string, string>,
  description?: string,
  staticFallbackModels?: readonly string[],
): HermesProviderDef => ({
  id,
  name,
  defaultBaseUrl,
  apiKeyEnvVars,
  baseUrlEnvVar,
  apiMode,
  keyRequired,
  ...(defaultHeaders ? { defaultHeaders } : {}),
  ...(description ? { description } : {}),
  ...(staticFallbackModels?.length ? { staticFallbackModels } : {}),
});

export const VERTEX_EXPRESS_GLOBAL_TEMPLATE_URL =
  'https://aiplatform.googleapis.com/v1beta1/projects/<PROJECT_ID>/locations/global/publishers/google';

const URL_PLACEHOLDER_RE = /<(?:your[_-]?)?(?:gcp[_-]?)?project[_-]?id>|%3c(?:your[_-]?)?(?:gcp[_-]?)?project[_-]?id%3e/i;

export function hasUnreplacedUrlPlaceholder(url?: string): boolean {
  return URL_PLACEHOLDER_RE.test((url || '').trim());
}

const GEMINI_STATIC_MODELS: readonly string[] = [
  'gemini-4-argon',
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.1-pro-preview',
  'gemini-3-pro-preview',
  'gemini-3-flash-preview',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
];

export const HERMES_PROVIDERS: readonly HermesProviderDef[] = [];

const PROVIDER_MAP = new Map(HERMES_PROVIDERS.map((entry) => [entry.id, entry]));

const PROVIDER_ALIASES: Record<string, string> = {};

const API_MODE_ALIASES: Record<string, HermesApiMode> = {
  openai: 'chat_completions',
  openai_chat: 'chat_completions',
  'openai-chat': 'chat_completions',
  'chat-completions': 'chat_completions',
  chatcompletions: 'chat_completions',
  chat_completions: 'chat_completions',
  anthropic: 'anthropic_messages',
  'anthropic-messages': 'anthropic_messages',
  anthropic_messages: 'anthropic_messages',
  messages: 'anthropic_messages',
  google: 'gemini_native',
  gemini: 'gemini_native',
  'gemini-native': 'gemini_native',
  gemini_native: 'gemini_native',
  responses: 'codex_responses',
  openai_responses: 'codex_responses',
  'openai-responses': 'codex_responses',
  codex_responses: 'codex_responses',
};

export function normalizeProviderId(raw?: string): string {
  const cleaned = (raw || '').trim().toLowerCase().replace(/\s+/g, '-');
  if (!cleaned) return '';
  return PROVIDER_ALIASES[cleaned] || cleaned;
}

export function getHermesProvider(id?: string): HermesProviderDef | undefined {
  const norm = normalizeProviderId(id);
  return norm ? PROVIDER_MAP.get(norm) : undefined;
}

export function canonicalApiMode(raw?: string): HermesApiMode | undefined {
  const cleaned = (raw || '').trim().toLowerCase();
  if (!cleaned) return undefined;
  return API_MODE_ALIASES[cleaned];
}

export function isVertexExpressUrl(baseUrl: string): boolean {
  const normalized = (baseUrl || '').trim().toLowerCase();
  return normalized.includes('aiplatform.googleapis.com') && !normalized.includes('/endpoints/');
}

/** Auto-detect Hermes transport mode from base URL (mirrors `runtime_provider._detect_api_mode_for_url`). */
export function detectApiModeForUrl(baseUrl: string): HermesApiMode | undefined {
  const trimmed = (baseUrl || '').trim().toLowerCase().replace(/\/+$/, '');
  if (!trimmed) return undefined;
  let hostname = '';
  let pathname = '';
  try {
    const parsed = new URL(trimmed);
    hostname = parsed.hostname.toLowerCase();
    pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');
  } catch {
    return undefined;
  }
  if (hostname === 'generativelanguage.googleapis.com' || isVertexExpressUrl(trimmed)) {
    return pathname.endsWith('/openai') ? 'chat_completions' : 'gemini_native';
  }
  if (hostname === 'api.anthropic.com' || pathname.endsWith('/anthropic') || pathname.endsWith('/anthropic/v1')) {
    return 'anthropic_messages';
  }
  if (hostname === 'api.kimi.com' && trimmed.includes('/coding')) {
    return 'anthropic_messages';
  }
  if (pathname.endsWith('/responses') || pathname.endsWith('/codex') || pathname.includes('/backend-api/codex')) {
    return 'codex_responses';
  }
  return undefined;
}

export function apiModeToFormat(apiMode?: HermesApiMode): ApiFormat {
  if (apiMode === 'gemini_native') return 'google';
  if (apiMode === 'anthropic_messages') return 'anthropic';
  if (apiMode === 'codex_responses') return 'responses';
  return 'openai';
}

export function resolveApiFormat(provider: string, override?: ApiFormat, apiUrl = ''): ApiFormat {
  if (override) return override;
  const detectedMode = detectApiModeForUrl(apiUrl);
  if (detectedMode) return apiModeToFormat(detectedMode);
  const preset = getHermesProvider(provider);
  if (preset) return apiModeToFormat(preset.apiMode);
  if (normalizeProviderId(provider) === 'anthropic') return 'anthropic';
  const norm = normalizeProviderId(provider);
  if (norm === 'gemini' || norm === 'vertex-express') return 'google';
  return 'openai';
}

const THINKING_CANDIDATE_RE =
  /thinking|reasoner|reasoning|\bo1\b|\bo3\b|\bo4\b|\br1\b|deepseek-(?:r1|v3\.2|v4|flash)|mimo-v2|gemini-(?:2\.5|3|4)|argon|carbon|hydrogen|neon|claude-(?:3\.7|3-7|sonnet-4|opus-4|haiku-4|sonnet-5|opus-5|4|5|fable)|kimi-k[23]|glm-[45]|minimax-m[23]|qwen3|qwq|nemotron-3|gpt-oss|gpt-[56]|grok-[34]|step-[345]|mistral-large-4/i;

const VISION_CANDIDATE_RE =
  /vision|\bvl\b|vlm|claude|gemini|gpt-4o|gpt-4\.1|gpt-[56]|mimo-v2|deepseek-(?:flash|v4)|kimi-k2\.5|kimi-k3|glm-4v|glm-5|qwen.*vl|pixtral|llava|gemma-?4|minimax-m3/i;

export function isThinkingModelCandidate(modelId: string, apiFormat?: ApiFormat): boolean {
  const lower = (modelId || '').toLowerCase();
  if (!lower) return false;
  if (THINKING_CANDIDATE_RE.test(lower)) return true;
  if (apiFormat === 'google' && /gemini-(?:2\.5|[3-9])/i.test(lower)) return true;
  if (apiFormat === 'anthropic' && /claude-(?:3\.7|3-7|[4-9]|fable)/i.test(lower)) return true;
  return false;
}

export function isVisionModelCandidate(modelId: string, apiFormat?: ApiFormat): boolean {
  if (apiFormat === 'google' || apiFormat === 'anthropic') return true;
  return VISION_CANDIDATE_RE.test((modelId || '').toLowerCase());
}

export const SHORT_PROVIDER_TAGS: Record<string, string> = {};

/** Strip redundant `models/` or `vendor/` namespace prefixes when unambiguous. */
export function compactModelName(modelKey: string, preserveNamespace = false): string {
  const clean = (modelKey || '').trim().replace(/^models\//i, '');
  if (!preserveNamespace && clean.includes('/')) {
    const tail = clean.split('/').pop()?.trim();
    if (tail) return tail;
  }
  return clean;
}

export function resolveShortProviderTag(opts: {
  scopeKey?: string;
  providerId?: string;
  providerName?: string;
  apiUrl?: string;
}): string {
  const providerName = (opts.providerName || '').trim();
  if (providerName) return providerName;
  const scope = (opts.scopeKey || '').trim();
  if (scope) return scope;
  return (opts.providerId || '').trim();
}
export function formatCompactModelDisplayName(opts: {
  modelKey: string;
  scopeKey?: string;
  providerId?: string;
  providerName?: string;
  apiUrl?: string;
  preserveNamespace?: boolean;
}): string {
  const shortModel = compactModelName(opts.modelKey, opts.preserveNamespace);
  const tag = resolveShortProviderTag(opts);
  return tag ? `${shortModel} (${tag})` : shortModel;
}
