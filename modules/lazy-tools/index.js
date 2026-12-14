/**
 * dsh-azure-glass · lazy-tools/index.js
 * 工具懒加载后端：
 * - HTTP 管理路由（统一复用主插件 registerRoute / withRequestGuard / setCors）
 * - 通过 ctx.inject(['agents', 'tools'], ...) 安全挂载到每个 agent
 * - system-prompt/assemble 仅不可变过滤 assembly.tools（绝不篡改 assembly.sections，fail-open）
 * - tools/pre-execute 严格遵循 DSH 中间件协议（放行 return next()，拦截 return Promise.resolve({ kind: 'deny', reason })）
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  GUARD_TOOLS,
  DEFAULT_LAZY_CONFIG,
  normalizeLazyConfig,
  readLazyConfig,
  writeLazyConfig,
  classifyToolGroup,
  evaluateToolDisposition,
  buildGroupStats
} from './config.js';
import { createLazyMetaTools, META_TOOL_NAMES } from './tools.js';

/** 未暴露宿主审批 execute 管线时，高敏分组走 activate 降级以确保经过 DSH 原生审批与参数校验 */
const SENSITIVE_PROXY_GROUPS = new Set(['desktop', 'terminal', 'github', 'browser', 'remote']);

function isMetaTool(name) {
  return META_TOOL_NAMES.includes(name);
}

/**
 * 注册懒加载模块。
 * @param {object} ctx DSH 插件上下文
 * @param {object} opts
 */
