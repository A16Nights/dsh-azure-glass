/**
 * dsh-azure-glass · lazy-tools/tools.js
 * 三个元工具（严格对齐 @deepseek-ai/dsh-tools 的 defineTool 协议）。
 */

import { GUARD_TOOLS, classifyToolGroup, evaluateToolDisposition } from './config.js';
import { searchCatalog } from './search.js';

const TEXT = (text) => ({ type: 'text', text: String(text ?? '') });

let cachedDefineTool = undefined;

/**
 * 在 DSH 宿主环境下动态加载 @deepseek-ai/dsh-tools 的 defineTool。
 * 纯 Node 单测环境下返回 null。
 */
export async function loadDefineTool() {
  if (cachedDefineTool !== undefined) return cachedDefineTool;
  try {
    const mod = await import('@deepseek-ai/dsh-tools');
    cachedDefineTool = typeof mod?.defineTool === 'function' ? mod.defineTool : null;
  } catch {
    cachedDefineTool = null;
  }
  return cachedDefineTool;
}

function wrapTool(defineToolFn, spec) {
  if (typeof defineToolFn === 'function') {
    return defineToolFn(spec);
  }
  return spec;
}

function formatProxyItem(item) {
  return [
    `- ${item.name} [${item.group}]: ${item.description}`,
    `  schema: ${JSON.stringify(item.parameters)}`
  ].join('\n');
}

function renderSearchResult(value) {
  const matches = Array.isArray(value?.matches) ? value.matches : [];
  if (matches.length === 0) {
    return 'No matching deferred tools found. Try different keywords.';
  }
  if (value.mode === 'activate') {
    const lines = matches.map((m) => `- ${m.name}: ${m.status} (${m.description})`);
    return `Tool search results (activate mode):\n${lines.join('\n')}\nCall loaded tools directly in the next turn.`;
  }
  const lines = matches.map((m) => formatProxyItem(m));
  return [
    'Tool search results (proxy mode — cache preserved):',
    ...lines,
    'Next step: call lazy_tool_call with { toolName, arguments } to execute any matched tool.'
  ].join('\n');
}

/**
 * 构建三个元工具定义：tool_search / defer_execute_tool / lazy_tool_call。
 * @param {object} accessor
 * @param {{ defineTool?: Function }} [opts]
 */
