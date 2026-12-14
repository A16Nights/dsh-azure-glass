/**
 * Unit tests for modules/lazy-tools (node:test + node:assert/strict).
 * Run: node --test tests/lazy-tools.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import {
  GUARD_TOOLS,
  DEFAULT_LAZY_CONFIG,
  normalizeLazyConfig,
  readLazyConfig,
  writeLazyConfig,
  classifyToolGroup,
  matchPattern,
  evaluateToolDisposition,
  estimateSchemaTokens,
  buildGroupStats
} from '../modules/lazy-tools/config.js';
import { searchCatalog } from '../modules/lazy-tools/search.js';
import { createLazyMetaTools } from '../modules/lazy-tools/tools.js';
import { registerLazyTools } from '../modules/lazy-tools/index.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-tools-test-'));
}

function makeTool(name, description = `desc of ${name}`) {
  return {
    name,
    description,
    parameters: { type: 'object', properties: { q: { type: 'string' } } }
  };
}

function buildCatalog() {
  return new Map([
    ['read', makeTool('read')],
    ['bash', makeTool('bash')],
    ['dsh_browser_navigate', makeTool('dsh_browser_navigate', 'Open a URL in the browser 打开网页')],
    ['dsh_browser_click', makeTool('dsh_browser_click', 'Click an element 点击元素')],
    ['bili_search', makeTool('bili_search', 'Search videos on bilibili 搜索B站视频')],
    ['heybox_news', makeTool('heybox_news', 'Fetch news from heybox 小黑盒资讯')],
    ['github', makeTool('github', 'GitHub operations')],
    ['memory_store', makeTool('memory_store')]
  ]);
}

function fakeDefineTool(spec) {
  return { ...spec, __definedByDshTools: true };
}

/** 构造模拟真实 DSH 协议的 ctx（waterfall assemble + webServer.register） */
function makeFakeCtx() {
  const bus = new Map();
  const registeredRoutes = [];
  const ctx = {
    logger: { info() {}, warn() {} },
    webServer: {
      register(def) {
        registeredRoutes.push(def);
        return () => {};
      }
    },
    _bus: bus,
    _registeredRoutes: registeredRoutes,
    on(event, handler) {
      if (!bus.has(event)) bus.set(event, []);
      bus.get(event).push(handler);
      return () => {
        const list = bus.get(event);
        const idx = list?.indexOf(handler) ?? -1;
        if (idx >= 0) list.splice(idx, 1);
      };
    },
    async emit(event, ...args) {
      for (const h of bus.get(event) || []) await h(...args);
    },
    async waterfall(event, value, context) {
      let cur = value;
      for (const h of bus.get(event) || []) {
        cur = await h(cur, context);
      }
      return cur;
    }
  };
  return ctx;
}

/** 构造模拟真实 DSH Agent（agent.ctx.tools.register + middleware tools/pre-execute） */
function makeFakeAgent(withExecute = true) {
  const preHandlers = [];
  const registered = new Map();
  const executed = [];
  const tools = {
    register(tool) {
      registered.set(tool.name, tool);
      return () => registered.delete(tool.name);
    },
    schemas() {
      return [...buildCatalog().values()];
    }
  };
  if (withExecute) {
    tools.execute = async (toolName, args) => {
      executed.push([toolName, args]);
      return { echo: toolName, args };
    };
  }
  const agent = {
    ctx: {
      on(event, handler) {
        if (event === 'tools/pre-execute') preHandlers.push(handler);
        return () => {
          const idx = preHandlers.indexOf(handler);
          if (idx >= 0) preHandlers.splice(idx, 1);
        };
      },
      tools
    },
    _preHandlers: preHandlers,
    _registered: registered,
    _executed: executed
  };
  /** 模拟 DSH 真实 tools/pre-execute 中间件链：放行返回 { kind: 'allow' }，拒绝返回 { kind: 'deny', reason } */
  agent.runPreExecute = async (toolName) => {
    let idx = 0;
    const next = async () => {
      if (idx >= preHandlers.length) return { kind: 'allow' };
      const h = preHandlers[idx++];
      return await h({ name: toolName }, next);
    };
    return await next();
  };
  return agent;
}

// ---------- config.js ----------

test('matchPattern 支持全匹配 / 前缀 / 后缀 / 精确', () => {
  assert.equal(matchPattern('anything', '*'), true);
  assert.equal(matchPattern('memory_store', 'memory_*'), true);
  assert.equal(matchPattern('soul_profile', 'soul_*'), true);
  assert.equal(matchPattern('foo_bar', '*_bar'), true);
  assert.equal(matchPattern('foo_baz', '*_bar'), false);
  assert.equal(matchPattern('read', 'read'), true);
  assert.equal(matchPattern('readx', 'read'), false);
  assert.equal(matchPattern('read_file', 'read'), false);
});

