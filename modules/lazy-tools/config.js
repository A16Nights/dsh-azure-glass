/**
 * dsh-azure-glass · lazy-tools/config.js
 * 工具懒加载（Lazy Tools）配置、分组与统计工具函数。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 自保守卫工具：永不被延迟/隐藏，防止模型失去找回工具的能力（Self-Preservation）。 */
export const GUARD_TOOLS = ['tool_search', 'defer_execute_tool', 'lazy_tool_call', 'run_code'];

export const LAZY_CONFIG_FILE = 'lazy-tools.json';

export const DEFAULT_LAZY_CONFIG = Object.freeze({
  enabled: true,
  mode: 'proxy', // 'proxy' = 保缓存代理直调（不改 assembly.tools）；'activate' = 动态激活
  defer: ['*'],
  noDefer: [
    'read', 'write', 'edit', 'bash', 'pwsh', 'glob', 'grep', 'read_image',
    'web_search', 'web_fetch', 'ask_user_question', 'skill',
    'memory_*', 'soul_*', 'cg_*'
  ],
  groupModes: {}
});

const CORE_TOOLS = new Set([
  'read', 'write', 'edit', 'bash', 'pwsh', 'glob', 'grep', 'read_image',
  'web_search', 'web_fetch', 'ask_user_question', 'skill',
  ...GUARD_TOOLS
]);

function cleanStringArray(val) {
  if (!Array.isArray(val)) return [];
  return val.filter((s) => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim());
}

/** 归一化任意输入为合法懒加载配置。 */
export function normalizeLazyConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = src.mode === 'activate' ? 'activate' : 'proxy';
  const groupModes = {};
  if (src.groupModes && typeof src.groupModes === 'object') {
    for (const [k, v] of Object.entries(src.groupModes)) {
      if (['always', 'lazy', 'disabled'].includes(v)) groupModes[String(k)] = v;
    }
  }
  return {
    enabled: src.enabled !== false,
    mode,
    defer: cleanStringArray(src.defer).length > 0 || Array.isArray(src.defer)
      ? cleanStringArray(src.defer)
      : [...DEFAULT_LAZY_CONFIG.defer],
    noDefer: Array.isArray(src.noDefer) ? cleanStringArray(src.noDefer) : [...DEFAULT_LAZY_CONFIG.noDefer],
    groupModes
  };
}

function lazyConfigPath(storeDir) {
  return path.join(storeDir, LAZY_CONFIG_FILE);
}

/** 读取 lazy-tools.json；不存在或损坏时返回默认配置。 */
export function readLazyConfig(storeDir) {
  try {
    const file = lazyConfigPath(storeDir);
    if (!fs.existsSync(file)) return normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG });
    const text = fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '');
    return normalizeLazyConfig(JSON.parse(text));
  } catch {
    return normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG });
  }
}

/** 原子写入 lazy-tools.json（临时文件 + rename）。 */
export function writeLazyConfig(storeDir, cfg) {
  const file = lazyConfigPath(storeDir);
  fs.mkdirSync(storeDir || '.', { recursive: true });
  const normalized = normalizeLazyConfig(cfg);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
  return normalized;
}

const GROUP_RULES = [
  [/^dsh_browser_/, 'browser'],
  [/^(windows_computer_use_|independent_input)/, 'desktop'],
  [/^bili_/, 'bilibili'],
  [/^heybox_/, 'heybox'],
  [/^(mcp__github__|github$|get_issue$|create_pull_request$|search_repositories$|list_issues$|create_issue$|create_branch$|get_file_contents$)/, 'github'],
  [/^lingshu_/, 'lingshu'],
  [/^(memory_|soul_|cg_)/, 'memory'],
  [/^(smart_download|download_)/, 'download'],
  [/^(terminal_|job_|user_terminal_)/, 'terminal'],
  [/^(send_meme|meme_|learn_meme|bagu_)/, 'meme']
];

