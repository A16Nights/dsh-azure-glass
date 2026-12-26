/**
 * dsh-azure-glass — Smart Model & Provider Manager (host half).
 *
 * Provides:
 *   GET  /api/azure-glass/models/providers      -> list custom llm-pi-ai providers (redacted keys)
 *   POST /api/azure-glass/models/discover       -> fetch upstream /models + auto-infer capabilities
 *   POST /api/azure-glass/models/infer          -> infer capabilities for one or more model IDs
 *   POST /api/azure-glass/models/save-provider  -> save credentials & hot-update llm-pi-ai provider
 *   POST /api/azure-glass/models/delete-provider-> delete custom llm-pi-ai provider
 *   GET  /api/azure-glass/model-manager-ui.js   -> serve frontend overlay module
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const UI_MODULE_PATH = path.join(PLUGIN_DIR, 'model-manager-ui.js');
const LLM_PI_AI_NS = 'llm-pi-ai';

function getLocksFilePath() {
  const home = (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim())
    ? process.env.DSH_HOME.trim()
    : path.join(os.homedir(), '.dsh');
  return path.join(home, 'plugins', 'dsh-azure-glass', 'model-locks.json');
}

function readModelLocks() {
  try {
    const fp = getLocksFilePath();
    if (!fs.existsSync(fp)) return {};
    const parsed = JSON.parse(fs.readFileSync(fp, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeModelLocks(locks) {
  try {
    const fp = getLocksFilePath();
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, JSON.stringify(locks || {}, null, 2), 'utf-8');
  } catch {}
}
const ROUTE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const VALID_PROTOCOLS = new Set([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai'
]);
const VALID_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const NON_OFF_EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const DEFAULT_EFFORT_PRIORITY = ['medium', 'high', 'low', 'xhigh', 'max', 'minimal'];
const OFFICIAL_DEFAULT_TIEBREAK = ['high', 'medium', 'low', 'xhigh', 'max', 'minimal'];
const GEMINI_NATIVE_LEVELS = ['minimal', 'low', 'medium', 'high'];

export function isReasoningSupportedByAllModels(level, models, protocol = 'openai-completions') {
  const lv = String(level || '').trim().toLowerCase();
  const allowed = protocol === 'google-generative-ai' ? GEMINI_NATIVE_LEVELS : NON_OFF_EFFORT_LEVELS;
  if (!lv || lv === 'off' || !allowed.includes(lv)) return false;
  let reasoningModelCount = 0;
  for (const m of Array.isArray(models) ? models : []) {
    const re = m?.reasoningEfforts;
    if (!re || re === false || typeof re !== 'object') continue;
    const keys = Object.keys(re).filter((k) => k !== 'off' && allowed.includes(k));
    if (keys.length === 0) continue;
    reasoningModelCount += 1;
    if (!keys.includes(lv)) return false;
  }
  return reasoningModelCount > 0;
}

export function pickRecommendedDefaultReasoning(models, protocol = 'openai-completions') {
  const allowed = protocol === 'google-generative-ai' ? GEMINI_NATIVE_LEVELS : NON_OFF_EFFORT_LEVELS;
  const officialVotes = new Map();
  const freq = new Map();
  let commonSet = null;
  for (const m of Array.isArray(models) ? models : []) {
    const re = m?.reasoningEfforts;
    if (!re || re === false || typeof re !== 'object') continue;
    const keys = Object.keys(re).filter((k) => k !== 'off' && allowed.includes(k));
    if (keys.length === 0) continue;
    commonSet = commonSet === null
      ? new Set(keys)
      : new Set([...commonSet].filter((k) => keys.includes(k)));
    for (const k of keys) {
      freq.set(k, (freq.get(k) || 0) + 1);
    }
    const defLv = String(m?.defaultReasoning || '').trim().toLowerCase();
    if (defLv && defLv !== 'off' && allowed.includes(defLv) && keys.includes(defLv)) {
      officialVotes.set(defLv, (officialVotes.get(defLv) || 0) + 1);
    }
  }
  // 1. 优先从「所有思考模型共同支持的档位交集」里按模型官方默认票选挑出最稳妥的档位
  if (commonSet && commonSet.size > 0) {
    let bestCommon = '';
    let bestVotes = -1;
    for (const cand of OFFICIAL_DEFAULT_TIEBREAK) {
      if (!commonSet.has(cand)) continue;
      const v = officialVotes.get(cand) || 0;
      if (v > bestVotes) {
        bestVotes = v;
        bestCommon = cand;
      }
    }
    if (bestCommon) return bestCommon;
  }
  // 2. 若各模型无共同交集，则按模型官方默认票选
  if (officialVotes.size > 0) {
    let best = '';
    let bestCount = -1;
    for (const cand of OFFICIAL_DEFAULT_TIEBREAK) {
      const c = officialVotes.get(cand) || 0;
      if (c > bestCount) {
        bestCount = c;
        best = cand;
      }
    }
    if (best && bestCount > 0) return best;
  }
  if (freq.size === 0) return '';
  for (const cand of DEFAULT_EFFORT_PRIORITY) {
    if (freq.has(cand)) return cand;
  }
  return Array.from(freq.keys())[0] || '';
}

function normalizeBaseModelId(rawId) {
  let id = String(rawId || '').trim().toLowerCase();
  // Strip common relay/provider prefixes like "openai/", "anthropic/", "google/", "workbuddy/", etc.
  if (id.includes('/')) {
    const parts = id.split('/').filter(Boolean);
    id = parts[parts.length - 1] || id;
  }
  // Strip common suffix tags like ":free", ":thinking", "@default"
  const clean = id.replace(/[@:].*$/, '').trim();
  return { raw: String(rawId || '').trim(), lower: String(rawId || '').trim().toLowerCase(), tail: id, clean };
}

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/**
 * Extract upstream metadata hints from heterogeneous /models responses
 * (OpenAI, OpenRouter, OneAPI/NewAPI, Anthropic, Gemini, vLLM, etc.).
 */