test('自保守卫：守卫工具永远 always，不会被 defer 捕获', () => {
  const cfg = normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG, defer: ['*'], noDefer: [] });
  for (const g of GUARD_TOOLS) {
    assert.equal(evaluateToolDisposition(g, cfg), 'always');
  }
  const hostile = normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG, groupModes: { core: 'disabled' } });
  assert.equal(evaluateToolDisposition('tool_search', hostile), 'always');
  assert.equal(evaluateToolDisposition('lazy_tool_call', hostile), 'always');
  assert.equal(evaluateToolDisposition('run_code', hostile), 'always');
});

test('evaluateToolDisposition：noDefer 优先于 defer，groupModes 覆写生效', () => {
  const cfg = normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG });
  assert.equal(evaluateToolDisposition('read', cfg), 'always');
  assert.equal(evaluateToolDisposition('memory_store', cfg), 'always');
  assert.equal(evaluateToolDisposition('dsh_browser_click', cfg), 'lazy');
  assert.equal(evaluateToolDisposition('bili_search', cfg), 'lazy');

  const custom = normalizeLazyConfig({
    ...DEFAULT_LAZY_CONFIG,
    groupModes: { browser: 'disabled', bilibili: 'always' }
  });
  assert.equal(evaluateToolDisposition('dsh_browser_click', custom), 'disabled');
  assert.equal(evaluateToolDisposition('bili_search', custom), 'always');

  const none = normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG, defer: [] });
  assert.equal(evaluateToolDisposition('bili_search', none), 'always');
});

test('classifyToolGroup 分组正确', () => {
  assert.equal(classifyToolGroup('dsh_browser_click'), 'browser');
  assert.equal(classifyToolGroup('windows_computer_use_screenshot'), 'desktop');
  assert.equal(classifyToolGroup('independent_input'), 'desktop');
  assert.equal(classifyToolGroup('bili_search'), 'bilibili');
  assert.equal(classifyToolGroup('heybox_news'), 'heybox');
  assert.equal(classifyToolGroup('github'), 'github');
  assert.equal(classifyToolGroup('get_issue'), 'github');
  assert.equal(classifyToolGroup('create_pull_request'), 'github');
  assert.equal(classifyToolGroup('search_repositories'), 'github');
  assert.equal(classifyToolGroup('memory_store'), 'memory');
  assert.equal(classifyToolGroup('soul_profile'), 'memory');
  assert.equal(classifyToolGroup('cg_render'), 'memory');
  assert.equal(classifyToolGroup('read'), 'core');
  assert.equal(classifyToolGroup('bash'), 'core');
  assert.equal(classifyToolGroup('tool_search'), 'core');
  assert.equal(classifyToolGroup('myplugin_tool'), 'myplugin');
  assert.equal(classifyToolGroup('weird'), 'other');
});

test('estimateSchemaTokens 与 buildGroupStats 统计正确', () => {
  const t = makeTool('x');
  assert.equal(estimateSchemaTokens(t), Math.ceil(JSON.stringify(t).length / 3.2));

  const stats = buildGroupStats(buildCatalog(), normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG }));
  assert.equal(stats.total, 8);
  const cfg = normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG });
  const expectedAlways = [...buildCatalog().keys()].filter((n) => evaluateToolDisposition(n, cfg) === 'always');
  assert.equal(stats.always, expectedAlways.length);
  assert.equal(stats.lazy + stats.always + stats.disabled, stats.total);
  assert.ok(stats.rawTokens >= stats.slimTokens);
  assert.ok(stats.savingPct > 0);
  for (let i = 1; i < stats.groups.length; i += 1) {
    assert.ok(stats.groups[i - 1].tokens >= stats.groups[i].tokens);
  }
});

test('配置文件原子读写与 reset', () => {
  const dir = tmpDir();
  try {
    const def = readLazyConfig(dir);
    assert.deepEqual(def, normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG }));
    const written = writeLazyConfig(dir, { enabled: false, mode: 'activate', groupModes: { browser: 'disabled' } });
    assert.equal(written.enabled, false);
    assert.equal(written.mode, 'activate');
    assert.equal(written.groupModes.browser, 'disabled');
    assert.ok(fs.existsSync(path.join(dir, 'lazy-tools.json')));
    assert.deepEqual(fs.readdirSync(dir), ['lazy-tools.json']);
    const reread = readLazyConfig(dir);
    assert.equal(reread.enabled, false);
    assert.equal(reread.mode, 'activate');
    fs.writeFileSync(path.join(dir, 'lazy-tools.json'), '{broken json', 'utf-8');
    assert.deepEqual(readLazyConfig(dir), normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- search.js ----------

test('searchCatalog 精确名 + 中英文关键词加权检索', () => {
  const catalog = buildCatalog();
  const byName = searchCatalog(catalog, { tool_names: ['dsh_browser_click'] });
  assert.equal(byName.length, 1);
  assert.equal(byName[0].name, 'dsh_browser_click');
  assert.equal(byName[0].score, 100);
  assert.equal(byName[0].group, 'browser');
  assert.ok(byName[0].parameters && typeof byName[0].parameters === 'object');

  const en = searchCatalog(catalog, { queries: ['browser'] });
  assert.ok(en.length >= 2);
  assert.ok(en.some((m) => m.name === 'dsh_browser_navigate'));

  const zh = searchCatalog(catalog, { queries: ['打开网页'] });
  assert.equal(zh[0]?.name, 'dsh_browser_navigate');

  const zh2 = searchCatalog(catalog, { queries: ['小黑盒'] });
  assert.equal(zh2[0]?.name, 'heybox_news');

  assert.ok(searchCatalog(catalog, { queries: ['a'], limit: 2 }).length <= 2);
});

// ---------- tools.js（DSH defineTool 协议） ----------

test('createLazyMetaTools：proxy 模式 tool_search 不改激活集并渲染 lazy_tool_call 提示', async () => {
  const activated = [];
  const accessor = {
    getCatalog: () => buildCatalog(),
    getConfig: () => normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG, mode: 'proxy' }),
    activateTool: (n) => activated.push(n)
  };
  const { toolSearch } = createLazyMetaTools(accessor, { defineTool: fakeDefineTool });
  assert.equal(toolSearch.__definedByDshTools, true);
  const res = await toolSearch.execute({ tool_names: ['dsh_browser_click'] });
  assert.equal(res.mode, 'proxy');
  assert.equal(res.matches.length, 1);
  assert.deepEqual(activated, []);
  const rendered = toolSearch.output.render({}, res);
  assert.match(rendered[0].text, /lazy_tool_call/);
});