export function registerLazyTools(ctx, opts = {}) {
  const storeDir = opts.storeDir || process.cwd();
  const logger = opts.logger ?? ctx?.logger ?? console;
  const log = (...args) => { try { logger.info?.(...args); } catch {} };
  const warn = (...args) => { try { logger.warn?.(...args); } catch {} };

  /** 全局最新工具目录：name -> ToolSchema */
  const latestCatalog = new Map();
  /** 全局最新完整工具定义：name -> ToolDefinition（含 execute / output.render） */
  const latestDefinitions = new Map();
  /** agent -> { activated: Set<string>, catalog: Map<string, object>, definitions: Map<string, object>, removeTools: Function[], removePreExecute?: Function } */
  const agentStates = new Map();
  /** agent -> Map<toolName, number> 正在由 lazy_tool_call 代理转发（引用计数，并发安全） */
  const proxyInFlight = new Map();

  let cfg = readLazyConfig(storeDir);
  let defineToolFn = opts.defineTool ?? null;
  let globalToolsSvc = null;
  let disposed = false;
  /** 幂等防重入：同一轮 assembled 结果只过滤一次 */
  const filteredAssemblies = new WeakSet();
  /** 防递归重入：注册元工具或刷新 restrict 掩码期间跳过 tools/change 回环 */
  const restrictingAgents = new WeakSet();

  const diag = {
    injected: false,
    systemPromptInjected: false,
    installedAgents: 0,
    metaRegisteredCount: 0,
    restrictedAgents: 0,
    lastDeniedCount: 0,
    assembleCalls: 0,
    lastAssembleRaw: 0,
    lastAssembleKept: 0,
    lastError: ''
  };

  function flushDiag() {
    try {
      fs.mkdirSync(storeDir, { recursive: true });
      fs.writeFileSync(path.join(storeDir, 'lazy-tools-diag.json'), JSON.stringify({
        ...diag,
        enabled: cfg.enabled,
        mode: cfg.mode,
        catalogSize: latestCatalog.size,
        updatedAt: new Date().toISOString()
      }, null, 2), 'utf-8');
    } catch {}
  }

  const getState = (agent) => {
    if (!agent) return { activated: new Set(), catalog: new Map(), definitions: new Map(), removeTools: [], removePreExecute: undefined };
    let st = agentStates.get(agent);
    if (!st) {
      st = { activated: new Set(), catalog: new Map(), definitions: new Map(), removeTools: [], removePreExecute: undefined };
      agentStates.set(agent, st);
    }
    return st;
  };

  function syncCatalog(tools) {
    if (!Array.isArray(tools)) return;
    for (const t of tools) {
      const name = t?.name;
      if (typeof name === 'string' && !isMetaTool(name)) {
        latestCatalog.set(name, t);
      }
    }
  }

  function readServiceDefinitions(svc, scope) {
    if (!svc) return [];
    const results = [];
    const seen = new Set();
    const pushAll = (list) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (item && typeof item.name === 'string' && !seen.has(item.name)) {
          seen.add(item.name);
          results.push(item);
        }
      }
    };
    if (typeof svc.definitions === 'function') {
      try { pushAll(scope !== undefined ? svc.definitions(scope) : svc.definitions()); } catch {}
    }
    if (typeof svc.getAll === 'function') {
      try { pushAll(scope !== undefined ? svc.getAll(scope) : svc.getAll()); } catch {}
    }
    // DSH 0.3.0 PTC 模式下 root.getAll 仅含 run_code，registrations.getAll 可获取底层绑定工具
    if (typeof svc.registrations?.getAll === 'function') {
      try { pushAll(scope !== undefined ? svc.registrations.getAll(scope) : svc.registrations.getAll()); } catch {}
    }
    return results;
  }

  function readServiceSchemas(svc, scope) {
    if (!svc) return [];
    if (typeof svc.schemas === 'function') {
      try {
        const list = scope !== undefined ? svc.schemas(scope) : svc.schemas();
        if (Array.isArray(list) && list.length > 0) return list;
      } catch {}
    }
    return readServiceDefinitions(svc, scope);
  }

  function syncDefinitions(defs, st) {
    if (!Array.isArray(defs)) return;
    for (const d of defs) {
      const name = d?.name;
      if (typeof name === 'string' && !isMetaTool(name) && typeof d?.execute === 'function') {
        latestDefinitions.set(name, d);
        if (st?.definitions) st.definitions.set(name, d);
      }
    }
  }

  function incInFlight(agent, toolName) {
    let counts = proxyInFlight.get(agent);
    if (!counts) {
      counts = new Map();
      proxyInFlight.set(agent, counts);
    }
    counts.set(toolName, (counts.get(toolName) || 0) + 1);
  }

  function decInFlight(agent, toolName) {
    const counts = proxyInFlight.get(agent);
    if (!counts) return;
    const next = (counts.get(toolName) || 0) - 1;
    if (next <= 0) counts.delete(toolName);
    else counts.set(toolName, next);
  }

  function isInFlight(agent, toolName) {
    return (proxyInFlight.get(agent)?.get(toolName) || 0) > 0;
  }

  function extractBatchResult(batch, parentExec) {
    if (Array.isArray(batch?.additionalContexts) && typeof parentExec?.deferContext === 'function') {
      for (const extra of batch.additionalContexts) {
        try { parentExec.deferContext(extra); } catch {}
      }
    }
    if (batch?.concluded === true && typeof parentExec?.concludeTurn === 'function') {
      try { parentExec.concludeTurn(); } catch {}
    }
    const entry = Array.isArray(batch?.results) ? batch.results[0] : null;
    const item = entry?.result ?? entry;
    if (!item || typeof item !== 'object') {
      return { __proxyError: true, text: 'Empty tool batch result' };
    }
    let text = '';
    if (Array.isArray(item.content)) {
      const parts = [];
      for (const block of item.content) {
        if (typeof block?.text === 'string') parts.push(block.text);
        else if (block != null) parts.push(JSON.stringify(block));
      }
      text = parts.join('\n').trim();
    }
    if (!text && typeof item.error?.message === 'string') {
      text = item.error.message;
    }
    if (!text && typeof item.text === 'string') {
      text = item.text;
    }
    if (!text) {
      text = JSON.stringify(item);
    }
    if (item.isError === true) {
      return { __proxyError: true, text, rawError: item.error };
    }
    return { text };
  }

  function resolveTargetDefinition(agent, toolName, toolsSvc) {
    const st = agentStates.get(agent);
    const cached = st?.definitions?.get(toolName);
    if (cached && typeof cached.execute === 'function') return cached;

    const agentTools = agent?.ctx?.tools;
    if (typeof agentTools?.get === 'function') {
      try {
        const direct = agentTools.get(toolName, agent);
        if (direct && typeof direct.execute === 'function') {
          if (st?.definitions) st.definitions.set(toolName, direct);
          return direct;
        }
      } catch {}
    }
    if (typeof toolsSvc?.get === 'function') {
      try {
        const gDef = toolsSvc.get(toolName, agent) ?? toolsSvc.get(toolName);
        if (gDef && typeof gDef.execute === 'function') {
          if (st?.definitions) st.definitions.set(toolName, gDef);
          return gDef;
        }
      } catch {}
    }
    if (typeof toolsSvc?.registered === 'function') {
      try {
        const rDef = toolsSvc.registered(toolName, agent) ?? toolsSvc.registered(toolName);
        if (rDef && typeof rDef.execute === 'function') {
          if (st?.definitions) st.definitions.set(toolName, rDef);
          return rDef;
        }
      } catch {}
    }
    if (typeof toolsSvc?.registrations?.get === 'function') {
      try {
        const regDef = toolsSvc.registrations.get(toolName, agent) ?? toolsSvc.registrations.get(toolName);
        if (regDef && typeof regDef.execute === 'function') {
          if (st?.definitions) st.definitions.set(toolName, regDef);
          return regDef;
        }
      } catch {}
    }
    // 兜底：若目标工具在当前 agent 的 restrict 掩码下且尚未缓存定义，则在防重入保护下短暂读取一次 definitions/getAll 再立刻恢复
    const canReadAgentDefs = typeof agentTools?.definitions === 'function' || typeof agentTools?.getAll === 'function';
    if (st && typeof st.removeRestrict === 'function' && canReadAgentDefs && !restrictingAgents.has(agent)) {
      restrictingAgents.add(agent);
      try {
        try { st.removeRestrict(); } catch {}
        st.removeRestrict = undefined;
        try {
          const defs = readServiceDefinitions(agentTools, agent);
          syncDefinitions(defs, st);
        } catch {}
      } finally {
        restrictingAgents.delete(agent);
      }
      applyAgentRestriction(agent);
      const refreshed = st.definitions.get(toolName);
      if (refreshed && typeof refreshed.execute === 'function') return refreshed;
    }
    const fallback = latestDefinitions.get(toolName);
    return fallback && typeof fallback.execute === 'function' ? fallback : null;
  }

  function buildAgentAccessor(agent) {
    return {
      getCatalog: () => {
        const st = agentStates.get(agent);
        return st && st.catalog.size > 0 ? st.catalog : latestCatalog;
      },
      getConfig: () => cfg,
      activateTool: (name) => {
        const st = getState(agent);
        st.activated.add(name);
        // activate 模式下动态刷新该 agent 的 restrict 掩码，使被激活工具立即对模型可见
        applyAgentRestriction(agent);
      },
      executeProxied: async (toolName, args, parentExec) => {
        const targetAgent = parentExec?.agent ?? agent;
        if (!targetAgent) throw new Error('no active agent');
        const toolsSvc = globalToolsSvc ?? targetAgent.ctx?.tools ?? targetAgent.tools;
        // 1. 优先走宿主完整工具执行管线（保留审批策略、参数校验与 pre-execute 钩子）
        const isExecuteMethod = typeof toolsSvc?.execute === 'function';
        const execFn =
          isExecuteMethod ? toolsSvc.execute :
          typeof toolsSvc?.call === 'function' ? toolsSvc.call :
          typeof toolsSvc?.invoke === 'function' ? toolsSvc.invoke :
          null;
        const isEmptyRawResult = (val) =>
          val === undefined ||
          val === null ||
          (Array.isArray(val) && val.length === 0) ||
          (val && typeof val === 'object' && Array.isArray(val.results) && val.results.length === 0);

        const fallbackDirectOrActivate = async (targetDef, signal) => {
          const group = classifyToolGroup(toolName);
          if (!SENSITIVE_PROXY_GROUPS.has(group) && targetDef && typeof targetDef.execute === 'function') {
            const reqFields = Array.isArray(targetDef.parameters?.required) ? targetDef.parameters.required : [];
            for (const key of reqFields) {
              if (!args || args[key] === undefined) {
                throw new Error(`Missing required argument "${key}" for tool "${toolName}"`);
              }
            }
            return await targetDef.execute(args, {
              agent: targetAgent,
              ctx: targetAgent.ctx,
              signal
            });
          }
          getState(targetAgent).activated.add(toolName);
          applyAgentRestriction(targetAgent);
          return { __fallbackActivated: true };
        };

        if (execFn) {
          const targetDef = resolveTargetDefinition(targetAgent, toolName, toolsSvc);
          const proxyToolSet = targetDef
            ? Object.freeze({
                dispose: () => {},
                view: (scope) => {
                  const map = new Map();
                  if (scope === targetAgent || scope === undefined) {
                    map.set(toolName, targetDef);
                  }
                  return map;
                }
              })
            : undefined;
          const callId = `lazy_${toolName}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
          const signal = parentExec?.signal ?? new AbortController().signal;
          const callBlock = {
            type: 'tool-call',
            id: callId,
            name: toolName,
            arguments: JSON.stringify(args ?? {})
          };

          // DSH 0.2.2+ / 0.3.0 真实 ToolsService.execute(input: ToolBatchInput) 为单参 Batch API
          // 注意：Cordis Service Proxy 每次属性读取都返回新的 bound 函数，严禁用 execFn === toolsSvc.execute 做引用相等判断
          const useBatchApi = isExecuteMethod && typeof execFn.length === 'number' && execFn.length === 1;
          if (useBatchApi) {
            const batchInput = {
              calls: [callBlock],
              signal,
              agent: targetAgent,
              ...(proxyToolSet ? { toolSet: proxyToolSet } : {})
            };
            incInFlight(targetAgent, toolName);
            try {
              const batch = await execFn.call(toolsSvc, batchInput);
              if (isEmptyRawResult(batch)) {
                return await fallbackDirectOrActivate(targetDef, signal);
              }
              const extracted = extractBatchResult(batch, parentExec);
              // DSH 0.3.0 移除了 toolSet 覆写：受 restrict 隐藏的工具走 toolsSvc.execute 会报 unknown tool
              // 低敏只读工具直接走 targetDef.execute，高敏或 PTC/嵌套 batch 失败则自动降级为临时激活
              const isUnknownOrNestedErr =
                extracted?.__proxyError &&
                /(?:only `run_code` is callable directly|tool batch execution failed|unknown tool|empty tool batch result)/i.test(extracted.text || '');
              if (isUnknownOrNestedErr) {
                const isUnknownTool = /unknown tool|empty tool batch result/i.test(extracted.text || '');
                if (isUnknownTool) {
                  return await fallbackDirectOrActivate(targetDef, signal);
                }
                getState(targetAgent).activated.add(toolName);
                applyAgentRestriction(targetAgent);
                return { __fallbackActivated: true };
              }
              return extracted;
            } catch (err) {
              const msg = String(err?.message || err || '');
              if (/tool batch execution failed|only `run_code` is callable directly|unknown tool/i.test(msg)) {
                if (/unknown tool/i.test(msg)) {
                  return await fallbackDirectOrActivate(targetDef, signal);
                }
                getState(targetAgent).activated.add(toolName);
                applyAgentRestriction(targetAgent);
                return { __fallbackActivated: true };
              }
              throw err;
            } finally {
              decInFlight(targetAgent, toolName);
            }
          }
          // 兼容旧式/测试双参 (toolName, args) 执行接口及 DSH 0.2.0-rc.2 双参数组批次 execute(calls, opts)
          incInFlight(targetAgent, toolName);
          try {
            const rawRes = await execFn.call(toolsSvc, toolName, args);
            if (!isEmptyRawResult(rawRes)) {
              return rawRes;
            }
            // DSH 0.2.0-rc.2: execute(calls[], opts) 收到字符串 toolName 时返回空数组 []，自动改用数组批次重试
            if (isExecuteMethod) {
              try {
                const legacyBatch = await execFn.call(toolsSvc, [callBlock], {
                  signal,
                  agent: targetAgent,
                  ...(proxyToolSet ? { toolSet: proxyToolSet } : {})
                });
                if (Array.isArray(legacyBatch) && legacyBatch.length > 0) {
                  return extractBatchResult({ results: legacyBatch }, parentExec);
                }
                if (legacyBatch && typeof legacyBatch === 'object' && !isEmptyRawResult(legacyBatch)) {
                  return extractBatchResult(legacyBatch, parentExec);
                }
              } catch {}
            }
            // 仍为空则绝不静默返回 []，自动走低敏直调或高敏临时激活兜底
            return await fallbackDirectOrActivate(targetDef, signal);
          } finally {
            decInFlight(targetAgent, toolName);
          }
        }
        // 2. 宿主未暴露管线 execute 时：高敏分组强制降级为 activate，确保下一轮走原生审批与校验
        const group = classifyToolGroup(toolName);
        if (SENSITIVE_PROXY_GROUPS.has(group)) {
          getState(targetAgent).activated.add(toolName);
          applyAgentRestriction(targetAgent);
          return { __fallbackActivated: true };
        }
        // 3. 低敏只读工具走工具定义 execute（先校验必填参数）
        const toolDef = resolveTargetDefinition(targetAgent, toolName, toolsSvc);
        if (toolDef && typeof toolDef.execute === 'function') {
          const reqFields = Array.isArray(toolDef.parameters?.required) ? toolDef.parameters.required : [];
          for (const key of reqFields) {
            if (!args || args[key] === undefined) {
              throw new Error(`Missing required argument "${key}" for tool "${toolName}"`);
            }
          }
          incInFlight(targetAgent, toolName);
          try {
            return await toolDef.execute(args, {
              agent: targetAgent,
              ctx: targetAgent.ctx,
              signal: parentExec?.signal ?? new AbortController().signal
            });
          } finally {
            decInFlight(targetAgent, toolName);
          }
        }
        getState(targetAgent).activated.add(toolName);
        applyAgentRestriction(targetAgent);
        return { __fallbackActivated: true };
      }
    };
  }

  function installPreExecuteGuard(agent) {
    const on = agent?.ctx?.on ?? agent?.on;
    if (typeof on !== 'function') return undefined;
    return on.call(agent.ctx ?? agent, 'tools/pre-execute', (exec, next) => {
      const pass = () => (typeof next === 'function' ? next() : undefined);
      try {
        const toolName = typeof exec === 'string' ? exec : exec?.name ?? exec?.toolName ?? exec?.tool?.name;
        if (!toolName || GUARD_TOOLS.includes(toolName)) return pass();
        if (isInFlight(agent, toolName)) return pass();
        if (!cfg.enabled) return pass();

        const disposition = evaluateToolDisposition(toolName, cfg);
        if (disposition === 'always') return pass();

        const st = getState(agent);
        if (disposition === 'lazy' && st.activated.has(toolName)) return pass();

        const hint = disposition === 'disabled'
          ? `Tool "${toolName}" is disabled by lazy-tools config.`
          : cfg.mode === 'activate'
            ? `Tool "${toolName}" is deferred and not yet loaded. Call tool_search or defer_execute_tool first.`
            : `Tool "${toolName}" is deferred. Call tool_search to inspect its schema, then use lazy_tool_call({ toolName: "${toolName}", arguments }) to execute it.`;

        return Promise.resolve({ kind: 'deny', reason: hint });
      } catch {
        return pass();
      }
    });
  }

  function refreshGlobalCatalog(toolsSvc) {
    try {
      const gSvc = toolsSvc ?? globalToolsSvc;
      if (!gSvc) return;
      const defs = readServiceDefinitions(gSvc);
      if (defs.length > 0) syncDefinitions(defs);
      const schemas = readServiceSchemas(gSvc);
      if (schemas.length > 0) syncCatalog(schemas);
    } catch {}
  }

  function refreshAgentCatalog(agent, toolsSvc) {
    try {
      const st = getState(agent);
      const gSvc = toolsSvc ?? globalToolsSvc;
      const aSvc = agent?.ctx?.tools;
      // 同步完整工具定义（含 execute / output.render），同时兼容 DSH 0.2.x definitions() 与 0.3.0 getAll()
      const gDefs = readServiceDefinitions(gSvc);
      if (gDefs.length > 0) syncDefinitions(gDefs, st);
      const aDefs = readServiceDefinitions(aSvc, agent);
      if (aDefs.length > 0) syncDefinitions(aDefs, st);
      // 优先从全局未受限目录获取完整工具清单；若无则退回当前 agent 视角
      let schemas = readServiceSchemas(gSvc);
      if (schemas.length === 0) {
        schemas = readServiceSchemas(aSvc, agent);
      }
      if (schemas.length > 0) {
        syncCatalog(schemas);
        for (const s of schemas) {
          if (typeof s?.name === 'string' && !isMetaTool(s.name)) {
            st.catalog.set(s.name, s);
          }
        }
      }
    } catch {}
  }

  /**
   * 通过新版 DSH 官方 API `agent.ctx.tools.restrict({ deny })` 对单个 agent 应用隐藏掩码。
   * - 先解除该 agent 旧掩码，再根据当前 cfg 与 activated 集合重新计算 deny 列表；
   * - 仅将当前全局/祖先确实存在的工具名放入 deny（避免 restrict 校验报 unknown tool）。
   */
  function applyAgentRestriction(agent) {
    if (!agent || disposed || restrictingAgents.has(agent)) return;
    const st = agentStates.get(agent);
    if (!st) return;
    restrictingAgents.add(agent);
    try {
      // 先释放旧掩码，以便读到未受限的真实可见工具集合
      if (typeof st.removeRestrict === 'function') {
        try { st.removeRestrict(); } catch {}
        st.removeRestrict = undefined;
      }
      const restrictFn = agent?.ctx?.tools?.restrict;
      if (typeof restrictFn !== 'function') return;
      if (!cfg.enabled || !st.metaRegistered) {
        diag.lastDeniedCount = 0;
        flushDiag();
        return;
      }

      // 读取该 agent 当前可见的全部候选工具（此时已释放旧 restrict，兼容 DSH 0.2.x definitions/schemas 与 0.3.0 getAll）
      const agentDefs = readServiceDefinitions(agent.ctx.tools, agent);
      if (agentDefs.length > 0) syncDefinitions(agentDefs, st);
      const globalDefs = readServiceDefinitions(globalToolsSvc);
      if (globalDefs.length > 0) syncDefinitions(globalDefs, st);

      let candidateSchemas = readServiceSchemas(agent.ctx.tools, agent);
      if (candidateSchemas.length === 0) {
        candidateSchemas = readServiceSchemas(globalToolsSvc);
      }

      syncCatalog(candidateSchemas);
      for (const s of candidateSchemas) {
        if (typeof s?.name === 'string' && !isMetaTool(s.name)) {
          st.catalog.set(s.name, s);
        }
      }

      const deny = [];
      for (const s of candidateSchemas) {
        const name = s?.name;
        if (typeof name !== 'string' || name === 'run_code' || isMetaTool(name) || GUARD_TOOLS.includes(name)) continue;
        const disposition = evaluateToolDisposition(name, cfg);
        if (disposition === 'disabled') {
          deny.push(name);
        } else if (disposition === 'lazy' && !st.activated.has(name)) {
          deny.push(name);
        }
      }

      if (deny.length === 0) {
        diag.lastDeniedCount = 0;
        flushDiag();
        return;
      }

      try {
        const rm = restrictFn.call(agent.ctx.tools, { deny });
        if (typeof rm === 'function') st.removeRestrict = rm;
        diag.restrictedAgents = [...agentStates.values()].filter((x) => typeof x.removeRestrict === 'function').length;
        diag.lastDeniedCount = deny.length;
        diag.lastError = '';
        flushDiag();
      } catch (err) {
        try {
          const globalNames = new Set(
            readServiceSchemas(globalToolsSvc)
              .map((x) => x?.name)
              .filter((n) => Boolean(n) && n !== 'run_code')
          );
          const safeDeny = globalNames.size > 0 ? deny.filter((n) => globalNames.has(n)) : [];
          if (safeDeny.length > 0) {
            const rm = restrictFn.call(agent.ctx.tools, { deny: safeDeny });
            if (typeof rm === 'function') st.removeRestrict = rm;
            diag.restrictedAgents = [...agentStates.values()].filter((x) => typeof x.removeRestrict === 'function').length;
            diag.lastDeniedCount = safeDeny.length;
            diag.lastError = '';
            flushDiag();
            return;
          }
        } catch (retryErr) {
          diag.lastError = `restrict retry: ${retryErr?.message || String(retryErr)}`;
          flushDiag();
          warn(`[dsh-azure-glass] lazy-tools restrict retry failed: ${retryErr?.message || retryErr}`);
          return;
        }
        diag.lastError = `restrict: ${err?.message || String(err)}`;
        flushDiag();
        warn(`[dsh-azure-glass] lazy-tools restrict failed: ${err?.message || err}`);
      }
    } finally {
      restrictingAgents.delete(agent);
    }
  }

  function applyRestrictionAllAgents() {
    for (const agent of agentStates.keys()) {
      applyAgentRestriction(agent);
    }
  }

  function installAgent(agent, toolsSvc) {
    if (!agent || disposed || agentStates.has(agent)) return;
    const st = getState(agent);
    restrictingAgents.add(agent);
    try {
      refreshAgentCatalog(agent, toolsSvc);
      const register = agent?.ctx?.tools?.register;
      if (typeof register === 'function') {
        const meta = createLazyMetaTools(buildAgentAccessor(agent), { defineTool: defineToolFn });
        let okCount = 0;
        for (const t of [meta.toolSearch, meta.deferExecuteTool, meta.lazyToolCall]) {
          const rm = register.call(agent.ctx.tools, t);
          okCount += 1;
          if (typeof rm === 'function') st.removeTools.push(rm);
        }
        st.metaRegistered = okCount > 0;
        diag.metaRegisteredCount = okCount;
      }
      st.removePreExecute = installPreExecuteGuard(agent);
      if (typeof agent?.ctx?.on === 'function') {
        st.removeAssemble = agent.ctx.on('system-prompt/assemble', async (assembly, context, next) => {
          const assembled = typeof next === 'function' ? await next() : assembly;
          try {
            return applyAssemblyFilter(assembled, context?.scope ?? context?.agent ?? agent);
          } catch (err) {
            diag.lastError = `agentAssemble: ${err?.message || String(err)}`;
            flushDiag();
            return assembled;
          }
        });
      }
      diag.installedAgents = agentStates.size;
    } catch (err) {
      diag.lastError = `installAgent: ${err?.message || String(err)}`;
      flushDiag();
      warn(`[dsh-azure-glass] lazy-tools installAgent skipped: ${err?.message || err}`);
      uninstallAgent(agent);
      return;
    } finally {
      restrictingAgents.delete(agent);
    }
    applyAgentRestriction(agent);
    flushDiag();
  }

  function uninstallAgent(agent) {
    const st = agentStates.get(agent);
    if (!st) return;
    agentStates.delete(agent);
    proxyInFlight.delete(agent);
    for (const rm of st.removeTools) {
      try { rm(); } catch {}
    }
    try { st.removeRestrict?.(); } catch {}
    try { st.removePreExecute?.(); } catch {}
    try { st.removeAssemble?.(); } catch {}
  }

  /**
   * 过滤 system-prompt/assemble 的 tools 列表（不可变浅拷贝，绝不修改 sections，fail-open，幂等）。
   */
  function applyAssemblyFilter(assembly, agent) {
    if (!assembly || !Array.isArray(assembly.tools)) return assembly;
    if (filteredAssemblies.has(assembly)) return assembly;
    syncCatalog(assembly.tools);
    if (agent && !agentStates.has(agent)) {
      installAgent(agent);
    }
    const st = agent ? getState(agent) : null;
    if (st) {
      for (const t of assembly.tools) {
        if (typeof t?.name === 'string' && !isMetaTool(t.name)) st.catalog.set(t.name, t);
      }
    }
    diag.assembleCalls += 1;
    diag.lastAssembleRaw = assembly.tools.length;
    if (!cfg.enabled) {
      diag.lastAssembleKept = assembly.tools.length;
      flushDiag();
      return assembly;
    }

    // 只要当前工具列表里已有 tool_search（或已成功注册元工具），即可安全过滤；否则 fail-open
    const hasMetaInAssembly = assembly.tools.some((t) => t?.name === 'tool_search');
    if (!hasMetaInAssembly && !st?.metaRegistered && opts.allowFilterWithoutMeta !== true) {
      diag.lastAssembleKept = assembly.tools.length;
      flushDiag();
      return assembly;
    }

    const kept = [];
    for (const t of assembly.tools) {
      const name = t?.name;
      if (typeof name !== 'string' || isMetaTool(name) || GUARD_TOOLS.includes(name)) {
        kept.push(t);
        continue;
      }
      const disposition = evaluateToolDisposition(name, cfg);
      if (disposition === 'always') {
        kept.push(t);
      } else if (disposition === 'lazy' && st?.activated.has(name)) {
        kept.push(t);
      }
      // disabled 或未激活的 lazy 工具均隐藏；proxy 模式不写入 activated（除非降级），保持 tools 恒定
    }
    diag.lastAssembleKept = kept.length;
    flushDiag();
    if (kept.length === assembly.tools.length) {
      filteredAssemblies.add(assembly);
      return assembly;
    }
    const nextAssembly = { ...assembly, tools: kept };
    filteredAssemblies.add(assembly);
    filteredAssemblies.add(nextAssembly);
    return nextAssembly;
  }

  const disposers = [];

  function registerAssembleListener(targetCtx) {
    if (typeof targetCtx?.on !== 'function') return;
    disposers.push(targetCtx.on('system-prompt/assemble', async (assembly, context, next) => {
      const assembled = typeof next === 'function' ? await next() : assembly;
      try {
        const agent = context?.scope ?? context?.agent ?? assembled?.agent ?? null;
        return applyAssemblyFilter(assembled, agent);
      } catch (err) {
        diag.lastError = `assemble: ${err?.message || String(err)}`;
        flushDiag();
        warn(`[dsh-azure-glass] lazy-tools assembly filter failed: ${err?.message || err}`);
        return assembled;
      }
    }));
  }

  function mountAgentHooks(targetCtx) {
    if (targetCtx?.tools) globalToolsSvc = targetCtx.tools;
    const on = targetCtx?.on;
    if (typeof on !== 'function') return;

    registerAssembleListener(targetCtx);

    disposers.push(on.call(targetCtx, 'agent/created', ({ agent } = {}) => {
      installAgent(agent, targetCtx.tools);
    }));

    disposers.push(on.call(targetCtx, 'agent/disposed', ({ agent } = {}) => {
      uninstallAgent(agent);
    }));

    disposers.push(on.call(targetCtx, 'tools/change', () => {
      refreshGlobalCatalog(targetCtx.tools);
      for (const agent of agentStates.keys()) {
        if (restrictingAgents.has(agent)) continue;
        refreshAgentCatalog(agent, targetCtx.tools);
        applyAgentRestriction(agent);
      }
      flushDiag();
    }));

    // 先采集全局工具目录（即使尚未创建任何会话/agent，仪表盘也能立即显示全部全局工具与分组统计）
    refreshGlobalCatalog(targetCtx.tools);

    // 对已存活的 agent 立刻安装并采集工具目录
    try {
      const list = typeof targetCtx?.agents?.list === 'function' ? targetCtx.agents.list() : [];
      for (const agent of list) {
        installAgent(agent, targetCtx.tools);
      }
    } catch (err) {
      warn(`[dsh-azure-glass] lazy-tools initial agent scan skipped: ${err?.message || err}`);
    }
    flushDiag();
  }

  // 在 DSH 宿主中按需注入 ['agents', 'tools'] 和 ['systemPrompt'] 服务；无 inject 的测试环境直接挂在 ctx 上
  if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['agents', 'tools'], (subCtx) => {
        if (disposed) return;
        diag.injected = true;
        globalToolsSvc = subCtx.tools ?? globalToolsSvc;
        mountAgentHooks(subCtx);
      });
    } catch (err) {
      diag.lastError = `inject(agents,tools): ${err?.message || String(err)}`;
      warn(`[dsh-azure-glass] lazy-tools inject(agents,tools) skipped: ${err?.message || err}`);
    }
    try {
      ctx.inject(['systemPrompt'], (spCtx) => {
        if (disposed) return;
        diag.systemPromptInjected = true;
        registerAssembleListener(spCtx);
        flushDiag();
      });
    } catch (err) {
      diag.lastError = `inject(systemPrompt): ${err?.message || String(err)}`;
      warn(`[dsh-azure-glass] lazy-tools inject(systemPrompt) skipped: ${err?.message || err}`);
    }
  } else {
    mountAgentHooks(ctx);
  }

  // ---------------------------------------------------------------------------
  // HTTP 管理路由（复用主插件 registerRoute / withRequestGuard / setCors）
  // ---------------------------------------------------------------------------
  const readBody = typeof opts.readJsonBody === 'function'
    ? (req) => opts.readJsonBody(req, 512 * 1024)
    : (req) => new Promise((resolve, reject) => {
        let data = '';
        let settled = false;
        const fail = (err) => { if (!settled) { settled = true; reject(err); } };
        req.on('data', (c) => {
          data += c;
          if (data.length > 512 * 1024) {
            fail(new Error('request body too large'));
            req.destroy();
          }
        });
        req.on('end', () => {
          if (settled) return;
          settled = true;
          try { resolve(data ? JSON.parse(data) : {}); } catch (err) { reject(err); }
        });
        req.on('error', fail);
      });

  const sendJson = typeof opts.sendJson === 'function'
    ? opts.sendJson
    : (res, status, obj) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(obj));
      };

  const setCors = typeof opts.setCors === 'function'
    ? opts.setCors
    : (_req, _res) => false;

  const guard = typeof opts.withRequestGuard === 'function'
    ? opts.withRequestGuard
    : (_c, handler) => handler;

  function resetAgentStates() {
    for (const st of agentStates.values()) st.activated.clear();
  }

  const routes = {
    'GET /api/azure-glass/lazy-tools/state': async (_req, res) => {
      // 每次拉状态前同步全局目录与已存活 agent 目录，保证未发消息前也能立即展示真实统计
      refreshGlobalCatalog();
      for (const agent of agentStates.keys()) refreshAgentCatalog(agent);
      flushDiag();
      sendJson(res, 200, {
        ok: true,
        config: cfg,
        stats: buildGroupStats(latestCatalog, cfg),
        metaReady: diag.metaRegisteredCount > 0,
        diag
      });
    },
    'POST /api/azure-glass/lazy-tools/config': async (req, res) => {
      const payload = await readBody(req);
      cfg = writeLazyConfig(storeDir, { ...cfg, ...(payload && typeof payload === 'object' ? payload : {}) });
      applyRestrictionAllAgents();
      sendJson(res, 200, { ok: true, config: cfg, stats: buildGroupStats(latestCatalog, cfg), diag });
    },
    'POST /api/azure-glass/lazy-tools/reset': async (_req, res) => {
      cfg = writeLazyConfig(storeDir, { ...DEFAULT_LAZY_CONFIG, groupModes: {} });
      resetAgentStates();
      applyRestrictionAllAgents();
      sendJson(res, 200, { ok: true, config: cfg, stats: buildGroupStats(latestCatalog, cfg), diag });
    }
  };

  const registerRouteFn = typeof opts.registerRoute === 'function'
    ? opts.registerRoute
    : typeof ctx?.webServer?.register === 'function'
      ? (def) => ctx.webServer.register(def)
      : typeof ctx?.webServer?.registerRoute === 'function'
        ? (def) => ctx.webServer.registerRoute(def)
        : null;

  if (typeof registerRouteFn === 'function') {
    for (const [key, handler] of Object.entries(routes)) {
      const [method, routePath] = key.split(' ');
      try {
        registerRouteFn({
          kind: 'exact',
          path: routePath,
          handler: guard(ctx, async (req, res) => {
            if (setCors(req, res)) return;
            if (req.method !== method) {
              return sendJson(res, 405, { ok: false, error: 'method not allowed' });
            }
            try {
              await handler(req, res);
            } catch (err) {
              sendJson(res, 500, { ok: false, error: err?.message || String(err) });
            }
          })
        });
      } catch (err) {
        warn(`[dsh-azure-glass] lazy-tools route ${key} registration failed: ${err?.message || err}`);
      }
    }
  }

  log(`[dsh-azure-glass] lazy-tools registered (mode=${cfg.mode}, defer=${cfg.defer.join(',')})`);

  return {
    getConfig: () => cfg,
    setConfig: (next) => { cfg = normalizeLazyConfig(next); return cfg; },
    reloadConfig: () => { cfg = readLazyConfig(storeDir); return cfg; },
    getCatalog: () => latestCatalog,
    getState,
    getStats: () => buildGroupStats(latestCatalog, cfg),
    applyAssemblyFilter,
    installPreExecuteGuard,
    installAgent,
    routes,
    dispose() {
      disposed = true;
      for (const agent of [...agentStates.keys()]) uninstallAgent(agent);
      for (const d of disposers.splice(0)) {
        try { if (typeof d === 'function') d(); } catch {}
      }
    }
  };
}

export default registerLazyTools;