function extractUpstreamMeta(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const meta = {};

  // Context window candidates
  const cw =
    parsePositiveInt(raw.context_length) ||
    parsePositiveInt(raw.context_window) ||
    parsePositiveInt(raw.contextWindow) ||
    parsePositiveInt(raw.max_context_length) ||
    parsePositiveInt(raw.max_model_len) ||
    parsePositiveInt(raw.max_input_tokens) ||
    parsePositiveInt(raw.input_token_limit) ||
    parsePositiveInt(raw.inputTokenLimit) ||
    parsePositiveInt(raw.limits?.context) ||
    parsePositiveInt(raw.metadata?.context_window) ||
    parsePositiveInt(raw.top_provider?.context_length);
  if (cw > 0) meta.contextWindow = cw;

  // Max output tokens candidates
  const mt =
    parsePositiveInt(raw.max_output_tokens) ||
    parsePositiveInt(raw.maxOutputTokens) ||
    parsePositiveInt(raw.output_token_limit) ||
    parsePositiveInt(raw.outputTokenLimit) ||
    parsePositiveInt(raw.max_tokens) ||
    parsePositiveInt(raw.maxTokens) ||
    parsePositiveInt(raw.max_completion_tokens) ||
    parsePositiveInt(raw.limits?.output) ||
    parsePositiveInt(raw.metadata?.max_tokens) ||
    parsePositiveInt(raw.top_provider?.max_completion_tokens);
  if (mt > 0) meta.maxTokens = mt;

  // Vision / image modality detection from upstream metadata
  const modSources = [
    raw.architecture?.input_modalities,
    raw.input_modalities,
    raw.inputModalities,
    raw.modalities,
    raw.input
  ];
  for (const src of modSources) {
    if (Array.isArray(src) && src.length > 0) {
      const lower = src.map((x) => String(x || '').toLowerCase());
      meta.supportsImage = lower.some((x) => x.includes('image') || x.includes('vision') || x.includes('multimodal'));
      break;
    }
  }
  if (meta.supportsImage === undefined) {
    if (typeof raw.capabilities?.vision === 'boolean') meta.supportsImage = raw.capabilities.vision;
    else if (typeof raw.supports_vision === 'boolean') meta.supportsImage = raw.supports_vision;
    else if (typeof raw.vision === 'boolean') meta.supportsImage = raw.vision;
    else if (typeof raw.architecture?.modality === 'string') {
      meta.supportsImage = /image|vision|multimodal/i.test(raw.architecture.modality);
    }
  }

  // Reasoning / thinking capability & exact effort levels from upstream metadata
  const parseEffortList = (effortsObj, openaiEfforts) => {
    const out = {};
    if (Array.isArray(openaiEfforts) && openaiEfforts.length > 0) {
      for (const rawLv of openaiEfforts) {
        const lv = String(rawLv || '').trim().toLowerCase();
        if (!lv) continue;
        if (lv === 'none' || lv === 'off' || lv === 'disabled') {
          out.off = null;
        } else if (VALID_EFFORT_LEVELS.includes(lv)) {
          out[lv] = lv;
        }
      }
    }
    if (Array.isArray(effortsObj) && effortsObj.length > 0 && Object.keys(out).length === 0) {
      for (const item of effortsObj) {
        if (typeof item === 'string') {
          const lv = item.trim().toLowerCase();
          if (lv === 'none' || lv === 'off') out.off = null;
          else if (VALID_EFFORT_LEVELS.includes(lv)) out[lv] = lv;
        } else if (item && typeof item === 'object') {
          const canon = String(item.canonical || item.id || '').trim().toLowerCase();
          const wireId = String(item.openai_effort || item.canonical || item.id || '').trim().toLowerCase();
          if (canon === 'none' || canon === 'off' || item.id === 'off') {
            out.off = null;
          } else if (VALID_EFFORT_LEVELS.includes(canon)) {
            out[canon] = VALID_EFFORT_LEVELS.includes(wireId) ? wireId : canon;
          }
        }
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  };

  if (raw.reasoning && typeof raw.reasoning === 'object' && !Array.isArray(raw.reasoning)) {
    const parsedEfforts = parseEffortList(raw.reasoning.efforts, raw.reasoning.openai_efforts);
    if (parsedEfforts) {
      meta.upstreamEfforts = parsedEfforts;
      meta.upstreamReasoning = true;
    } else if (raw.reasoning.supported === false || raw.reasoning.enabled === false) {
      meta.upstreamReasoning = false;
    }
  } else if (raw.reasoning === false) {
    meta.upstreamReasoning = false;
  } else if (raw.reasoning === true) {
    meta.upstreamReasoning = true;
  }

  if (!meta.upstreamEfforts && Array.isArray(raw.supported_efforts)) {
    const parsedEfforts = parseEffortList(raw.supported_efforts, raw.supported_efforts);
    if (parsedEfforts) {
      meta.upstreamEfforts = parsedEfforts;
      meta.upstreamReasoning = true;
    }
  }

  const supParams = Array.isArray(raw.supported_parameters)
    ? raw.supported_parameters.map((x) => String(x || '').toLowerCase())
    : [];
  if (supParams.includes('reasoning') || supParams.includes('include_reasoning') || supParams.includes('reasoning_effort')) {
    if (meta.upstreamReasoning === undefined) meta.upstreamReasoning = true;
  }
  if (meta.upstreamReasoning === undefined) {
    if (typeof raw.capabilities?.reasoning === 'boolean') meta.upstreamReasoning = raw.capabilities.reasoning;
    else if (typeof raw.thinking === 'boolean') meta.upstreamReasoning = raw.thinking;
    else if (typeof raw.supports_reasoning === 'boolean') meta.upstreamReasoning = raw.supports_reasoning;
  }

  // Upstream default reasoning effort (if explicitly provided; never accept off/none as default)
  const rawDefaultEffort =
    raw.reasoning?.default_effort ??
    raw.reasoning?.default ??
    raw.reasoning?.default_level ??
    raw.default_reasoning_effort ??
    raw.defaultReasoningEffort ??
    raw.default_effort ??
    raw.default_thinking_level;
  if (typeof rawDefaultEffort === 'string' && rawDefaultEffort.trim()) {
    const lv = rawDefaultEffort.trim().toLowerCase();
    if (NON_OFF_EFFORT_LEVELS.includes(lv)) {
      meta.defaultReasoning = lv;
    }
  }

  if (typeof raw.displayName === 'string' && raw.displayName.trim()) meta.displayName = raw.displayName.trim();
  else if (typeof raw.name === 'string' && raw.name.trim()) meta.displayName = raw.name.trim();

  return meta;
}

/**
 * Filter / adapt reasoningEfforts to strictly obey DSH llm-pi-ai schema rules.
 */
function adaptEffortsForProtocol(efforts, protocol) {
  if (!efforts || efforts === false || typeof efforts !== 'object') return false;
  const isGeminiNative = protocol === 'google-generative-ai';
  const out = {};
  for (const level of VALID_EFFORT_LEVELS) {
    if (!Object.prototype.hasOwnProperty.call(efforts, level)) continue;
    const wire = efforts[level];
    if (isGeminiNative) {
      if (!GEMINI_NATIVE_LEVELS.includes(level)) continue;
      out[level] = level;
    } else if (level === 'off') {
      out.off = wire === null ? null : String(wire || '').trim() || null;
    } else if (typeof wire === 'string' && wire.trim()) {
      out[level] = wire.trim();
    }
  }
  const nonOffKeys = Object.keys(out).filter((k) => k !== 'off');
  return nonOffKeys.length > 0 ? out : false;
}

/**
 * Knowledge-base + upstream-metadata capability & reasoning-effort inference engine.
 */
export function inferModelCapabilities(modelId, rawMeta = null, protocol = 'openai-completions') {
  const { raw, lower, tail, clean } = normalizeBaseModelId(modelId);
  const up = extractUpstreamMeta(rawMeta);

  let supportsImage = false;
  let contextWindow = 128000;
  let maxTokens = 16384;
  let reasoningEfforts = false;
  let defaultReasoning = '';
  let matchedFamily = '';

  // --- 1. OpenAI family (GPT-6.3 / 6.2 / 6.1 / GPT-5 / o3 / o4 / GPT-4) ---
  if (/^gpt-6([.-]|$)|astra-for-law/.test(clean)) {
    supportsImage = true;
    contextWindow = 1000000;
    maxTokens = 128000;
    defaultReasoning = 'medium';
    if (/gpt-6\.1-terra/.test(clean)) {
      reasoningEfforts = { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };
      matchedFamily = 'OpenAI GPT-6.1 Terra (Hybrid)';
    } else if (/gpt-6\.3/.test(clean)) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };
      matchedFamily = 'OpenAI GPT-6.3 Astra (1M)';
    } else {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };
      matchedFamily = 'OpenAI GPT-6 / 6.2 (Astra/Sol)';
    }
  } else if (/^gpt-5([.-]|$)/.test(clean)) {
    supportsImage = true;
    contextWindow = /gpt-5\.[234]|codex/.test(clean) ? 400000 : 272000;
    maxTokens = 128000;
    defaultReasoning = /gpt-5-pro/.test(clean) ? 'high' : 'medium';
    if (/gpt-5\.[234]|gpt-5-pro|codex/.test(clean)) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' };
      matchedFamily = 'OpenAI GPT-5.2+ / Codex';
    } else {
      reasoningEfforts = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' };
      matchedFamily = 'OpenAI GPT-5';
    }
  } else if (/^o[34](-|$)/.test(clean)) {
    supportsImage = true;
    contextWindow = 200000;
    maxTokens = 100000;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
    defaultReasoning = 'medium';
    matchedFamily = 'OpenAI o3 / o4 Reasoning';
  } else if (/^o1(-|$)/.test(clean)) {
    supportsImage = !/o1-mini/.test(clean);
    contextWindow = /o1-mini/.test(clean) ? 128000 : 200000;
    maxTokens = /o1-mini/.test(clean) ? 65536 : 100000;
    reasoningEfforts = /o1-mini/.test(clean) ? false : { low: 'low', medium: 'medium', high: 'high' };
    defaultReasoning = /o1-mini/.test(clean) ? '' : 'medium';
    matchedFamily = 'OpenAI o1';
  } else if (/^gpt-4\.1/.test(clean)) {
    supportsImage = true;
    contextWindow = 1047576;
    maxTokens = 32768;
    reasoningEfforts = false;
    matchedFamily = 'OpenAI GPT-4.1';
  } else if (/^gpt-4o/.test(clean) || /^chatgpt-4o/.test(clean)) {
    supportsImage = true;
    contextWindow = 128000;
    maxTokens = 16384;
    reasoningEfforts = false;
    matchedFamily = 'OpenAI GPT-4o';
  } else if (/^gpt-4/.test(clean)) {
    supportsImage = /vision|turbo/.test(clean);
    contextWindow = 128000;
    maxTokens = 8192;
    reasoningEfforts = false;
    matchedFamily = 'OpenAI GPT-4';
  }
  // --- 2. Anthropic Claude family (5.5 / Fable 5.2 / 4.6 / 4.5 / 3.7 / 3.5) ---
  else if (/claude/.test(clean)) {
    supportsImage = true;
    const is5x = /5[.-][25]|fable-5|opus-5|sonnet-5|haiku-5/.test(clean);
    const is46 = /4[.-]6|opus-4-6|sonnet-4-6/.test(clean);
    const is45 = /4[.-]5|opus-4-5|sonnet-4-5|haiku-4-5/.test(clean);
    const is4x = /claude-(?:opus|sonnet|haiku)-4|claude-4/.test(clean);
    const is37 = /3[.-]7/.test(clean);
    contextWindow = is5x || /1m/.test(clean) ? 1000000 : 200000;
    maxTokens = is5x || is46 ? 128000 : is45 || is4x || is37 ? 64000 : 8192;
    if (is5x) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };
      defaultReasoning = 'high';
      matchedFamily = 'Anthropic Claude 5.x / Fable 5.2';
    } else if (is46) {
      reasoningEfforts = { off: null, low: 'low', medium: 'medium', high: 'high', max: 'max' };
      defaultReasoning = 'high';
      matchedFamily = 'Anthropic Claude 4.6 (Adaptive Thinking)';
    } else if (is45 || is4x || is37) {
      reasoningEfforts = { off: null, low: 'low', medium: 'medium', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = 'Anthropic Claude 3.7 / 4.x (Extended Thinking)';
    } else {
      reasoningEfforts = false;
      matchedFamily = 'Anthropic Claude 3.5';
    }
  }
  // --- 3. Google Gemini family (4 Neon/Hydrogen/Carbon/Argon / 3.8 / 3 / 2.5 / 2.0) ---
  else if (/gemini/.test(clean)) {
    supportsImage = true;
    contextWindow = 1048576;
    maxTokens = 65536;
    if (/gemini-4/.test(clean)) {
      defaultReasoning = 'high';
      if (/neon|hydrogen/.test(clean)) {
        reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' };
        matchedFamily = 'Google Gemini 4 Neon / Hydrogen';
      } else {
        reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
        matchedFamily = 'Google Gemini 4 Carbon / Argon';
      }
    } else if (/gemini-3\.8/.test(clean)) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = 'Google Gemini 3.8';
    } else if (/gemini-3/.test(clean)) {
      defaultReasoning = 'high';
      if (/flash/.test(clean)) {
        reasoningEfforts = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' };
        matchedFamily = 'Google Gemini 3 Flash';
      } else {
        reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
        matchedFamily = 'Google Gemini 3 Pro';
      }
    } else if (/gemini-2\.5/.test(clean)) {
      if (/flash/.test(clean)) {
        reasoningEfforts = { off: null, low: 'low', medium: 'medium', high: 'high' };
        defaultReasoning = 'medium';
        matchedFamily = 'Google Gemini 2.5 Flash';
      } else {
        reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
        defaultReasoning = 'high';
        matchedFamily = 'Google Gemini 2.5 Pro';
      }
    } else if (/thinking/.test(clean)) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = 'Google Gemini Thinking';
    } else {
      reasoningEfforts = false;
      matchedFamily = 'Google Gemini 2.0 / Legacy';
    }
  }
  // --- 4. DeepSeek family (V4.1 Flash 1214 / V4.1 / V4 / R1 / V3.2 / Chat) ---
  else if (/deepseek/.test(clean)) {
    const isV4 = /v4([.-]|$)|deepseek-flash/.test(clean);
    supportsImage = isV4 || /vl|vision|omni/.test(clean);
    contextWindow = isV4 ? 1000000 : /v3\.[12]|r1-0528|reasoner|chat/.test(clean) ? 131072 : 65536;
    maxTokens = isV4 ? 128000 : /reasoner|r1|v3\.[12]/.test(clean) ? 65536 : 8192;
    if (isV4) {
      reasoningEfforts = { off: null, low: 'low', high: 'high', max: 'max' };
      defaultReasoning = 'high';
      matchedFamily = /1214/.test(clean) ? 'DeepSeek V4.1 Flash 1214 (1M)' : 'DeepSeek V4.1 / V4 (1M)';
    } else if (/reasoner|r1/.test(clean)) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = 'DeepSeek R1 / Reasoner';
    } else if (/v3\.[12]|thinking/.test(clean)) {
      reasoningEfforts = { off: null, low: 'low', medium: 'medium', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = 'DeepSeek V3.1+ / Hybrid Thinking';
    } else {
      reasoningEfforts = false;
      matchedFamily = 'DeepSeek Chat / Coder';
    }
  }
  // --- 5. Qwen / QwQ / QVQ / Qoder aliases ---
  else if (/qwen|qwq|qvq|^qmodel|^qfmodel/.test(clean)) {
    const isNext1M = /qwen-?3\.[89]|qwen-?4([.-]|$)|^qmodel|^qfmodel/.test(clean);
    const isQwen4Hybrid = /qwen-?4.*(?:35b|a3b)/.test(clean);
    supportsImage = /vl|omni|qvq|qwen-?3\.[56789]|qwen-?4|^qmodel|^qfmodel|vision/.test(clean);
    contextWindow = isNext1M ? 1000000 : 131072;
    maxTokens = isNext1M ? 65536 : /qwen3|qwq|qvq/.test(clean) ? 32768 : 8192;
    if (isQwen4Hybrid) {
      reasoningEfforts = { off: null, low: 'low', high: 'high', xhigh: 'xhigh' };
      defaultReasoning = 'high';
      matchedFamily = 'Qwen4 35B A3B (Hybrid 1M)';
    } else if (isNext1M) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' };
      defaultReasoning = 'high';
      matchedFamily = 'Qwen 3.8 / 4 Max (1M)';
    } else if (/qwq|qvq|thinking/.test(clean)) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = 'Qwen QwQ / Thinking';
    } else if (/qwen-?3/.test(clean) && !/instruct/.test(clean)) {
      reasoningEfforts = { off: null, low: 'low', medium: 'medium', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = 'Qwen 3 (Hybrid Thinking)';
    } else {
      reasoningEfforts = false;
      matchedFamily = 'Qwen Instruct / Coder';
    }
  }
  // --- 6. Zhipu GLM / Quasar / Qoder aliases ---
  else if (/glm|^gmodel$|^gfmodel$|quasar-1/.test(clean)) {
    const isGlm5 = /glm-?5([.-]|$)|^gmodel$|^gfmodel$|quasar-1/.test(clean);
    supportsImage = /v\b|4v|4\.5v|4\.6v|vision|omni/.test(clean) || isGlm5;
    contextWindow = isGlm5 ? 1000000 : /glm-?4\.[567]/.test(clean) ? 200000 : 128000;
    maxTokens = isGlm5 ? 128000 : /glm-?4\.[567]/.test(clean) ? 65536 : 16384;
    if (isGlm5) {
      reasoningEfforts = { low: 'low', high: 'high', max: 'max' };
      defaultReasoning = 'high';
      matchedFamily = /quasar/.test(clean) ? 'Quasar 1.2 (GLM-5.3 Based)' : 'Zhipu GLM-5.3 / 5.4 (1M)';
    } else if (/glm-?4\.[567]|z1|thinking/.test(clean)) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = 'Zhipu GLM-4.5+';
    } else {
      reasoningEfforts = false;
      matchedFamily = 'Zhipu GLM';
    }
  }
  // --- 7. Moonshot / Kimi family ---
  else if (/kimi|moonshot/.test(clean)) {
    const isK3 = /k3([.-]|$)/.test(clean);
    supportsImage = isK3 || /k2\.5|vision|vl|omni/.test(clean);
    contextWindow = isK3 ? 1000000 : /k2|k1\.5/.test(clean) ? 262144 : 131072;
    maxTokens = isK3 || /k2|k1\.5/.test(clean) ? 65536 : 16384;
    if (isK3) {
      reasoningEfforts = { low: 'low', high: 'high', max: 'max' };
      defaultReasoning = 'high';
      matchedFamily = 'Kimi K3.1 / K3 (1M)';
    } else if (/k2\.5|thinking|k1\.5/.test(clean)) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = 'Kimi K2.5 / Thinking';
    } else {
      reasoningEfforts = false;
      matchedFamily = 'Moonshot / Kimi';
    }
  }
  // --- 8. MiniMax family (M4 / M3.1 / M3 / M2 / M1) ---
  else if (/minimax/.test(clean)) {
    const isM4 = /m4([.-]|$)/.test(clean);
    const isM3 = /m3([.-]|$)/.test(clean);
    supportsImage = isM4 || isM3 || /vl|vision|m2\.5|m2\.7/.test(clean);
    contextWindow = isM4 || isM3 ? 1000000 : /m1|m2/.test(clean) ? 204800 : 131072;
    maxTokens = isM4 || isM3 ? 128000 : 65536;
    if (isM4) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };
      defaultReasoning = 'high';
      matchedFamily = 'MiniMax-M4 (1M)';
    } else if (isM3) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };
      defaultReasoning = 'high';
      matchedFamily = 'MiniMax M3.1 / M3 (1M)';
    } else if (/m1|m2|thinking|reason/.test(clean)) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = 'MiniMax M1 / M2';
    } else {
      reasoningEfforts = false;
      matchedFamily = 'MiniMax';
    }
  }
  // --- 9. Meta Muse / Microsoft MAI / Mistral / InclusionAI Ling / Baidu ERNIE / New 2026-12 Models ---
  else if (/muse-(?:ember|spark|wonder)/.test(clean)) {
    supportsImage = true;
    contextWindow = 1000000;
    maxTokens = 128000;
    reasoningEfforts = /spark/.test(clean)
      ? { high: 'high', xhigh: 'xhigh' }
      : { high: 'high', xhigh: 'xhigh', max: 'max' };
    defaultReasoning = 'high';
    matchedFamily = /ember/.test(clean) ? 'Meta Muse Ember 1.1 (1M)' : 'Meta Muse Wonder / Spark';
  } else if (/mai-code/.test(clean)) {
    supportsImage = false;
    contextWindow = 256000;
    maxTokens = 65536;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', max: 'max' };
    defaultReasoning = 'high';
    matchedFamily = 'Microsoft MAI Code 2.1';
  } else if (/mistral|pixtral|codestral/.test(clean)) {
    const isLarge4 = /mistral-large-4/.test(clean);
    supportsImage = isLarge4 || /pixtral|vision|multimodal/.test(clean);
    contextWindow = isLarge4 ? 256000 : 128000;
    maxTokens = isLarge4 ? 65536 : 32768;
    reasoningEfforts = isLarge4 ? { medium: 'medium', high: 'high' } : false;
    defaultReasoning = isLarge4 ? 'high' : '';
    matchedFamily = isLarge4 ? 'Mistral Large 4' : 'Mistral';
  } else if (/ling-?3|lingsante/.test(clean)) {
    supportsImage = /vl|vision|omni/.test(clean);
    contextWindow = 256000;
    maxTokens = 65536;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
    matchedFamily = 'InclusionAI Ling 3.2';
  } else if (/ernie-?5/.test(clean)) {
    supportsImage = true;
    contextWindow = 256000;
    maxTokens = 65536;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
    matchedFamily = 'Baidu ERNIE 5.5';
  } else if (/amazon-ergo|nova-?2/.test(clean)) {
    supportsImage = true;
    contextWindow = 256000;
    maxTokens = 65536;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
    matchedFamily = 'Amazon Ergo / Nova';
  } else if (/inkling-?2/.test(clean)) {
    supportsImage = true;
    contextWindow = 256000;
    maxTokens = 65536;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
    matchedFamily = 'Thinking Machines Inkling 2';
  } else if (/reflection-beam|beam-2/.test(clean)) {
    supportsImage = false;
    contextWindow = 256000;
    maxTokens = 65536;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
    matchedFamily = 'Reflection Beam 2.0';
  } else if (/nex-n3/.test(clean)) {
    supportsImage = false;
    contextWindow = 256000;
    maxTokens = 65536;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', max: 'max' };
    matchedFamily = 'Nex N3-Flash';
  } else if (/solar-mini-4|solar-pro/.test(clean)) {
    supportsImage = false;
    contextWindow = 131072;
    maxTokens = 32768;
    reasoningEfforts = false;
    matchedFamily = 'Upstage Solar 4.5';
  } else if (/minicpm5|minicpm-?v/.test(clean)) {
    supportsImage = true;
    contextWindow = 131072;
    maxTokens = 32768;
    reasoningEfforts = false;
    matchedFamily = 'OpenBMB MiniCPM5';
  } else if (/nanbeige|lfm3|joyai/.test(clean)) {
    supportsImage = /vl|vision|joyai/.test(clean);
    contextWindow = 131072;
    maxTokens = 32768;
    reasoningEfforts = false;
    matchedFamily = /joyai/.test(clean) ? 'JoyAI-VL' : /lfm3/.test(clean) ? 'Liquid LFM3' : 'Nanbeige 4.3';
  }
  // --- 10. Hunyuan / Step / MiMo / Doubao / SenseNova / Nemotron / Spark / Pangu / Grok / Specials ---
  else if (/hy4|hunyuan-?4/.test(clean)) {
    supportsImage = true;
    contextWindow = /preview|flash/.test(clean) ? 1000000 : 960000;
    maxTokens = 64000;
    reasoningEfforts = { high: 'high' };
    matchedFamily = /flash/.test(clean) ? 'Tencent Hy4 Flash' : 'Tencent Hy4';
  } else if (/step-?5/.test(clean)) {
    supportsImage = true;
    contextWindow = 1000000;
    maxTokens = 64000;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };
    matchedFamily = 'StepFun Step-5 (1M)';
  } else if (/mimo/.test(clean)) {
    supportsImage = /v2\.6|vl|vision/.test(clean);
    contextWindow = /pro/.test(clean) ? 1000000 : 200000;
    maxTokens = /pro/.test(clean) ? 128000 : 32768;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
    matchedFamily = 'Xiaomi MiMo v2.6';
  } else if (/sensenova/.test(clean)) {
    supportsImage = true;
    contextWindow = 256000;
    maxTokens = 64000;
    reasoningEfforts = { high: 'high' };
    matchedFamily = 'SenseNova 6.8';
  } else if (/nemotron/.test(clean)) {
    supportsImage = /vl|vision/.test(clean);
    contextWindow = 262144;
    maxTokens = 32768;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
    matchedFamily = 'NVIDIA Nemotron 3.5';
  } else if (/openpangu|pangu/.test(clean)) {
    supportsImage = /vl|vision/.test(clean);
    contextWindow = 131072;
    maxTokens = 32768;
    reasoningEfforts = { high: 'high' };
    matchedFamily = 'Huawei OpenPangu 2.1';
  } else if (/spark-?x/.test(clean)) {
    supportsImage = /x2|vl|vision/.test(clean);
    contextWindow = 131072;
    maxTokens = 32768;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
    matchedFamily = 'iFlytek Spark X';
  } else if (/space-bunny/.test(clean)) {
    supportsImage = true;
    contextWindow = 1000000;
    maxTokens = 128000;
    reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };
    matchedFamily = 'Space Bunny (1M)';
  } else if (/quick-answer/.test(clean)) {
    supportsImage = true;
    contextWindow = 128000;
    maxTokens = 16384;
    reasoningEfforts = false;
    matchedFamily = 'WorkBuddy Quick Answer';
  } else if (/grok/.test(clean)) {
    supportsImage = /grok-[234]|vision/.test(clean);
    const is47 = /grok-4\.[56789]/.test(clean);
    contextWindow = is47 ? 500000 : /grok-4/.test(clean) ? 256000 : 131072;
    maxTokens = is47 ? 128000 : 32768;
    if (is47) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' };
      defaultReasoning = 'high';
      matchedFamily = 'xAI Grok 4.7 (500K)';
    } else if (/grok-3-mini|grok-4|reason|think/.test(clean)) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = 'xAI Grok Reasoning';
    } else {
      reasoningEfforts = false;
      matchedFamily = 'xAI Grok';
    }
  } else if (/doubao|seed/.test(clean)) {
    const isSeed21Pro = /seed-?2[.-]1-?pro/.test(clean);
    const isSeedream = /seedream/.test(clean);
    supportsImage = true;
    contextWindow = isSeed21Pro ? 1000000 : 256000;
    maxTokens = isSeed21Pro ? 64000 : 32768;
    if (isSeedream) {
      reasoningEfforts = false;
      matchedFamily = 'Doubao Seedream (Image Gen)';
    } else if (/seed-?2|seed-?1\.6|thinking|1\.6|2\.0|2\.1/.test(clean)) {
      reasoningEfforts = { low: 'low', high: 'high' };
      defaultReasoning = 'high';
      matchedFamily = isSeed21Pro ? 'Doubao Seed 2.1 Pro (1M)' : 'Doubao Seed Thinking';
    } else {
      reasoningEfforts = false;
      matchedFamily = 'Doubao';
    }
  }
  // --- 11. Meta Llama / Generic ---
  else if (/llama-4|maverick|scout/.test(clean)) {
    supportsImage = true;
    contextWindow = 1048576;
    maxTokens = 32768;
    reasoningEfforts = false;
    matchedFamily = 'Meta Llama 4';
  } else {
    // Generic heuristic fallback for unknown / relay-specific models
    supportsImage = /(?:^|[-_/])(vl|vision|omni|multimodal|4o|pixtral|llava)(?:[-_/]|$)/i.test(lower);
    if (/(thinking|reasoner|reasoning|\br1\b|\bqwq\b|\bo1\b|\bo3\b|\bo4\b)/i.test(lower) || /:thinking/i.test(tail)) {
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
      matchedFamily = '通用思考模型特征匹配';
    } else {
      matchedFamily = '通用模型默认推断';
    }
  }

  // 非思考参数（图片支持、上下文窗口、最大输出）优先参考上游元数据；
  // 思考档位与默认档位严格优先按模型本身已知规格识别和使用，仅在未知模型时回退上游元数据。
  const hasKnownModelSpec =
    matchedFamily !== '通用模型默认推断' && matchedFamily !== '通用思考模型特征匹配';
  if (typeof up.supportsImage === 'boolean') supportsImage = up.supportsImage;
  if (up.contextWindow && up.contextWindow >= 1024) contextWindow = up.contextWindow;
  if (up.maxTokens && up.maxTokens >= 256) maxTokens = up.maxTokens;
  if (!hasKnownModelSpec) {
    if (up.upstreamEfforts) {
      reasoningEfforts = up.upstreamEfforts;
    } else if (up.upstreamReasoning === true && !reasoningEfforts) {
      // 上游未明确提供 off 时绝不自动添加 off
      reasoningEfforts = { low: 'low', medium: 'medium', high: 'high' };
    } else if (up.upstreamReasoning === false) {
      reasoningEfforts = false;
    }
  }

  const finalEfforts = adaptEffortsForProtocol(reasoningEfforts, protocol);
  const allowedDef = protocol === 'google-generative-ai' ? GEMINI_NATIVE_LEVELS : NON_OFF_EFFORT_LEVELS;
  const effortKeys = finalEfforts && typeof finalEfforts === 'object' ? Object.keys(finalEfforts) : [];
  let finalDefaultReasoning = '';
  const defaultCandidates = hasKnownModelSpec
    ? [defaultReasoning, up.defaultReasoning]
    : [up.defaultReasoning, defaultReasoning];
  for (const cand of defaultCandidates) {
    const lv = String(cand || '').trim().toLowerCase();
    if (lv && lv !== 'off' && allowedDef.includes(lv) && effortKeys.includes(lv)) {
      finalDefaultReasoning = lv;
      break;
    }
  }
  if (!finalDefaultReasoning && effortKeys.length > 0) {
    for (const cand of OFFICIAL_DEFAULT_TIEBREAK) {
      if (allowedDef.includes(cand) && effortKeys.includes(cand)) {
        finalDefaultReasoning = cand;
        break;
      }
    }
  }
  const input = supportsImage ? ['text', 'image'] : ['text'];
  const hasUpCw = Boolean(up.contextWindow && up.contextWindow >= 1024);
  const hasUpImg = typeof up.supportsImage === 'boolean';
  const hasUpReason = Boolean(up.upstreamEfforts) || typeof up.upstreamReasoning === 'boolean';
  const upFieldCount = (hasUpCw ? 1 : 0) + (hasUpImg ? 1 : 0) + (hasUpReason ? 1 : 0);

  const missingFields = [];
  if (!hasUpCw) missingFields.push('上下文');
  if (!hasUpImg) missingFields.push('图片支持');
  if (!hasUpReason) missingFields.push('思考档位');

  let metaStatus = 'full';
  let metaWarning = '';
  let metaBadge = '';
  if (upFieldCount === 0) {
    if (matchedFamily === '通用模型默认推断') {
      metaStatus = 'none';
      metaWarning = '上游无元数据（默认兜底）';
    } else {
      metaStatus = 'fallback';
      metaBadge = '模型库推断';
    }
  } else if (missingFields.length > 0) {
    metaStatus = 'partial';
    metaWarning = `上游缺${missingFields.join('/')}`;
  } else {
    metaBadge = '上游实读';
  }

  const confidence = upFieldCount >= 2 || matchedFamily !== '通用模型默认推断' ? 'high' : 'heuristic';

  return {
    id: raw,
    name: up.displayName || raw,
    contextWindow,
    maxTokens,
    input,
    reasoningEfforts: finalEfforts,
    defaultReasoning: finalDefaultReasoning,
    autoDetected: true,
    confidence,
    metaStatus,
    metaBadge,
    metaWarning,
    missingFields,
    matchedModel: matchedFamily,
    detectedReason: upFieldCount > 0 ? `${matchedFamily} + 上游元数据` : `模型库匹配：${matchedFamily}`
  };
}