test('createLazyMetaTools：activate 模式 defer_execute_tool 激活工具', async () => {
  const activated = [];
  const accessor = {
    getCatalog: () => buildCatalog(),
    getConfig: () => normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG, mode: 'activate' }),
    activateTool: (n) => activated.push(n)
  };
  const { deferExecuteTool } = createLazyMetaTools(accessor, { defineTool: fakeDefineTool });
  const res = await deferExecuteTool.execute({ toolName: 'bili_search' });
  assert.equal(res.mode, 'activate');
  assert.equal(res.status, 'loaded');
  assert.deepEqual(activated, ['bili_search']);

  const missing = await deferExecuteTool.execute({ toolName: 'nope' });
  assert.equal(missing.status, 'unavailable');
});

// ---------- index.js（DSH 真实协议集成） ----------

test('proxy 模式：immutable assembly.tools 恒定、不碰 sections、pre-execute 严格遵守 next/deny 协议', async () => {
  const dir = tmpDir();
  try {
    const ctx = makeFakeCtx();
    const controller = registerLazyTools(ctx, { storeDir: dir, logger: ctx.logger, defineTool: fakeDefineTool });
    const agent = makeFakeAgent(true);
    await ctx.emit('agent/created', { agent });

    for (const n of ['tool_search', 'defer_execute_tool', 'lazy_tool_call']) {
      assert.ok(agent._registered.has(n), `meta tool ${n} registered via agent.ctx.tools.register`);
    }

    const fullTools = [...buildCatalog().values()];
    const originalSections = [{ id: 'base' }];
    const assembly1 = { tools: fullTools, sections: originalSections };
    const out1 = await ctx.waterfall('system-prompt/assemble', assembly1, { scope: agent });

    assert.ok(out1.tools.length < fullTools.length, 'lazy tools hidden');
    assert.ok(out1.tools.every((t) => evaluateToolDisposition(t.name, controller.getConfig()) === 'always'));
    assert.deepEqual(out1.sections, originalSections, 'sections 未被篡改');
    assert.equal(assembly1.tools.length, fullTools.length, '原始 assembly 未被原地破坏');

    const out2 = await ctx.waterfall('system-prompt/assemble', { tools: fullTools, sections: originalSections }, { scope: agent });
    assert.equal(out2.tools.length, out1.tools.length, 'tools 数组恒定');

    // 直接调用被延迟工具 -> 返回 { kind: 'deny', reason }
    const verdict = await agent.runPreExecute('dsh_browser_click');
    assert.equal(verdict.kind, 'deny');
    assert.match(verdict.reason, /tool_search/);

    // 守卫工具和 always 工具放行 -> { kind: 'allow' }
    assert.equal((await agent.runPreExecute('tool_search')).kind, 'allow');
    assert.equal((await agent.runPreExecute('lazy_tool_call')).kind, 'allow');
    assert.equal((await agent.runPreExecute('read')).kind, 'allow');

    // 通过 lazy_tool_call 代理执行 -> 正常透传
    const lazy = agent._registered.get('lazy_tool_call');
    const result = await lazy.execute({ toolName: 'dsh_browser_click', arguments: { q: 'hi' } });
    assert.equal(result.ok, true);
    assert.equal(agent._executed.length, 1);
    assert.equal(agent._executed[0][0], 'dsh_browser_click');
    assert.deepEqual(agent._executed[0][1], { q: 'hi' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('activate 模式：tool_search 后激活工具出现在后续 assembly 且守卫放行', async () => {
  const dir = tmpDir();
  try {
    const ctx = makeFakeCtx();
    const controller = registerLazyTools(ctx, { storeDir: dir, logger: ctx.logger, defineTool: fakeDefineTool });
    controller.setConfig({ ...DEFAULT_LAZY_CONFIG, mode: 'activate' });
    const agent = makeFakeAgent(true);
    await ctx.emit('agent/created', { agent });

    const fullTools = [...buildCatalog().values()];
    const out1 = await ctx.waterfall('system-prompt/assemble', { tools: fullTools }, { scope: agent });
    assert.ok(!out1.tools.some((t) => t.name === 'dsh_browser_click'));
    assert.equal((await agent.runPreExecute('dsh_browser_click')).kind, 'deny');

    const search = agent._registered.get('tool_search');
    const res = await search.execute({ tool_names: ['dsh_browser_click'] });
    assert.equal(res.mode, 'activate');
    assert.equal((await agent.runPreExecute('dsh_browser_click')).kind, 'allow');

    const out2 = await ctx.waterfall('system-prompt/assemble', { tools: fullTools }, { scope: agent });
    assert.ok(out2.tools.some((t) => t.name === 'dsh_browser_click'));

    await ctx.emit('agent/disposed', { agent });
    assert.equal(agent._registered.size, 0, 'disposed 后已注销元工具');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('disabled 工具：assembly 剔除且 lazy_tool_call 拒绝执行', async () => {
  const dir = tmpDir();
  try {
    const ctx = makeFakeCtx();
    const controller = registerLazyTools(ctx, { storeDir: dir, logger: ctx.logger, defineTool: fakeDefineTool });
    controller.setConfig({ ...DEFAULT_LAZY_CONFIG, groupModes: { bilibili: 'disabled' } });
    const agent = makeFakeAgent(true);
    await ctx.emit('agent/created', { agent });
    const fullTools = [...buildCatalog().values()];
    const out = await ctx.waterfall('system-prompt/assemble', { tools: fullTools }, { scope: agent });
    assert.ok(!out.tools.some((t) => t.name === 'bili_search'));
    const lazy = agent._registered.get('lazy_tool_call');
    const res = await lazy.execute({ toolName: 'bili_search' });
    assert.equal(res.ok, false);
    assert.match(res.text, /disabled/);
    assert.equal(agent._executed.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP 路由：state / config / reset', async () => {
  const dir = tmpDir();
  try {
    const ctx = makeFakeCtx();
    const controller = registerLazyTools(ctx, {
      storeDir: dir,
      logger: ctx.logger,
      defineTool: fakeDefineTool,
      withRequestGuard: (_c, handler) => handler
    });
    const routes = new Map(ctx._registeredRoutes.map((r) => [r.path, r.handler]));
    assert.ok(routes.has('/api/azure-glass/lazy-tools/state'));
    assert.ok(routes.has('/api/azure-glass/lazy-tools/config'));
    assert.ok(routes.has('/api/azure-glass/lazy-tools/reset'));

    const agent = makeFakeAgent(true);
    await ctx.emit('agent/created', { agent });

    function makeRes() {
      return {
        statusCode: 0,
        headers: {},
        setHeader(k, v) { this.headers[k] = v; },
        end(body) { this.body = body; }
      };
    }

    const res1 = makeRes();
    await routes.get('/api/azure-glass/lazy-tools/state')({ method: 'GET' }, res1);
    assert.equal(res1.statusCode, 200);
    const state1 = JSON.parse(res1.body);
    assert.equal(state1.ok, true);
    assert.equal(state1.stats.total, 8);
    assert.equal(state1.config.mode, 'proxy');

    const req = new EventEmitter();
    req.method = 'POST';
    const res3 = makeRes();
    const p = routes.get('/api/azure-glass/lazy-tools/config')(req, res3);
    req.emit('data', JSON.stringify({ mode: 'activate', groupModes: { browser: 'disabled' } }));
    req.emit('end');
    await p;
    assert.equal(res3.statusCode, 200);
    assert.equal(controller.getConfig().mode, 'activate');
    assert.equal(controller.getConfig().groupModes.browser, 'disabled');
    assert.equal(readLazyConfig(dir).mode, 'activate');

    controller.getState(agent).activated.add('bili_search');
    const req4 = new EventEmitter();
    req4.method = 'POST';
    const res4 = makeRes();
    const p4 = routes.get('/api/azure-glass/lazy-tools/reset')(req4, res4);
    req4.emit('data', '');
    req4.emit('end');
    await p4;
    assert.equal(res4.statusCode, 200);
    assert.deepEqual(controller.getConfig(), normalizeLazyConfig({ ...DEFAULT_LAZY_CONFIG }));
    assert.equal(controller.getState(agent).activated.size, 0);

    const res5 = makeRes();
    await routes.get('/api/azure-glass/lazy-tools/state')({ method: 'POST' }, res5);
    assert.equal(res5.statusCode, 405);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('enabled=false 时不过滤 assembly 且守卫放行一切', async () => {
  const dir = tmpDir();
  try {
    const ctx = makeFakeCtx();
    const controller = registerLazyTools(ctx, { storeDir: dir, logger: ctx.logger, defineTool: fakeDefineTool });
    controller.setConfig({ ...DEFAULT_LAZY_CONFIG, enabled: false });
    const agent = makeFakeAgent(true);
    await ctx.emit('agent/created', { agent });
    const fullTools = [...buildCatalog().values()];
    const out = await ctx.waterfall('system-prompt/assemble', { tools: fullTools }, { scope: agent });
    assert.equal(out.tools.length, fullTools.length);
    assert.equal((await agent.runPreExecute('dsh_browser_click')).kind, 'allow');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lazy_tool_call 底层无 execute 时优雅降级为激活', async () => {
  const dir = tmpDir();
  try {
    const ctx = makeFakeCtx();
    const controller = registerLazyTools(ctx, { storeDir: dir, logger: ctx.logger, defineTool: fakeDefineTool });
    const agent = makeFakeAgent(false);
    await ctx.emit('agent/created', { agent });
    const lazy = agent._registered.get('lazy_tool_call');
    const res = await lazy.execute({ toolName: 'bili_search' });
    assert.equal(res.ok, true);
    assert.match(res.text, /activated/);
    assert.ok(controller.getState(agent).activated.has('bili_search'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('新版 DSH 官方 agent.ctx.tools.restrict({ deny }) 掩码隐藏 + 全局 tools.get 代理执行', async () => {
  const dir = tmpDir();
  try {
    const ctx = makeFakeCtx();
    const deniedHistory = [];
    const activeDenied = new Set();
    const proxiedCalls = [];
    const agent = makeFakeAgent(false);
    agent.ctx.tools.restrict = ({ deny }) => {
      deniedHistory.push([...deny]);
      for (const n of deny) activeDenied.add(n);
      return () => {
        for (const n of deny) activeDenied.delete(n);
      };
    };
    agent.ctx.tools.get = (name) => {
      if (name === 'bili_search') {
        return {
          name,
          async execute(args) {
            proxiedCalls.push([name, args]);
            return { ok: true, args };
          }
        };
      }
      return null;
    };

    const controller = registerLazyTools(ctx, { storeDir: dir, logger: ctx.logger, defineTool: fakeDefineTool });
    await ctx.emit('agent/created', { agent });

    // restrict 被调用，且 dsh_browser_click / bili_search 等懒加载工具进入 deny，而 read / memory_store 保持可见
    assert.ok(deniedHistory.length >= 1, 'tools.restrict 被调用');
    assert.ok(activeDenied.has('dsh_browser_click'));
    assert.ok(activeDenied.has('bili_search'));
    assert.ok(!activeDenied.has('read'));
    assert.ok(!activeDenied.has('memory_store'));
    assert.ok(!activeDenied.has('tool_search'));

    // 低敏工具（bili_search）走 tools.get().execute 代理直调；高敏分组（browser）无管线时安全降级为激活
    const lazy = agent._registered.get('lazy_tool_call');
    const resLow = await lazy.execute({ toolName: 'bili_search', arguments: { q: 'ok' } });
    assert.equal(resLow.ok, true);
    assert.equal(proxiedCalls.length, 1);
    assert.deepEqual(proxiedCalls[0], ['bili_search', { q: 'ok' }]);

    const resHigh = await lazy.execute({ toolName: 'dsh_browser_click', arguments: { q: 'ok' } });
    assert.equal(resHigh.ok, true);
    assert.match(resHigh.text, /activated/);
    assert.ok(controller.getState(agent).activated.has('dsh_browser_click'));

    // agent/disposed 时自动解除 restrict 掩码
    await ctx.emit('agent/disposed', { agent });
    assert.equal(activeDenied.size, 0, 'disposed 后 restrict 掩码已解除');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DSH 0.2.2-rc.5 真实 ToolsService.execute(ToolBatchInput) + restrict + preset/when 工具代理执行', async () => {
  const dir = tmpDir();
  try {
    const ctx = makeFakeCtx();
    const preHandlers = [];
    const registered = new Map();
    const activeDenied = new Set();
    let toolsChangeCount = 0;
    const executedLog = [];
    let denyByApproval = false;

    // 模拟真实 DSH：全局仅有 read，job_list 注册在 preset/agent scope 且带 when 条件
    const presetDefs = new Map([
      ['read', {
        name: 'read',
        description: 'Read file',
        parameters: { type: 'object', properties: {} },
        async execute() { return { text: 'file content' }; }
      }],
      ['job_list', {
        name: 'job_list',
        description: 'List background jobs',
        parameters: { type: 'object', properties: { status: { type: 'string' } } },
        when: () => true,
        async execute(args, exec) {
          executedLog.push({ name: 'job_list', args, hasSignal: Boolean(exec?.signal) });
          if (args?.fail) throw new Error('boom from job_list');
          return { jobs: ['job-1'], status: args?.status || 'all' };
        },
        output: {
          render(_args, val) {
            return [{ type: 'text', text: `Jobs(${val.status}): ${val.jobs.join(', ')}` }];
          }
        }
      }]
    ]);

    const visibleDefs = (scope) => {
      const map = new Map();
      for (const [n, def] of presetDefs.entries()) {
        if (scope && activeDenied.has(n)) continue;
        if (!scope && n === 'job_list') continue; // 全局视图看不到 preset scope 的 job_list
        map.set(n, def);
      }
      for (const [n, def] of registered.entries()) map.set(n, def);
      return map;
    };

    const rawToolsSvc = {
      register(tool) {
        registered.set(tool.name, tool);
        return () => registered.delete(tool.name);
      },
      restrict({ deny }) {
        for (const n of deny) activeDenied.add(n);
        toolsChangeCount += 1;
        ctx.emit('tools/change');
        return () => {
          for (const n of deny) activeDenied.delete(n);
          toolsChangeCount += 1;
          ctx.emit('tools/change');
        };
      },
      definitions(scope) {
        return [...visibleDefs(scope).values()];
      },
      schemas(scope) {
        return [...visibleDefs(scope).values()].map(({ name, description, parameters }) => ({ name, description, parameters }));
      },
      get(name, scope, toolSet) {
        return toolSet !== undefined ? toolSet.view(scope).get(name) : visibleDefs(scope).get(name);
      },
      executable(name, scope, toolSet) {
        if (toolSet !== undefined) return toolSet.view(scope).get(name);
        const def = visibleDefs(scope).get(name);
        // 严格模拟 DSH：不传 toolSet 时，带 when 条件的工具返回 undefined -> UNKNOWN_TOOL
        return def && def.when === undefined ? def : undefined;
      },
      // 严格单参 ToolBatchInput（length === 1）
      async execute(input) {
        if (!input || !Array.isArray(input.calls)) {
          throw new Error('Tool batch execution failed');
        }
        const results = [];
        for (const block of input.calls) {
          const parsedArgs = block.arguments ? JSON.parse(block.arguments) : {};
          const tool = toolsSvc.executable(block.name, input.agent, input.toolSet);
          // 先走 pre-execute 守卫与审批链
          let idx = 0;
          const next = async () => {
            if (idx >= preHandlers.length) {
              return denyByApproval ? { kind: 'deny', reason: 'user rejected approval' } : { kind: 'allow' };
            }
            const h = preHandlers[idx++];
            return await h({ name: block.name, agent: input.agent }, next);
          };
          const decision = await next();
          if (decision.kind === 'deny') {
            results.push({
              callId: block.id,
              result: {
                isError: true,
                error: { message: decision.reason },
                content: [{ type: 'text', text: `Error: ${decision.reason}` }]
              }
            });
            continue;
          }
          if (!tool) {
            results.push({
              callId: block.id,
              result: {
                isError: true,
                error: { message: `unknown tool "${block.name}"`, info: { name: 'ToolNotFoundError', code: 'UNKNOWN_TOOL' } },
                content: [{ type: 'text', text: `Error: unknown tool "${block.name}"` }]
              }
            });
            continue;
          }
          try {
            const ret = await tool.execute(parsedArgs, { signal: input.signal, agent: input.agent });
            const content = tool.output?.render ? tool.output.render(parsedArgs, ret) : [{ type: 'text', text: JSON.stringify(ret) }];
            results.push({ callId: block.id, result: { isError: false, content } });
          } catch (err) {
            results.push({
              callId: block.id,
              result: {
                isError: true,
                error: { message: err.message },
                content: [{ type: 'text', text: `Error: ${err.message}` }]
              }
            });
          }
        }
        return { results, additionalContexts: [{ kind: 'note', text: 'ctx-extra' }], concluded: false };
      }
    };

    // 模拟真实 Cordis Service Proxy：每次属性访问均返回新的 bound 函数（toolsSvc.execute !== toolsSvc.execute）
    const toolsSvc = new Proxy(rawToolsSvc, {
      get(target, prop, receiver) {
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      }
    });

    assert.equal(toolsSvc.execute.length, 1, '模拟真实 DSH 单参 execute');
    assert.notEqual(toolsSvc.execute, toolsSvc.execute, '模拟 Cordis Proxy 每次属性读取返回新函数引用');

    const agent = {
      ctx: {
        on(event, handler) {
          if (event === 'tools/pre-execute') preHandlers.push(handler);
          return () => {
            const idx = preHandlers.indexOf(handler);
            if (idx >= 0) preHandlers.splice(idx, 1);
          };
        },
        tools: toolsSvc
      }
    };

    registerLazyTools(ctx, { storeDir: dir, logger: ctx.logger, defineTool: fakeDefineTool });
    await ctx.emit('agent/created', { agent });

    // 确认 job_list 已被 restrict 掩码隐藏，且 read 仍可见
    assert.ok(activeDenied.has('job_list'), 'job_list 已被 restrict 掩码');
    assert.ok(!activeDenied.has('read'), 'read 保持可见');
    const changeCountBefore = toolsChangeCount;

    // 通过 lazy_tool_call 代理执行被掩码且带 when 的 preset 工具 job_list
    const lazy = registered.get('lazy_tool_call');
    const deferred = [];
    const ac = new AbortController();
    const res = await lazy.execute(
      { toolName: 'job_list', arguments: { status: 'running' } },
      { agent, signal: ac.signal, deferContext: (c) => deferred.push(c) }
    );

    assert.equal(res.ok, true, `预期成功，实际: ${res.text}`);
    assert.equal(res.text, 'Jobs(running): job-1');
    assert.equal(executedLog.length, 1);
    assert.equal(executedLog[0].hasSignal, true, '透传了真实 AbortSignal');
    assert.deepEqual(deferred, [{ kind: 'note', text: 'ctx-extra' }], '透传了 additionalContexts');
    assert.equal(toolsChangeCount, changeCountBefore, '代理执行全程未动 restrict、零触发 tools/change，保住缓存');
    assert.ok(activeDenied.has('job_list'), '代理执行后掩码保持原样');

    // 工具内部抛错时返回 ok: false
    const errRes = await lazy.execute({ toolName: 'job_list', arguments: { fail: true } }, { agent, signal: ac.signal });
    assert.equal(errRes.ok, false);
    assert.match(errRes.text, /boom from job_list/);

    // 宿主审批拒绝时返回 ok: false（证明审批管线完整生效）
    denyByApproval = true;
    const deniedRes = await lazy.execute({ toolName: 'job_list', arguments: {} }, { agent, signal: ac.signal });
    assert.equal(deniedRes.ok, false);
    assert.match(deniedRes.text, /user rejected approval/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('无活跃 agent 时启动、tools/change 与 GET state 均能采集全局工具目录统计', async () => {
  const dir = tmpDir();
  try {
    const ctx = makeFakeCtx();
    const globalTools = [...buildCatalog().values()];
    ctx.tools = {
      schemas: () => globalTools,
      definitions: () => globalTools
    };
    ctx.agents = { list: () => [] };

    const controller = registerLazyTools(ctx, {
      storeDir: dir,
      logger: ctx.logger,
      defineTool: fakeDefineTool,
      withRequestGuard: (_c, handler) => handler
    });

    // 尚未创建任何 agent 时，启动即已完成全局工具采集
    assert.equal(controller.getStats().total, globalTools.length);
    assert.ok(controller.getStats().groups.length > 0);

    // 动态新增全局工具并触发 tools/change 后，state 路由能立刻看到最新数量
    globalTools.push(makeTool('custom_ping', 'Custom ping tool'));
    await ctx.emit('tools/change');
    const stateRoute = ctx._registeredRoutes.find((r) => r.path === '/api/azure-glass/lazy-tools/state');
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(body) { this.body = body; }
    };
    await stateRoute.handler({ method: 'GET' }, res);
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.stats.total, globalTools.length);
    assert.ok(body.stats.lazy > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DSH 0.3.0 ToolsService（getAll + restrict 禁 run_code + 忽略 toolSet 的 execute）全链路代理与降级', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-tools-030-'));
  try {
    let pingCalls = 0;
    const allTools = [
      { ...makeTool('read', 'Read file'), execute: async () => ({ text: 'read-ok' }) },
      { ...makeTool('run_code', 'PTC runner'), execute: async () => ({ text: 'ptc-ok' }) },
      { ...makeTool('custom_ping', 'Custom ping tool'), execute: async (args) => { pingCalls += 1; return { text: `pong:${args.msg}` }; } },
      { ...makeTool('windows_computer_use_click', 'Desktop click'), execute: async () => ({ text: 'clicked' }) }
    ];
    let deniedSet = new Set();
    const agentRegistered = [];

    const toolsSvc = {
      getAll(scope) {
        if (!scope) return [...allTools];
        return [...allTools.filter((t) => !deniedSet.has(t.name)), ...agentRegistered];
      },
      registered(name) {
        return allTools.find((t) => t.name === name);
      },
      register(def) {
        agentRegistered.push(def);
        return () => {
          const i = agentRegistered.indexOf(def);
          if (i >= 0) agentRegistered.splice(i, 1);
        };
      },
      restrict({ deny = [] }) {
        if (deny.includes('run_code')) {
          throw new Error('tools.restrict() cannot name reserved PTC program entry "run_code"');
        }
        deniedSet = new Set(deny);
        return () => { deniedSet = new Set(); };
      },
      async execute(input) {
        // 仿真 DSH 0.3.0：忽略 input.toolSet，只认 agent 当前未受限的工具
        const call = input.calls[0];
        if (deniedSet.has(call.name)) {
          return { results: [{ isError: true, error: { message: `unknown tool "${call.name}"` } }] };
        }
        const def = allTools.find((t) => t.name === call.name);
        return { results: [{ isError: false, value: await def.execute(JSON.parse(call.arguments || '{}')) }] };
      }
    };

    const listeners = new Map();
    const agent = {
      id: 'agent-030',
      ctx: {
        tools: toolsSvc,
        on(ev, fn) {
          if (!listeners.has(ev)) listeners.set(ev, []);
          listeners.get(ev).push(fn);
          return () => {};
        }
      }
    };

    const ctx = {
      tools: toolsSvc,
      agents: { list: () => [agent] },
      get(k) { return this[k]; },
      inject(deps, cb) { cb(ctx); return () => {}; },
      on(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
        return () => {};
      }
    };

    const routes = [];
    registerLazyTools(ctx, {
      storeDir: dir,
      registerRoute: (r) => routes.push(r),
      withRequestGuard: (_c, h) => h,
      setCors: () => false,
      readJsonBody: async () => ({}),
      sendJson: (res, code, data) => { res.statusCode = code; res.end(JSON.stringify(data)); }
    });

    // 1. run_code 不在 deny 中，custom_ping 和 windows_computer_use_click 被正确隐藏
    assert.ok(!deniedSet.has('run_code'));
    assert.ok(!deniedSet.has('read'));
    assert.ok(deniedSet.has('custom_ping'));
    assert.ok(deniedSet.has('windows_computer_use_click'));

    // 2. 低敏工具 custom_ping 在 DSH 0.3.0 execute 报 unknown tool 时自动走 targetDef.execute 代理成功
    const lazyCall = agentRegistered.find((t) => t.name === 'lazy_tool_call');
    assert.ok(lazyCall);
    const r1 = await lazyCall.execute({ toolName: 'custom_ping', arguments: { msg: 'hi' } }, { agent });
    assert.equal(pingCalls, 1);
    assert.match(JSON.stringify(r1), /pong:hi/);
    assert.ok(deniedSet.has('custom_ping'), 'proxy 模式低敏直调后不破坏 deny 掩码');

    // 3. 高敏桌面工具自动降级为临时激活以保留原生审批
    const r2 = await lazyCall.execute({ toolName: 'windows_computer_use_click', arguments: {} }, { agent });
    assert.match(JSON.stringify(r2), /has been activated for next turn/i);
    assert.ok(!deniedSet.has('windows_computer_use_click'), '高敏工具降级激活后从 deny 中放行');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DSH 0.2.0-rc.2 双参 execute(calls, opts) 收到字符串返回 [] 时自动数组批次重试与兜底降级', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-tools-020-'));
  try {
    const allTools = [
      { ...makeTool('ops_glob', 'Glob files'), execute: async (args) => ({ text: `glob:${args.pattern}` }) },
      { ...makeTool('ops_bash', 'Run bash'), execute: async (args) => ({ text: `bash:${args.cmd}` }) },
      { ...makeTool('windows_computer_use_click', 'Desktop click'), execute: async () => ({ text: 'clicked' }) }
    ];
    let deniedSet = new Set();
    const agentRegistered = [];

    const toolsSvc = {
      schemas() { return allTools; },
      definitions() { return allTools; },
      register(def) {
        agentRegistered.push(def);
        return () => {};
      },
      restrict({ deny = [] }) {
        deniedSet = new Set(deny);
        return () => { deniedSet = new Set(); };
      },
      // 仿真 DSH 0.2.0-rc.2 双参 execute(calls, opts)：传字符串返回 []，传 [callBlock] 正常执行
      async execute(calls, opts) {
        if (!Array.isArray(calls)) return [];
        const call = calls[0];
        if (call.name === 'ops_glob') {
          return [{ result: { isError: false, content: [{ type: 'text', text: `batch-glob:${JSON.parse(call.arguments).pattern}` }] } }];
        }
        // 模拟某些 0.2.0 工具即使传数组也返回空数组 -> 触发高敏自动激活兜底，绝不静默返回 []
        return [];
      }
    };

    const agent = {
      id: 'agent-020',
      ctx: {
        tools: toolsSvc,
        on() { return () => {}; }
      }
    };
    const ctx = {
      tools: toolsSvc,
      agents: { list: () => [agent] },
      get(k) { return this[k]; },
      inject(_deps, cb) { cb(ctx); return () => {}; },
      on() { return () => {}; }
    };

    registerLazyTools(ctx, {
      storeDir: dir,
      registerRoute: () => {},
      withRequestGuard: (_c, h) => h,
      setCors: () => false,
      readJsonBody: async () => ({}),
      sendJson: () => {}
    });

    const lazyCall = agentRegistered.find((t) => t.name === 'lazy_tool_call');
    assert.ok(lazyCall);

    // 1. ops_glob 首次双参返回 [] 后自动用 [callBlock] 数组批次重试成功
    const r1 = await lazyCall.execute({ toolName: 'ops_glob', arguments: { pattern: '*.js' } }, { agent });
    assert.equal(r1.ok, true);
    assert.match(r1.text, /batch-glob:\*\.js/);

    // 2. ops_bash 在数组批次也返回 [] 时，自动回退 targetDef.execute 拿到真实输出（绝不静默返回 []）
    const r2 = await lazyCall.execute({ toolName: 'ops_bash', arguments: { cmd: 'ls' } }, { agent });
    assert.equal(r2.ok, true);
    assert.match(r2.text, /bash:ls/);

    // 3. 高敏分组工具在数组批次也返回 [] 时，自动降级为临时激活以保留原生审批
    const r3 = await lazyCall.execute({ toolName: 'windows_computer_use_click', arguments: {} }, { agent });
    assert.match(r3.text, /has been activated for next turn/i);
    assert.ok(!deniedSet.has('windows_computer_use_click'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