/** 将工具按常见前缀归入易读分组。 */
export function classifyToolGroup(toolName) {
  const name = String(toolName || '');
  if (CORE_TOOLS.has(name)) return 'core';
  for (const [re, group] of GROUP_RULES) {
    if (re.test(name)) return group;
  }
  const mcpMatch = /^mcp__([^_]+)__/.exec(name);
  if (mcpMatch && mcpMatch[1]) return `mcp:${mcpMatch[1]}`;
  const idx = name.indexOf('_');
  if (idx > 1) return name.slice(0, idx);
  return 'other';
}

/**
 * 通配符匹配：'*' 全匹配、'foo_*' 前缀、'*_bar' 后缀、其余精确匹配。
 */
export function matchPattern(name, pattern) {
  const n = String(name || '');
  const p = String(pattern || '');
  if (p === '*') return true;
  if (p.length > 1 && p.startsWith('*') && !p.endsWith('*')) {
    return n.endsWith(p.slice(1));
  }
  if (p.length > 1 && p.endsWith('*') && !p.startsWith('*')) {
    return n.startsWith(p.slice(0, -1));
  }
  return n === p;
}

/**
 * 判定工具处置方式：
 * - 守卫工具永远 'always'（Self-Preservation）；
 * - 其次 groupModes[group] 覆写；
 * - 否则 noDefer 优先于 defer；均未命中 -> 'always'。
 */
export function evaluateToolDisposition(toolName, cfg) {
  const name = String(toolName || '');
  if (GUARD_TOOLS.includes(name)) return 'always';
  const c = cfg || DEFAULT_LAZY_CONFIG;
  const group = classifyToolGroup(name);
  const gm = c.groupModes && c.groupModes[group];
  if (gm === 'always' || gm === 'lazy' || gm === 'disabled') return gm;
  const noDefer = Array.isArray(c.noDefer) ? c.noDefer : [];
  const defer = Array.isArray(c.defer) ? c.defer : [];
  if (noDefer.some((p) => matchPattern(name, p))) return 'always';
  if (defer.some((p) => matchPattern(name, p))) return 'lazy';
  return 'always';
}

/** 估算工具 Schema 的 Token 数（约 3.2 字符/Token）。 */
export function estimateSchemaTokens(toolObj) {
  let text = '';
  try {
    text = JSON.stringify(toolObj || {});
  } catch {
    text = '{}';
  }
  return Math.ceil(text.length / 3.2);
}

/**
 * 统计分组信息：
 * 返回 { total, always, lazy, disabled, rawTokens, slimTokens, savingPct, groups[] }
 */
export function buildGroupStats(catalogMap, cfg) {
  const c = cfg || DEFAULT_LAZY_CONFIG;
  const groups = new Map();
  let total = 0, always = 0, lazy = 0, disabled = 0;
  let rawTokens = 0, slimTokens = 0;
  const ensure = (g) => {
    if (!groups.has(g)) {
      groups.set(g, { group: g, total: 0, always: 0, lazy: 0, disabled: 0, tokens: 0 });
    }
    return groups.get(g);
  };
  for (const [name, toolObj] of catalogMap.entries()) {
    const disposition = evaluateToolDisposition(name, c);
    const tokens = estimateSchemaTokens(toolObj);
    const g = ensure(classifyToolGroup(name));
    total += 1;
    rawTokens += tokens;
    g.total += 1;
    g.tokens += tokens;
    if (disposition === 'disabled') {
      disabled += 1;
      g.disabled += 1;
    } else if (disposition === 'lazy') {
      lazy += 1;
      g.lazy += 1;
    } else {
      always += 1;
      slimTokens += tokens;
      g.always += 1;
    }
  }
  const savingPct = rawTokens > 0 ? Math.round(((rawTokens - slimTokens) / rawTokens) * 1000) / 10 : 0;
  return {
    total,
    always,
    lazy,
    disabled,
    rawTokens,
    slimTokens,
    savingPct,
    groups: [...groups.values()].sort((a, b) => b.tokens - a.tokens)
  };
}