/**
 * 仅读取上游 /models 返回的真实元数据，绝不使用内置模型库默认值覆盖。
 */
export function inferUpstreamOnlyCapabilities(modelId, rawMeta = null, protocol = 'openai-completions') {
  const { raw } = normalizeBaseModelId(modelId);
  const up = extractUpstreamMeta(rawMeta);
  const hasUpCw = Boolean(up.contextWindow && up.contextWindow >= 1024);
  const hasUpMt = Boolean(up.maxTokens && up.maxTokens >= 256);
  const hasUpImg = typeof up.supportsImage === 'boolean';
  const hasUpReason = Boolean(up.upstreamEfforts) || typeof up.upstreamReasoning === 'boolean';

  const upstreamFields = [];
  const missingFields = [];
  if (hasUpCw) upstreamFields.push('上下文'); else missingFields.push('上下文');
  if (hasUpMt) upstreamFields.push('最大输出');
  if (hasUpImg) upstreamFields.push('图片支持'); else missingFields.push('图片支持');
  if (hasUpReason) upstreamFields.push('思考档位'); else missingFields.push('思考档位');

  let reasoningEfforts;
  if (up.upstreamEfforts) {
    reasoningEfforts = adaptEffortsForProtocol(up.upstreamEfforts, protocol);
  } else if (up.upstreamReasoning === true) {
    // 上游仅返回 reasoning: true 未提供 off 时绝不添加 off
    reasoningEfforts = adaptEffortsForProtocol({ low: 'low', medium: 'medium', high: 'high' }, protocol);
  } else if (up.upstreamReasoning === false) {
    reasoningEfforts = false;
  }

  return {
    id: raw,
    source: 'upstream',
    name: up.displayName || undefined,
    contextWindow: hasUpCw ? up.contextWindow : undefined,
    maxTokens: hasUpMt ? up.maxTokens : undefined,
    input: hasUpImg ? (up.supportsImage ? ['text', 'image'] : ['text']) : undefined,
    reasoningEfforts,
    defaultReasoning:
      up.defaultReasoning &&
      reasoningEfforts &&
      typeof reasoningEfforts === 'object' &&
      Object.prototype.hasOwnProperty.call(reasoningEfforts, up.defaultReasoning)
        ? up.defaultReasoning
        : '',
    autoDetected: true,
    matchedModel: '',
    upstreamFields,
    missingFields,
    metaWarning: missingFields.length > 0 ? `上游未返回${missingFields.join('/')}（已保留原值）` : '',
    detectedReason: upstreamFields.length > 0
      ? `仅上游实读（${upstreamFields.join('/')}）`
      : '仅上游实读（上游未返回扩展字段）'
  };
}