export function createLazyMetaTools(accessor, opts = {}) {
  const defineToolFn = opts.defineTool ?? null;
  const getCfg = () => accessor.getConfig?.() || {};
  const getCatalog = () => accessor.getCatalog?.() || new Map();

  const toolSearch = wrapTool(defineToolFn, {
    name: 'tool_search',
    description:
      'Search deferred (hidden) tools by Chinese/English keywords or exact tool names, and inspect their parameter schemas. '
      + 'In proxy mode, call lazy_tool_call to run them without breaking prompt cache; in activate mode, they become directly callable next turn.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        queries: {
          type: 'array',
          items: { type: 'string' },
          description: 'Keyword search terms in Chinese or English, e.g. ["browser", "截图"].'
        },
        tool_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Exact tool name(s) to look up.'
        },
        top_k: {
          type: 'integer',
          description: 'Maximum matches to return (default 8).'
        }
      }
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['mode', 'matches'],
        properties: {
          mode: { type: 'string' },
          matches: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'group', 'description', 'status', 'parameters'],
              properties: {
                name: { type: 'string' },
                group: { type: 'string' },
                description: { type: 'string' },
                status: { type: 'string' },
                parameters: { type: 'object' }
              }
            }
          }
        }
      },
      render: (_args, value) => [TEXT(renderSearchResult(value))]
    },
    presentCall: (args) => ({
      card: 'generic',
      title: 'Search deferred tools',
      kind: 'search',
      rawInput: args?.tool_names?.join(', ') ?? args?.queries?.join(', ') ?? ''
    }),
    presentResult: (_args, result) => ({
      card: 'generic',
      title: result?.isError ? 'Tool search failed' : 'Tool search results',
      content: result?.content
    }),
    execute: async (args) => {
      const cfg = getCfg();
      const mode = cfg.mode === 'activate' ? 'activate' : 'proxy';
      const limit = Number.isInteger(args?.top_k) && args.top_k > 0 ? args.top_k : 8;
      const found = searchCatalog(getCatalog(), {
        tool_names: Array.isArray(args?.tool_names) ? args.tool_names : [],
        queries: Array.isArray(args?.queries) ? args.queries : [],
        limit
      });
      const matches = [];
      for (const item of found) {
        let status = 'available';
        if (mode === 'activate') {
          accessor.activateTool?.(item.name);
          status = 'loaded';
        }
        matches.push({
          name: item.name,
          group: item.group || classifyToolGroup(item.name),
          description: item.description || '',
          status,
          parameters: item.parameters && typeof item.parameters === 'object'
            ? item.parameters
            : { type: 'object', properties: {} }
        });
      }
      return { mode, matches };
    }
  });

  const deferExecuteTool = wrapTool(defineToolFn, {
    name: 'defer_execute_tool',
    description:
      'Look up or activate a single deferred tool by exact name. '
      + 'In activate mode it becomes directly callable next turn; in proxy mode its parameter schema is returned for lazy_tool_call.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['toolName'],
      properties: {
        toolName: {
          type: 'string',
          description: 'Exact name of the deferred tool.'
        }
      }
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['toolName', 'mode', 'status', 'message'],
        properties: {
          toolName: { type: 'string' },
          mode: { type: 'string' },
          status: { type: 'string' },
          message: { type: 'string' }
        }
      },
      render: (_args, value) => [TEXT(value?.message || `Tool "${value?.toolName}": ${value?.status}`)]
    },
    presentCall: (args) => ({
      card: 'generic',
      title: 'Activate deferred tool',
      kind: 'execute',
      rawInput: String(args?.toolName || '')
    }),
    presentResult: (_args, result) => ({
      card: 'generic',
      title: result?.isError ? 'Tool activation failed' : 'Tool activated',
      content: result?.content
    }),
    execute: async (args) => {
      const toolName = String(args?.toolName || '').trim();
      const cfg = getCfg();
      const mode = cfg.mode === 'activate' ? 'activate' : 'proxy';
      const catalog = getCatalog();
      const toolObj = catalog.get(toolName);
      if (!toolObj) {
        return {
          toolName,
          mode,
          status: 'unavailable',
          message: `Tool "${toolName}" not found in catalog. Use tool_search first.`
        };
      }
      if (mode === 'activate') {
        accessor.activateTool?.(toolName);
        return {
          toolName,
          mode,
          status: 'loaded',
          message: `Tool "${toolName}" activated. Call it directly in the next turn.`
        };
      }
      const schema = toolObj.parameters ?? toolObj.schema ?? { type: 'object', properties: {} };
      return {
        toolName,
        mode,
        status: 'available',
        message: `Tool "${toolName}" schema: ${JSON.stringify(schema)}\nCall lazy_tool_call({ toolName: "${toolName}", arguments: ... }) to execute it.`
      };
    }
  });

  const lazyToolCall = wrapTool(defineToolFn, {
    name: 'lazy_tool_call',
    description:
      'Execute a deferred (hidden) tool by exact name with the given arguments without modifying the visible tool list (preserves prompt cache).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['toolName'],
      properties: {
        toolName: {
          type: 'string',
          description: 'Exact name of the deferred tool to execute.'
        },
        arguments: {
          type: 'object',
          description: 'Arguments object passed to the target tool.'
        }
      }
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['toolName', 'ok', 'text'],
        properties: {
          toolName: { type: 'string' },
          ok: { type: 'boolean' },
          text: { type: 'string' }
        }
      },
      render: (_args, value) => [TEXT(value?.text ?? '')]
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `Lazy call: ${args?.toolName || ''}`,
      kind: 'execute',
      rawInput: String(args?.toolName || '')
    }),
    presentResult: (_args, result) => ({
      card: 'generic',
      title: result?.isError ? 'Lazy tool call failed' : 'Lazy tool result',
      content: result?.content
    }),
    execute: async (args, exec) => {
      const toolName = String(args?.toolName || '').trim();
      const toolArgs = args?.arguments && typeof args.arguments === 'object' ? args.arguments : {};
      if (!toolName || GUARD_TOOLS.includes(toolName)) {
        return { toolName, ok: false, text: `Cannot proxy-call "${toolName}".` };
      }
      const cfg = getCfg();
      const disposition = evaluateToolDisposition(toolName, cfg);
      if (disposition === 'disabled') {
        return { toolName, ok: false, text: `Tool "${toolName}" is disabled by lazy-tools config.` };
      }
      if (!getCatalog().has(toolName)) {
        return { toolName, ok: false, text: `Tool "${toolName}" not found in catalog. Use tool_search first.` };
      }
      try {
        const res = await accessor.executeProxied(toolName, toolArgs, exec);
        if (res && res.__fallbackActivated) {
          return {
            toolName,
            ok: true,
            text: `Direct proxy executor unavailable on this host; "${toolName}" has been activated for next turn. Please call ${toolName} directly now.`
          };
        }
        if (res && res.__proxyError) {
          return {
            toolName,
            ok: false,
            text: typeof res.text === 'string' && res.text ? res.text : `Proxy execution failed for "${toolName}".`
          };
        }
        const text = typeof res === 'string'
          ? res
          : typeof res?.text === 'string'
            ? res.text
            : JSON.stringify(res ?? { ok: true });
        return { toolName, ok: true, text };
      } catch (err) {
        return { toolName, ok: false, text: `Proxy execution failed for "${toolName}": ${err?.message || String(err)}` };
      }
    }
  });

  return { toolSearch, deferExecuteTool, lazyToolCall };
}

export const META_TOOL_NAMES = Object.freeze(['tool_search', 'defer_execute_tool', 'lazy_tool_call']);
