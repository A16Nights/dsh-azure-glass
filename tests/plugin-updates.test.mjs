import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAllPluginUpdates, listInstalledPlugins, updateInstalledPlugin } from '../plugins-service.js';

function profile(t, spec, version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glass-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pkg = path.join(dir, 'node_modules', 'demo');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { demo: spec } }));
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version }));
  return pkg;
}

test('GitHub checks and installation keep the selected branch', async t => {
  const pkg = profile(t, 'github:org/demo.plugin#release/v2', '2.0.0-rc.2');
  const urls = [], installs = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    return Response.json({ version: '2.0.0-rc.10' });
  });
  const [item] = (await checkAllPluginUpdates(pkg, { force: true })).plugins;
  assert.deepEqual(urls, ['https://raw.githubusercontent.com/org/demo.plugin/release/v2/package.json']);
  assert.equal(item.updateInfo.hasUpdate, true);
  const ctx = { get: () => ({ install: async spec => installs.push(spec) }) };
  const result = await updateInstalledPlugin(ctx, pkg, 'demo');
  assert.equal(result.ok, true);
  assert.deepEqual(installs, ['github:org/demo.plugin#release/v2']);
  assert.equal(listInstalledPlugins(pkg).plugins[0].updateInfo, null);
  await checkAllPluginUpdates(pkg);
  assert.equal(urls.length, 2);
});

test('cache is isolated by profile, version and dependency spec', async t => {
  const a = profile(t, '^1', '1.0.0-rc.1');
  const b = profile(t, '^1', '1.0.0');
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ version: '1.0.0' }));
  const get = async dir => (await checkAllPluginUpdates(dir)).plugins[0].updateInfo;
  assert.equal((await get(a)).hasUpdate, true);
  assert.equal((await get(a)).hasUpdate, true);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(listInstalledPlugins(b).plugins[0].updateInfo, null);
  assert.equal((await get(b)).hasUpdate, false);
  fs.writeFileSync(path.join(b, 'package.json'), JSON.stringify({ version: '0.9.0' }));
  assert.equal((await get(b)).hasUpdate, true);
  fs.writeFileSync(path.resolve(b, '../../package.json'), JSON.stringify({ dependencies: { demo: 'file:../demo' } }));
  assert.equal((await get(b)).localOnly, true);
  assert.equal(mock.mock.callCount(), 3);
});

test('build metadata and older release candidates do not trigger an update', async t => {
  const pkg = profile(t, 'github:org/plugin', '2.0.0-rc.10+one');
  let version = '2.0.0-rc.10+two';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version }));
  const check = async () => (await checkAllPluginUpdates(pkg, { force: true })).plugins[0].updateInfo.hasUpdate;
  assert.equal(await check(), false);
  version = '2.0.0-rc.2';
  assert.equal(await check(), false);
  version = '2.0.0';
  assert.equal(await check(), true);
});

test('unsupported GitHub selectors cannot silently change to the default branch or npm', async t => {
  const pkg = profile(t, 'github:org/plugin#semver:^1', '1.0.0');
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ version: '2.0.0' }));
  const installs = [];
  const ctx = { get: () => ({ install: async spec => installs.push(spec) }) };
  const result = await updateInstalledPlugin(ctx, pkg, 'demo');
  assert.equal(result.ok, false);
  assert.deepEqual(installs, []);
  const list = await checkAllPluginUpdates(pkg, { force: true });
  assert.equal(list.plugins[0].updateInfo.checked, false);
  assert.equal(mock.mock.callCount(), 0);
});

test('prefers official pluginManager.updateBundle and verifies actual upgraded version', async t => {
  const pkg = profile(t, '1.0.0', '1.0.0');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version: '1.2.0' }));
  const calls = [];
  const ctx = {
    get: name => name === 'pluginManager' ? {
      updateBundle: async (n, v) => {
        calls.push([n, v]);
        fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: v }));
        return { from: '1.0.0', to: v, step: 'install', result: { changed: true, application: 'applied' } };
      }
    } : null
  };
  const result = await updateInstalledPlugin(ctx, pkg, 'demo');
  assert.equal(result.ok, true);
  assert.equal(result.via, 'pluginManager.updateBundle');
  assert.equal(result.fromVersion, '1.0.0');
  assert.equal(result.toVersion, '1.2.0');
  assert.equal(result.needsRestart, false);
  assert.deepEqual(calls, [['demo', '1.2.0']]);
});

test('detects false-positive update when disk version stays unchanged', async t => {
  const pkg = profile(t, '1.0.0', '1.0.0');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version: '1.3.0' }));
  const ctx = {
    get: name => name === 'pluginManager' ? {
      updateBundle: async (n, v) => ({
        from: '1.0.0',
        to: v,
        step: 'install',
        result: { changed: true, application: 'pending-restart' }
      })
    } : null
  };
  const result = await updateInstalledPlugin(ctx, pkg, 'demo');
  assert.equal(result.ok, false);
  assert.match(result.error, /仍停留在 v1\.0\.0/);
});

test('surfaces official pluginManager pendingBuilds and engine rejection directly', async t => {
  const pkg = profile(t, '1.0.0', '1.0.0');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version: '2.0.0' }));
  const ctxPending = {
    get: name => name === 'pluginManager' ? {
      updateBundle: async () => ({
        result: { application: 'failed', pendingBuilds: ['better-sqlite3'] }
      })
    } : null
  };
  const r1 = await updateInstalledPlugin(ctxPending, pkg, 'demo');
  assert.equal(r1.ok, false);
  assert.match(r1.error, /better-sqlite3/);

  const ctxCompat = {
    get: name => name === 'pluginManager' ? {
      updateBundle: async () => ({
        result: { application: 'failed', error: { code: 'incompatible-engine', diagnostic: 'requires dsh >= 0.4.0' } }
      })
    } : null
  };
  const r2 = await updateInstalledPlugin(ctxCompat, pkg, 'demo');
  assert.equal(r2.ok, false);
  assert.match(r2.error, /incompatible-engine/);
});