function buildModelsEndpoints(baseURL, protocol) {
  const clean = String(baseURL || '').trim().replace(/\/+$/, '');
  if (!clean) return [];
  if (protocol === 'google-generative-ai') {
    if (/\/v1beta$/i.test(clean) || /\/v1$/i.test(clean)) return [`${clean}/models`];
    return [`${clean}/v1beta/models`, `${clean}/models`];
  }
  if (protocol === 'anthropic-messages') {
    if (/\/v1$/i.test(clean)) return [`${clean}/models`];
    return [`${clean}/v1/models`, `${clean}/models`];
  }
  if (/\/v1$/i.test(clean)) return [`${clean}/models`];
  return [`${clean}/models`, `${clean}/v1/models`];
}

async function fetchUpstreamModels({ baseURL, protocol, apiKey }) {
  const endpoints = buildModelsEndpoints(baseURL, protocol);
  if (endpoints.length === 0) throw new Error('请先填写有效的 API 地址 (Base URL)');
  let lastErr = '无法连接上游模型列表接口';

  for (const rawUrl of endpoints) {
    let url = rawUrl;
    const headers = { Accept: 'application/json' };
    if (apiKey) {
      if (protocol === 'google-generative-ai') {
        url += (url.includes('?') ? '&' : '?') + `key=${encodeURIComponent(apiKey)}`;
      } else if (protocol === 'anthropic-messages') {
        headers['x-api-key'] = apiKey;
        headers['anthropic-version'] = '2023-06-01';
      } else {
        headers.Authorization = `Bearer ${apiKey}`;
      }
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const resp = await fetch(url, { method: 'GET', headers, signal: ctrl.signal });
      clearTimeout(timer);
      if (!resp.ok) {
        lastErr = `HTTP ${resp.status} (${rawUrl})`;
        continue;
      }
      const json = await resp.json();
      const rawList = Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json?.models)
          ? json.models
          : Array.isArray(json)
            ? json
            : [];
      if (rawList.length === 0) {
        lastErr = `上游返回空模型列表 (${rawUrl})`;
        continue;
      }

      const dedup = new Map();
      const rawById = new Map();
      for (const item of rawList) {
        let id = '';
        if (typeof item === 'string') id = item.trim();
        else if (item && typeof item === 'object') {
          id = String(item.id || item.name || '').trim();
          if (protocol === 'google-generative-ai' && id.startsWith('models/')) {
            id = id.slice('models/'.length);
          }
        }
        if (!id || dedup.has(id)) continue;
        const rawObj = typeof item === 'object' ? item : null;
        rawById.set(id, rawObj);
        dedup.set(id, inferModelCapabilities(id, rawObj, protocol));
      }
      return {
        endpoint: rawUrl,
        models: Array.from(dedup.values()),
        rawById
      };
    } catch (err) {
      clearTimeout(timer);
      lastErr = `${err?.name === 'AbortError' ? '请求超时 (12s)' : err?.message || String(err)} (${rawUrl})`;
    }
  }
  throw new Error(lastErr);
}

