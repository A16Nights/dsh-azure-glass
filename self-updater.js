/**
 * dsh-azure-glass — Self-update engine (synced with Antigravity Azure Plugin Updater).
 *
 * Capabilities:
 *  - Detect install method ('git' vs 'archive')
 *  - Check latest version on GitHub (raw package.json + releases fallback, rate-limit friendly)
 *  - Pre-update automatic backup of user config files (config.json, lazy-tools.json, model-locks.json)
 *  - Safe self-update via `git pull --ff-only` (guards dirty worktree) or atomic ZIP archive replace
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { compareSemver } from './plugins-service.js';

const execAsync = promisify(execFile);
const CACHE_TTL_MS = 3 * 60 * 1000;
const ERR_CACHE_TTL_MS = 45 * 1000;
const MAX_ZIP_BYTES = 80 * 1024 * 1024;
const PROTECTED_NAMES = new Set(['.git', 'node_modules', '.env', 'data']);

let checkCache = null;
const inFlightUpdates = new Map();

export function readLocalPackageVersion(pluginRoot) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf-8'));
    if (typeof parsed?.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim().replace(/^v/i, '');
    }
  } catch {}
  return '0.0.0';
}

export function detectInstallMethod(pluginRoot) {
  try {
    return fs.existsSync(path.join(pluginRoot, '.git')) ? 'git' : 'archive';
  } catch {
    return 'archive';
  }
}

export function clearSelfUpdateCache() {
  checkCache = null;
}

export async function checkSelfUpdate({ pluginRoot, repo, force = false, fetchFn = null }) {
  const fetcher = fetchFn ?? fetch;
  const currentVersion = readLocalPackageVersion(pluginRoot);
  const installMethod = detectInstallMethod(pluginRoot);
  const capabilities = { installMethod, canSelfUpdate: true };
  const defaultReleaseUrl = `https://github.com/${repo}/releases`;
  const now = Date.now();

  if (!force && checkCache && checkCache.repo === repo) {
    const ttl = checkCache.data.ok ? CACHE_TTL_MS : ERR_CACHE_TTL_MS;
    if (now - checkCache.checkedAt < ttl) {
      return {
        ...checkCache.data,
        ...capabilities,
        currentVersion,
        hasUpdate: checkCache.data.ok ? compareSemver(checkCache.data.latestVersion, currentVersion) > 0 : false,
        fromCache: true
      };
    }
  }

  try {
    let latestVersion = '';
    let prerelease = true;
    let releaseUrl = defaultReleaseUrl;
    let releaseTag = '';

    // 1. Prefer raw.githubusercontent.com main/package.json (no 60/hr unauth GitHub API limit)
    try {
      const rawRes = await fetcher(`https://raw.githubusercontent.com/${repo}/main/package.json`, {
        headers: { 'User-Agent': `dsh-azure-glass-updater/${currentVersion}` },
        signal: AbortSignal.timeout(6000)
      });
      if (rawRes.ok) {
        const rawPkg = await rawRes.json();
        if (rawPkg && typeof rawPkg.version === 'string' && rawPkg.version.trim()) {
          latestVersion = rawPkg.version.replace(/^v/i, '').trim();
          releaseTag = `v${latestVersion}`;
          releaseUrl = `https://github.com/${repo}/releases/tag/${releaseTag}`;
        }
      }
    } catch {}

    // 2. Fallback to GitHub Releases API (supports prereleases)
    if (!latestVersion) {
      const ghRes = await fetcher(`https://api.github.com/repos/${repo}/releases?per_page=1`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `dsh-azure-glass-updater/${currentVersion}`
        },
        signal: AbortSignal.timeout(6000)
      });
      if (!ghRes.ok) throw new Error(`HTTP ${ghRes.status}`);
      const list = await ghRes.json();
      const latest = Array.isArray(list) && list.length > 0 ? list[0] : null;
      if (latest?.tag_name) {
        releaseTag = String(latest.tag_name).trim();
        latestVersion = releaseTag.replace(/^v/i, '').trim();
        prerelease = latest.prerelease === true;
        if (typeof latest.html_url === 'string' && latest.html_url) releaseUrl = latest.html_url;
      }
    }

    if (!latestVersion) {
      const data = {
        ok: true,
        checked: true,
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        prerelease: true,
        releaseTag: `v${currentVersion}`,
        releaseUrl: defaultReleaseUrl,
        checkedAt: now
      };
      checkCache = { repo, checkedAt: now, data };
      return { ...data, ...capabilities };
    }

    const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
    const data = {
      ok: true,
      checked: true,
      currentVersion,
      latestVersion,
      hasUpdate,
      prerelease,
      releaseTag: releaseTag || `v${latestVersion}`,
      releaseUrl,
      checkedAt: now
    };
    checkCache = { repo, checkedAt: now, data };
    return { ...data, ...capabilities };
  } catch (err) {
    const failData = {
      ok: false,
      checked: false,
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      releaseUrl: defaultReleaseUrl,
      error: ['AbortError', 'TimeoutError'].includes(err?.name) ? '请求超时' : String(err?.message || err),
      checkedAt: now
    };
    checkCache = { repo, checkedAt: now, data: failData };
    return { ...failData, ...capabilities };
  }
}

export async function backupUserData({ storeDir, label = 'pre-update' }) {
  const result = { ok: true, backupDir: '', copiedFiles: [] };
  if (!storeDir) return result;
  const candidates = ['config.json', 'lazy-tools.json', 'model-locks.json']
    .map((f) => path.join(storeDir, f))
    .filter((fp) => {
      try { return fs.statSync(fp).isFile(); } catch { return false; }
    });
  if (candidates.length === 0) return result;

  const backupBase = path.join(storeDir, 'backups');
  fs.mkdirSync(backupBase, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const safeLabel = label.replace(/[^a-z0-9._-]/gi, '_');
  let dir = '';
  for (;;) {
    dir = path.join(backupBase, `${safeLabel}-${stamp}-${randomBytes(2).toString('hex')}`);
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  result.backupDir = dir;
  for (const src of candidates) {
    const name = path.basename(src);
    fs.copyFileSync(src, path.join(dir, name), fs.constants.COPYFILE_EXCL);
    result.copiedFiles.push(name);
  }
  return result;
}

async function downloadArchiveZip(repo, info, fetcher) {
  const tag = info.releaseTag ? encodeURIComponent(info.releaseTag) : '';
  const urls = [];
  if (tag) {
    urls.push(`https://codeload.github.com/${repo}/zip/refs/tags/${tag}`);
    urls.push(`https://github.com/${repo}/archive/refs/tags/${tag}.zip`);
  }
  urls.push(`https://codeload.github.com/${repo}/zip/refs/heads/main`);

  let lastErr = '下载更新包失败';
  for (const url of urls) {
    try {
      const res = await fetcher(url, { redirect: 'follow', signal: AbortSignal.timeout(45000) });
      if (!res.ok) {
        await res.body?.cancel?.();
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      if (Number(res.headers?.get?.('content-length')) > MAX_ZIP_BYTES) {
        await res.body?.cancel?.();
        throw new Error('更新包超过 80MB 上限');
      }
      const chunks = [];
      let size = 0;
      const stream = res.body?.[Symbol.asyncIterator] ? res.body : [Buffer.from(await res.arrayBuffer())];
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > MAX_ZIP_BYTES) throw new Error('更新包超过 80MB 上限');
        chunks.push(chunk);
      }
      const zip = Buffer.concat(chunks, size);
      if (size < 4 || zip.readUInt32BE(0) !== 0x504b0304) {
        lastErr = '下载文件不是有效的 ZIP 归档';
        continue;
      }
      return zip;
    } catch (err) {
      lastErr = err?.message || String(err);
    }
  }
  throw new Error(lastErr);
}

function planArchiveCopies(source, target, relative = '', plan = []) {
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const key = entry.name.toLowerCase();
    if (PROTECTED_NAMES.has(key) || key.startsWith('.backup')) continue;
    const src = path.join(source, entry.name);
    const dest = path.join(target, entry.name);
    const rel = path.join(relative, entry.name);
    const existing = fs.lstatSync(dest, { throwIfNoEntry: false });
    if ((!entry.isDirectory() && !entry.isFile()) || existing?.isSymbolicLink() ||
      (existing && (entry.isDirectory() ? !existing.isDirectory() : !existing.isFile() || existing.nlink > 1))) {
      throw new Error(`更新包路径冲突：${rel}`);
    }
    if (entry.isDirectory()) planArchiveCopies(src, dest, rel, plan);
    else plan.push({ src, dest, rel });
  }
  return plan;
}

function replaceFilesAtomically(pluginRoot, plan) {
  const staging = fs.mkdtempSync(path.join(pluginRoot, '.backup-update-'));
  const applied = [];
  let keepBackup = false;
  let current = null;
  try {
    for (const item of plan) {
      current = item;
      const existing = fs.statSync(item.dest, { throwIfNoEntry: false });
      if (existing && existing.size === fs.statSync(item.src).size &&
        fs.readFileSync(item.src).equals(fs.readFileSync(item.dest))) {
        continue;
      }
      const staged = path.join(staging, 'new', item.rel);
      const previous = path.join(staging, 'old', item.rel);
      fs.mkdirSync(path.dirname(staged), { recursive: true });
      fs.copyFileSync(item.src, staged);
      fs.mkdirSync(path.dirname(item.dest), { recursive: true });
      if (existing) {
        fs.mkdirSync(path.dirname(previous), { recursive: true });
        fs.renameSync(item.dest, previous);
      }
      applied.push({ dest: item.dest, previous: existing ? previous : null });
      fs.renameSync(staged, item.dest);
    }
  } catch (err) {
    for (const { dest, previous } of applied.reverse()) {
      try {
        if (previous) fs.renameSync(previous, dest);
        else fs.rmSync(dest, { force: true });
      } catch {
        keepBackup = true;
      }
    }
    const hint = keepBackup ? `部分文件未能恢复，请检查备份目录 ${staging}` : '已自动回滚本次文件改动';
    throw new Error(`更新 ${current?.rel || ''} 失败：${err.message}。${hint}`);
  } finally {
    if (!keepBackup) fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function installArchive(pluginRoot, zip, run) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ag-update-'));
  try {
    const zipPath = path.join(temp, 'update.zip');
    const extractDir = path.join(temp, 'out');
    fs.writeFileSync(zipPath, zip);
    if (process.platform === 'win32') {
      await run('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        'Expand-Archive -LiteralPath $env:AG_ZIP -DestinationPath $env:AG_OUT -Force'
      ], { env: { ...process.env, AG_ZIP: zipPath, AG_OUT: extractDir }, timeout: 45000 });
    } else {
      await run('unzip', ['-oq', zipPath, '-d', extractDir], { timeout: 45000 });
    }
    const top = fs.readdirSync(extractDir, { withFileTypes: true });
    const root = top.length === 1 && top[0].isDirectory() ? path.join(extractDir, top[0].name) : extractDir;
    const plan = planArchiveCopies(root, pluginRoot);
    const manifest = plan.find((item) => item.rel === 'package.json');
    if (!manifest) throw new Error('更新包缺少 package.json');
    const nextPkg = JSON.parse(fs.readFileSync(manifest.src, 'utf-8'));
    if (nextPkg?.name !== 'dsh-azure-glass') throw new Error('更新包 package.json 名称与 dsh-azure-glass 不匹配');
    replaceFilesAtomically(pluginRoot, [...plan.filter((item) => item !== manifest), manifest]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function applySelfUpdate({ pluginRoot, repo, storeDir = '', force = false, execFileFn = null, fetchFn = null }) {
  const root = path.resolve(pluginRoot);
  if (inFlightUpdates.has(root)) {
    return { ok: false, code: 'UPDATE_IN_PROGRESS', error: '当前已有更新任务正在执行，请稍候' };
  }
  inFlightUpdates.set(root, true);
  try {
    const info = await checkSelfUpdate({ pluginRoot: root, repo, force: true, fetchFn });
    if (!info.ok) {
      return { ok: false, code: 'CHECK_FAILED', error: info.error || '无法连接 GitHub 检查最新版本' };
    }
    const { installMethod: method, currentVersion, latestVersion } = info;
    if (!force && !info.hasUpdate) {
      return {
        ok: true,
        updated: false,
        alreadyLatest: true,
        currentVersion,
        latestVersion,
        method,
        message: `当前已是最新版本 v${currentVersion}`
      };
    }

    let backup = { backupDir: '', copiedFiles: [] };
    try {
      backup = await backupUserData({ storeDir, label: `pre-update-v${currentVersion}` });
    } catch (err) {
      return { ok: false, code: 'BACKUP_FAILED', error: `更新前备份失败：${err?.message || err}` };
    }

    const run = !execFileFn ? execAsync : execFileFn;
    try {
      if (method === 'git') {
        const git = (...args) => run('git', ['-C', root, ...args], { timeout: 45000 });
        const status = await git('status', '--porcelain');
        const out = String(status?.stdout ?? status ?? '');
        if (out.trim()) {
          return {
            ok: false,
            code: 'DIRTY_WORKTREE',
            method,
            backupDir: backup.backupDir,
            error: '检测到插件目录存在未提交的本地修改，为防止覆盖已中止自动更新。请先提交/暂存本地修改，或手动执行 git pull。'
          };
        }
        await git('pull', '--ff-only');
      } else {
        const zip = await downloadArchiveZip(repo, info, fetchFn ?? fetch);
        await installArchive(root, zip, run);
      }
    } catch (err) {
      return {
        ok: false,
        code: method === 'git' ? 'GIT_PULL_FAILED' : 'ARCHIVE_UPDATE_FAILED',
        method,
        backupDir: backup.backupDir,
        error: String(err?.stderr || err?.message || err)
      };
    }

    clearSelfUpdateCache();
    const newVersion = readLocalPackageVersion(root);
    return {
      ok: true,
      updated: true,
      method,
      previousVersion: currentVersion,
      newVersion,
      latestVersion: compareSemver(newVersion, latestVersion) >= 0 ? newVersion : latestVersion,
      backupDir: backup.backupDir,
      copiedBackups: backup.copiedFiles,
      needsRestart: true,
      message: `已更新至 v${newVersion}，重启 DSH 或按 Ctrl+R 刷新页面生效`
    };
  } finally {
    inFlightUpdates.delete(root);
  }
}