let boundSettingsSvc = null;
let boundCredentialsSvc = null;

function getSettingsService(ctx) {
  if (boundSettingsSvc) return boundSettingsSvc;
  try {
    if (typeof ctx?.get === 'function') {
      const s = ctx.get('settings');
      if (s) return s;
    }
  } catch {}
  return null;
}

function getCredentialsService(ctx) {
  if (boundCredentialsSvc) return boundCredentialsSvc;
  try {
    if (typeof ctx?.get === 'function') {
      const c = ctx.get('credentials');
      if (c) return c;
    }
  } catch {}
  return null;
}

async function readLlmPiAiSection(ctx) {
  const settings = getSettingsService(ctx);
  if (!settings || typeof settings.describe !== 'function') {
    throw new Error('当前宿主尚未就绪 settings 服务，请稍后点刷新重试');
  }
  const desc = await settings.describe();
  let target = null;
  if (Array.isArray(desc)) {
    target = desc.find((s) => s && (s.ns === LLM_PI_AI_NS || s.name === LLM_PI_AI_NS || s.id === LLM_PI_AI_NS));
  } else if (desc && typeof desc === 'object') {
    if (desc[LLM_PI_AI_NS] && typeof desc[LLM_PI_AI_NS] === 'object') {
      target = desc[LLM_PI_AI_NS];
    } else {
      const list = Array.isArray(desc.namespaces)
        ? desc.namespaces
        : Array.isArray(desc.sections)
          ? desc.sections
          : Object.entries(desc).map(([k, v]) => (v && typeof v === 'object' ? { ns: k, ...v } : null)).filter(Boolean);
      target = list.find((s) => s && (s.ns === LLM_PI_AI_NS || s.name === LLM_PI_AI_NS || s.id === LLM_PI_AI_NS));
    }
  }
  if (!target) {
    return { revision: undefined, providers: {} };
  }
  const value = target.value || target.section || target.data || target.config || {};
  return {
    revision: target.revision,
    providers: value && typeof value.providers === 'object' && value.providers ? value.providers : {}
  };
}

function readCredentialRefFromFile(refName) {
  if (!refName) return '';
  try {
    const home = (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim())
      ? process.env.DSH_HOME.trim()
      : path.join(os.homedir(), '.dsh');
    const credPath = path.join(home, '.credentials.yaml');
    if (!fs.existsSync(credPath)) return '';
    const txt = fs.readFileSync(credPath, 'utf-8');
    const refsIdx = txt.indexOf('\nrefs:');
    const section = refsIdx !== -1 ? txt.slice(refsIdx) : txt;
    const escaped = refName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = section.match(new RegExp(`^  ${escaped}:[ \\t]*(.+)$`, 'm'));
    if (!m) return '';
    let val = m[1].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    return val.trim();
  } catch {
    return '';
  }
}

async function resolveStoredCredentialValue(ctx, refName) {
  if (!refName) return '';
  const creds = getCredentialsService(ctx);
  if (creds) {
    try {
      if (typeof creds.get === 'function') {
        const v = await creds.get(refName);
        if (typeof v === 'string' && v.trim()) return v.trim();
        if (v && typeof v.value === 'string' && v.value.trim()) return v.value.trim();
      }
    } catch {}
    try {
      if (typeof creds.resolve === 'function') {
        const v = await creds.resolve(refName);
        if (typeof v === 'string' && v.trim()) return v.trim();
        if (v && typeof v.value === 'string' && v.value.trim()) return v.value.trim();
      }
    } catch {}
  }
  if (process.env[refName] && String(process.env[refName]).trim()) {
    return String(process.env[refName]).trim();
  }
  return readCredentialRefFromFile(refName);
}

async function describeStoredCredential(ctx, refName) {
  if (!refName) return { configured: false, masked: '' };
  const creds = getCredentialsService(ctx);
  try {
    if (creds && typeof creds.describe === 'function') {
      const info = await creds.describe(refName);
      if (info && typeof info === 'object') {
        return {
          configured: Boolean(info.configured || info.present || info.hasValue),
          masked: typeof info.masked === 'string' ? info.masked : ''
        };
      }
    }
  } catch {}
  const val = await resolveStoredCredentialValue(ctx, refName);
  if (!val) return { configured: false, masked: '' };
  const masked = val.length > 8 ? `${val.slice(0, 4)}•••${val.slice(-4)}` : '••••';
  return { configured: true, masked };
}

function sanitizeProviderForSave(input) {
  const rawId = String(input?.id || '').trim().toLowerCase();
  if (!ROUTE_PATTERN.test(rawId)) {
    throw new Error('供应商 ID 需为小写字母开头，仅含小写字母、数字和连字符（如 my-openai）');
  }
  const api = String(input?.api || 'openai-completions').trim();
  if (!VALID_PROTOCOLS.has(api)) {
    throw new Error(`不支持的协议类型: ${api}`);
  }
  const baseURL = String(input?.baseURL || '').trim();
  if (!/^https?:\/\//i.test(baseURL)) {
    throw new Error('API 地址必须以 http:// 或 https:// 开头');
  }
  const displayName = String(input?.displayName || rawId).trim();
  const apiKeyEnv = String(input?.apiKeyEnv || `${rawId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`).trim();
  if (!/^[A-Z][A-Z0-9_]*$/.test(apiKeyEnv)) {
    throw new Error('凭据引用名需为大写字母、数字和下划线（如 MY_API_KEY）');
  }

  const rawModels = Array.isArray(input?.models) ? input.models : [];
  if (rawModels.length === 0) {
    throw new Error('请至少选择或添加 1 个模型');
  }

  const models = [];
  const seen = new Set();
  for (const m of rawModels) {
    const mid = String(m?.id || '').trim();
    if (!mid || seen.has(mid)) continue;
    seen.add(mid);

    const cleanModel = {
      id: mid,
      name: String(m?.name || mid).trim() || mid,
      contextWindow: Math.max(1024, parsePositiveInt(m?.contextWindow) || 128000),
      maxTokens: Math.max(256, parsePositiveInt(m?.maxTokens) || 16384),
      input: Array.isArray(m?.input) && m.input.includes('image') ? ['text', 'image'] : ['text']
    };

    const efforts = adaptEffortsForProtocol(m?.reasoningEfforts, api);
    if (efforts) {
      cleanModel.reasoningEfforts = efforts;
    } else if (m?.reasoningEfforts === false) {
      cleanModel.reasoningEfforts = false;
    }

    models.push(cleanModel);
  }

  const allowedDefaultLevels = api === 'google-generative-ai' ? GEMINI_NATIVE_LEVELS : NON_OFF_EFFORT_LEVELS;
  const rawReasoning = typeof input?.reasoning === 'string' ? input.reasoning.trim().toLowerCase() : '';
  // 默认推理档位绝不给 off，且必须被当前供应商下全部思考模型支持；不兼容时自动按模型本身规格纠正
  let defaultReasoning = '';
  if (allowedDefaultLevels.includes(rawReasoning) && isReasoningSupportedByAllModels(rawReasoning, models, api)) {
    defaultReasoning = rawReasoning;
  } else if (models.some((m) => m.reasoningEfforts && m.reasoningEfforts !== false)) {
    const inferredForDefault = models.map((m) => ({
      reasoningEfforts: m.reasoningEfforts,
      defaultReasoning: inferModelCapabilities(m.id, null, api).defaultReasoning || ''
    }));
    defaultReasoning = pickRecommendedDefaultReasoning(inferredForDefault, api);
  }

  const providerConfig = {
    displayName,
    apiKeyEnv,
    api,
    baseURL,
    models
  };
  if (defaultReasoning) {
    providerConfig.reasoning = defaultReasoning;
  }

  return {
    id: rawId,
    apiKeyEnv,
    clearReasoning: !defaultReasoning,
    providerConfig
  };
}

export function registerModelManager(ctx, { registerRoute, withRequestGuard, setCors, readJsonBody, sendJson }) {
  if (typeof registerRoute !== 'function') return;

  // Bind optional Cordis services properly via ctx.inject so accessing them never triggers
  // "cannot get property without inject" and never blocks main plugin startup.
  if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['settings'], (subCtx) => {
        boundSettingsSvc = typeof subCtx.get === 'function' ? subCtx.get('settings') : subCtx.settings;
        if (typeof subCtx.on === 'function') {
          subCtx.on('dispose', () => { boundSettingsSvc = null; });
        }
      });
    } catch {}
    try {
      ctx.inject(['credentials'], (subCtx) => {
        boundCredentialsSvc = typeof subCtx.get === 'function' ? subCtx.get('credentials') : subCtx.credentials;
        if (typeof subCtx.on === 'function') {
          subCtx.on('dispose', () => { boundCredentialsSvc = null; });
        }
      });
    } catch {}
  }

  // Serve frontend UI module separately to keep client.js lean
  registerRoute({
    kind: 'exact',
    path: '/api/azure-glass/model-manager-ui.js',
    handler: withRequestGuard(ctx, async (req, res) => {
      if (setCors(req, res, 'application/javascript; charset=utf-8')) return;
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      try {
        const code = fs.readFileSync(UI_MODULE_PATH, 'utf-8');
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache'
        });
        res.end(code);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(`/* failed to load model-manager-ui.js: ${err?.message || err} */`);
      }
    })
  });

  // GET /api/azure-glass/models/providers
  registerRoute({
    kind: 'exact',
    path: '/api/azure-glass/models/providers',
    handler: withRequestGuard(ctx, async (req, res) => {
      if (setCors(req, res)) return;
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      try {
        const { revision, providers } = await readLlmPiAiSection(ctx);
        const allLocks = readModelLocks();
        const list = [];
        for (const [id, cfg] of Object.entries(providers || {})) {
          if (!cfg || typeof cfg !== 'object') continue;
          const credInfo = await describeStoredCredential(ctx, cfg.apiKeyEnv);
          const pLocks = allLocks[id] && typeof allLocks[id] === 'object' ? allLocks[id] : {};
          const models = (Array.isArray(cfg.models) ? cfg.models : []).map((m) => {
            const lk = m && m.id && pLocks[m.id] ? pLocks[m.id] : null;
            return lk
              ? {
                  ...m,
                  locked: Boolean(lk.locked),
                  autoDetected: Boolean(lk.autoDetected),
                  detectedReason: typeof lk.detectedReason === 'string' ? lk.detectedReason : ''
                }
              : m;
          });
          list.push({
            id,
            displayName: cfg.displayName || id,
            api: cfg.api || 'openai-completions',
            baseURL: cfg.baseURL || '',
            apiKeyEnv: cfg.apiKeyEnv || '',
            reasoning: NON_OFF_EFFORT_LEVELS.includes(String(cfg.reasoning || '').toLowerCase()) ? String(cfg.reasoning).toLowerCase() : '',
            hasKey: credInfo.configured,
            maskedKey: credInfo.masked || '',
            models
          });
        }
        sendJson(res, 200, { ok: true, revision, providers: list });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || String(err) });
      }
    })
  });

async function resolveSameOriginProviderApiKey(ctx, apiKeyEnv, baseURL) {
  const ref = String(apiKeyEnv || '').trim();
  const targetUrl = String(baseURL || '').trim();
  if (!ref || !targetUrl) return '';
  let targetOrigin = '';
  try {
    targetOrigin = new URL(targetUrl).origin;
  } catch {
    return '';
  }
  try {
    const { providers } = await readLlmPiAiSection(ctx);
    const matched = Object.values(providers || {}).some((p) => {
      if (!p || typeof p !== 'object' || String(p.apiKeyEnv || '').trim() !== ref) return false;
      try {
        return new URL(String(p.baseURL || '').trim()).origin === targetOrigin;
      } catch {
        return false;
      }
    });
    if (!matched) return '';
    return await resolveStoredCredentialValue(ctx, ref);
  } catch {
    return '';
  }
}

  // POST /api/azure-glass/models/discover
  registerRoute({
    kind: 'exact',
    path: '/api/azure-glass/models/discover',
    handler: withRequestGuard(ctx, async (req, res) => {
      if (setCors(req, res)) return;
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      try {
        const body = await readJsonBody(req, 512 * 1024);
        const baseURL = String(body?.baseURL || '').trim();
        const protocol = VALID_PROTOCOLS.has(body?.api) ? body.api : 'openai-completions';
        let apiKey = String(body?.apiKey || '').trim();
        if (!apiKey && body?.apiKeyEnv) {
          apiKey = await resolveSameOriginProviderApiKey(ctx, body.apiKeyEnv, baseURL);
        }
        const result = await fetchUpstreamModels({ baseURL, protocol, apiKey });
        sendJson(res, 200, { ok: true, endpoint: result.endpoint, models: result.models });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    })
  });

  // POST /api/azure-glass/models/infer
  registerRoute({
    kind: 'exact',
    path: '/api/azure-glass/models/infer',
    handler: withRequestGuard(ctx, async (req, res) => {
      if (setCors(req, res)) return;
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      try {
        const body = await readJsonBody(req, 256 * 1024);
        const protocol = VALID_PROTOCOLS.has(body?.api) ? body.api : 'openai-completions';
        const source = body?.source === 'upstream' ? 'upstream' : 'catalog';
        const ids = Array.isArray(body?.modelIds) ? body.modelIds : body?.modelId ? [body.modelId] : [];
        const cleanIds = ids.map((id) => String(id || '').trim()).filter(Boolean);

        if (source === 'upstream') {
          const baseURL = String(body?.baseURL || '').trim();
          if (!baseURL) throw new Error('请先填写有效的 API 地址 (Base URL) 再读取上游数据');
          let apiKey = String(body?.apiKey || '').trim();
          if (!apiKey && body?.apiKeyEnv) {
            apiKey = await resolveSameOriginProviderApiKey(ctx, body.apiKeyEnv, baseURL);
          }
          const upstream = await fetchUpstreamModels({ baseURL, protocol, apiKey });
          const models = cleanIds.map((id) => {
            if (!upstream.rawById.has(id)) {
              throw new Error(`上游模型列表 (${upstream.endpoint}) 中未找到模型 ${id}`);
            }
            return inferUpstreamOnlyCapabilities(id, upstream.rawById.get(id), protocol);
          });
          sendJson(res, 200, { ok: true, source: 'upstream', endpoint: upstream.endpoint, models });
          return;
        }

        const models = cleanIds.map((id) => inferModelCapabilities(id, null, protocol));
        sendJson(res, 200, { ok: true, source: 'catalog', models });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    })
  });

  // POST /api/azure-glass/models/save-provider
  registerRoute({
    kind: 'exact',
    path: '/api/azure-glass/models/save-provider',
    handler: withRequestGuard(ctx, async (req, res) => {
      if (setCors(req, res)) return;
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      try {
        const body = await readJsonBody(req, 2 * 1024 * 1024);
        const { id, apiKeyEnv, clearReasoning, providerConfig } = sanitizeProviderForSave(body);
        const newApiKey = String(body?.apiKey || '').trim();

        // 1. Save API key into official credentials store if user entered a new key
        if (newApiKey) {
          const creds = getCredentialsService(ctx);
          if (!creds || typeof creds.set !== 'function') {
            throw new Error('当前宿主未挂载 credentials 写入服务');
          }
          await creds.set(apiKeyEnv, newApiKey);
        }

        // 2. Preserve existing extra fields (like retryPolicy/compat) if editing an existing provider
        const settings = getSettingsService(ctx);
        if (!settings || typeof settings.mutate !== 'function') {
          throw new Error('当前宿主未挂载 settings 写入服务');
        }
        const { revision, providers } = await readLlmPiAiSection(ctx);
        const existing = providers?.[id];
        const mergedProvider =
          existing && typeof existing === 'object'
            ? { ...existing, ...providerConfig }
            : { ...providerConfig };
        if (clearReasoning && Object.prototype.hasOwnProperty.call(mergedProvider, 'reasoning')) {
          delete mergedProvider.reasoning;
        }

        await settings.mutate(
          LLM_PI_AI_NS,
          [{ op: 'set', path: ['providers', id], value: mergedProvider }],
          revision
        );

        // 3. Persist per-model auto-detect lock metadata separately (keeps llm-pi-ai schema 100% pure)
        const allLocks = readModelLocks();
        const nextPLocks = {};
        for (const rawM of Array.isArray(body?.models) ? body.models : []) {
          const mid = String(rawM?.id || '').trim();
          if (!mid) continue;
          nextPLocks[mid] = {
            locked: Boolean(rawM.locked),
            autoDetected: Boolean(rawM.autoDetected),
            detectedReason: typeof rawM.detectedReason === 'string' ? rawM.detectedReason.slice(0, 120) : ''
          };
        }
        allLocks[id] = nextPLocks;
        writeModelLocks(allLocks);

        sendJson(res, 200, { ok: true, id, provider: mergedProvider });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    })
  });

  // POST /api/azure-glass/models/delete-provider
  registerRoute({
    kind: 'exact',
    path: '/api/azure-glass/models/delete-provider',
    handler: withRequestGuard(ctx, async (req, res) => {
      if (setCors(req, res)) return;
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      try {
        const body = await readJsonBody(req, 128 * 1024);
        const id = String(body?.id || '').trim();
        if (!id) throw new Error('缺少供应商 ID');

        const settings = getSettingsService(ctx);
        if (!settings || typeof settings.mutate !== 'function') {
          throw new Error('当前宿主未挂载 settings 写入服务');
        }
        const { revision } = await readLlmPiAiSection(ctx);
        await settings.mutate(
          LLM_PI_AI_NS,
          [{ op: 'unset', path: ['providers', id] }],
          revision
        );
        const allLocks = readModelLocks();
        if (Object.prototype.hasOwnProperty.call(allLocks, id)) {
          delete allLocks[id];
          writeModelLocks(allLocks);
        }
        sendJson(res, 200, { ok: true, id });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    })
  });

  // POST /api/azure-glass/models/reidentify-all
  // 一键用苍蓝最新模型库重新识别全部自定义供应商下的所有模型并热生效
  registerRoute({
    kind: 'exact',
    path: '/api/azure-glass/models/reidentify-all',
    handler: withRequestGuard(ctx, async (req, res) => {
      if (setCors(req, res)) return;
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      try {
        const settings = getSettingsService(ctx);
        if (!settings || typeof settings.mutate !== 'function') {
          throw new Error('当前宿主未挂载 settings 写入服务');
        }
        const { revision, providers } = await readLlmPiAiSection(ctx);
        const allLocks = readModelLocks();
        const ops = [];
        let updatedProviders = 0;
        let updatedModels = 0;

        for (const [id, cfg] of Object.entries(providers || {})) {
          if (!cfg || typeof cfg !== 'object' || !Array.isArray(cfg.models) || cfg.models.length === 0) continue;
          const protocol = VALID_PROTOCOLS.has(cfg.api) ? cfg.api : 'openai-completions';
          const nextModels = [];
          const inferredForDefault = [];
          const nextPLocks = {};

          for (const m of cfg.models) {
            const mid = String(m?.id || '').trim();
            if (!mid) continue;
            const inf = inferModelCapabilities(mid, null, protocol);
            const cleanModel = {
              id: mid,
              name: String(m?.name || inf.name || mid).trim() || mid,
              contextWindow: Math.max(1024, parsePositiveInt(inf.contextWindow) || 128000),
              maxTokens: Math.max(256, parsePositiveInt(inf.maxTokens) || 16384),
              input: Array.isArray(inf.input) && inf.input.includes('image') ? ['text', 'image'] : ['text']
            };
            if (inf.reasoningEfforts && inf.reasoningEfforts !== false) {
              cleanModel.reasoningEfforts = inf.reasoningEfforts;
            } else {
              cleanModel.reasoningEfforts = false;
            }
            nextModels.push(cleanModel);
            inferredForDefault.push({
              reasoningEfforts: cleanModel.reasoningEfforts,
              defaultReasoning: inf.defaultReasoning || ''
            });
            nextPLocks[mid] = {
              locked: true,
              autoDetected: true,
              detectedReason: typeof inf.detectedReason === 'string' ? inf.detectedReason.slice(0, 120) : '苍蓝模型库识别'
            };
            updatedModels += 1;
          }

          const mergedProvider = { ...cfg, models: nextModels };
          const curReasoning = String(cfg.reasoning || '').trim().toLowerCase();
          if (isReasoningSupportedByAllModels(curReasoning, nextModels, protocol)) {
            mergedProvider.reasoning = curReasoning;
          } else {
            const rec = pickRecommendedDefaultReasoning(inferredForDefault, protocol);
            if (rec) mergedProvider.reasoning = rec;
            else delete mergedProvider.reasoning;
          }

          ops.push({ op: 'set', path: ['providers', id], value: mergedProvider });
          allLocks[id] = nextPLocks;
          updatedProviders += 1;
        }

        if (ops.length > 0) {
          await settings.mutate(LLM_PI_AI_NS, ops, revision);
          writeModelLocks(allLocks);
        }

        sendJson(res, 200, { ok: true, updatedProviders, updatedModels });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    })
  });
}
