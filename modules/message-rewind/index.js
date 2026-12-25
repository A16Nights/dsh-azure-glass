import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';

const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const suffix = '.v4.jsonl.zstd';
const busy = new Set();

export function scanZstdFrameOffsets(buffer) {
  const offsets = [];
  for (let i = buffer.indexOf(magic); i !== -1; i = buffer.indexOf(magic, i + magic.length)) offsets.push(i);
  return offsets;
}

export function decodeSessionZstd(buffer) {
  const offsets = scanZstdFrameOffsets(buffer);
  if (offsets[0] !== 0) throw new Error('无效的 ZSTD 会话文件');
  offsets.push(buffer.length);
  const chunks = [];
  let start = 0;
  for (const end of offsets.slice(1)) {
    try {
      chunks.push(zstdDecompressSync(buffer.subarray(start, end)));
      start = end;
    } catch (error) {
      // A magic sequence inside a compressed block is not a frame boundary.
      if (end === buffer.length) throw error;
    }
  }
  const [header, ...events] = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    .split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
  if (header?.type !== 'session' || events.some(e => !e || typeof e !== 'object' || Array.isArray(e))) {
    throw new Error('无效的会话日志');
  }
  return { header, events };
}

export function encodeSessionZstd(header, events) {
  const frames = [zstdCompressSync(JSON.stringify(header) + '\n')];
  if (events.length) frames.push(zstdCompressSync(events.map(e => JSON.stringify(e)).join('\n') + '\n'));
  return Buffer.concat(frames);
}

export function extractMessageText(content) {
  const blocks = Array.isArray(content) ? content : [];
  const texts = blocks.filter(block => block?.type === 'text');
  const attachmentsCount = blocks.length - texts.length;
  return {
    text: typeof content === 'string' ? content : texts.map(b => b.text).join('\n'),
    hasAttachments: attachmentsCount > 0, attachmentsCount, rawContent: content,
  };
}

const inbox = 'agent/inbox/spliced';
const prefixTypes = new Set(['turn/start', 'step/start', 'system/message', inbox]);
function inserted(e) {
  return e.type === inbox && Array.isArray(e.data?.inserted) ? e.data.inserted : [];
}
function matchesUser(e, id) {
  return e.type === 'user/message' && (e.data?.message?.id === id || e.data?.id === id);
}
function contentOf(item) {
  return item?.message?.content ?? item?.content ?? item?.prompt?.content;
}

export function findRewindBoundary(events, messageId) {
  if (!messageId) return { found: false };
  const hit = events.findIndex(e => matchesUser(e, messageId) || inserted(e).some(it => it?.id === messageId));
  if (hit < 0) return { found: false };
  const e = events[hit];
  const item = inserted(e).find(it => it?.id === messageId);
  // Inbox entries may contain only an ID; the rendered message holds the full payload.
  const user = item ? events.find((event, i) => i > hit && matchesUser(event, messageId)) : e;
  const content = contentOf(item) ?? contentOf(user?.data) ?? '';
  const { text, hasAttachments, attachmentsCount } = extractMessageText(content);
  let cutIndex = hit;
  let crossedStart = false;
  for (let i = hit - 1; i >= 0; i--) {
    const prev = events[i];
    if (prev.type === 'turn/end' || !prefixTypes.has(prev.type)) break;
    if (inserted(prev).some(it => it?.id && it.id !== messageId)) break;
    if (crossedStart && prev.type !== inbox) break;
    if (prev.type === 'turn/start') crossedStart = true;
    cutIndex = i;
  }
  return { found: true, cutIndex, keptCount: cutIndex, removedCount: events.length - cutIndex,
    text, hasAttachments, attachmentsCount, originalContent: content };
}

function validateSession(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(id) || id.includes('..') || id.endsWith('.')) {
    throw new Error('无效的 sessionId');
  }
}
function validateMessage(id) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('无效的 messageId');
}
function service(ctx, name) { return ctx?.get?.(name) || ctx?.[name]; }
function regularFile(file) { return fs.lstatSync(file, { throwIfNoEntry: false })?.isFile(); }

export async function locateSessionLogFile(ctx, sessionId, dshHome) {
  validateSession(sessionId);
  let result;
  try { result = await service(ctx, 'sessionPersistence')?.findLog?.(sessionId); } catch { /* use disk layout */ }
  const file = typeof result === 'string' ? result : result?.path;
  if (file && regularFile(file)) return file;
  const root = path.join(dshHome || process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh'), 'sessions');
  for (const project of fs.readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const dir = path.join(root, project.name, sessionId);
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    const candidate = path.join(dir, 'session' + suffix);
    if (regularFile(candidate)) return candidate;
  }
  throw new Error('找不到会话日志');
}

async function clearCaches(ctx, sessionId) {
  const pers = service(ctx, 'sessionPersistence');
  if (pers?.coldLogMemo instanceof Map) pers.coldLogMemo.delete(sessionId);
  if (pers?.listedHeaders instanceof Map) {
    for (const key of pers.listedHeaders.keys()) if (String(key).includes(sessionId)) pers.listedHeaders.delete(key);
  }
  const proj = service(ctx, 'sessionProjectionCache');
  try { await proj?.table?.delete?.(sessionId); }
  finally { if (proj?.dirty instanceof Map) proj.dirty.delete(sessionId); }
}

const CORDIS_EFFECT_SYM = Symbol.for('cordis.effect');

function findAgentLoopDisposers(live, sessionId) {
  const targets = new Set([
    `agentLoop.scope(${sessionId})`,
    `agentLoop.lifecycle(${sessionId})`
  ]);
  const found = [];
  const seen = new Set();
  const scanFiber = (fiber) => {
    const list = fiber?._disposables;
    if (!list || typeof list[Symbol.iterator] !== 'function') return;
    for (const fn of list) {
      if (typeof fn !== 'function' || seen.has(fn)) continue;
      const meta = fn[CORDIS_EFFECT_SYM];
      const label = meta?.label || meta?.name || '';
      if (targets.has(label)) {
        seen.add(fn);
        found.push({ label, fn });
      }
    }
  };
  scanFiber(live?.loopCtx?.fiber);
  scanFiber(live?.ctx?.fiber?.parent);
  return found;
}

export async function releaseLiveSessionAndCaches(ctx, sessionId) {
  const agents = service(ctx, 'agents');
  const sessions = service(ctx, 'sessions');
  const live = agents?.get?.(sessionId);
  if (live) {
    try { await live.cancel?.({ kind: 'disposed' }); } catch { /* disposal still required */ }
    try { await live.abort?.(); } catch { /* disposal still required */ }

    const disposers = findAgentLoopDisposers(live, sessionId);
    if (disposers.length > 0) {
      for (const { fn } of disposers) {
        try { await fn(); } catch { /* continue checking detachment */ }
      }
    } else if (typeof live.dispose === 'function') {
      await live.dispose();
    } else if (typeof live.scope?.dispose === 'function') {
      await live.scope.dispose();
    } else if (typeof live.ctx?.scope?.dispose === 'function') {
      await live.ctx.scope.dispose();
    }
    try { await live.whenIdle?.(); } catch { /* ignore */ }
  }

  // Wait until Cordis teardown finishes closing JsonlSessionHandle and detaching both registries.
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const stillAgent = Boolean(agents?.get?.(sessionId));
    const stillSession = Boolean(sessions?.get?.(sessionId));
    if (!stillAgent && !stillSession) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  if (agents?.get?.(sessionId) || sessions?.get?.(sessionId)) {
    throw new Error('活跃会话卸载超时，为防止日志错位已中止操作，请稍后重试');
  }

  await clearCaches(ctx, sessionId);
}

function atomicReplace(file, bytes) {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

function backupTime(id, sessionId) {
  const prefix = sessionId + '__';
  if (typeof id !== 'string' || !id.startsWith(prefix) || !id.endsWith(suffix)) return NaN;
  const stamp = id.slice(prefix.length, -suffix.length);
  return /^\d+$/.test(stamp) ? Number(stamp) : NaN;
}
function backup(dir, sessionId, bytes) {
  fs.mkdirSync(dir, { recursive: true });
  const old = fs.readdirSync(dir).filter(id => Number.isFinite(backupTime(id, sessionId)))
    .sort((a, b) => backupTime(b, sessionId) - backupTime(a, sessionId));
  const time = Math.max(Date.now(), (backupTime(old[0], sessionId) || 0) + 1);
  const id = `${sessionId}__${time}${suffix}`;
  fs.writeFileSync(path.join(dir, id), bytes, { flag: 'wx', mode: 0o600, flush: true });
  for (const stale of old.slice(9)) fs.unlinkSync(path.join(dir, stale));
  return id;
}

async function mutate(ctx, dshHome, sessionId, change) {
  validateSession(sessionId);
  if (busy.has(sessionId)) throw new Error('该会话正在处理，请稍后重试');
  busy.add(sessionId);
  try {
    const file = await locateSessionLogFile(ctx, sessionId, dshHome);
    await releaseLiveSessionAndCaches(ctx, sessionId);
    const { bytes, result } = change(file);
    atomicReplace(file, bytes);
    await clearCaches(ctx, sessionId);
    return result;
  } finally { busy.delete(sessionId); }
}

function editedContent(original, text) {
  if (!Array.isArray(original)) return [{ type: 'text', text }];
  const blocks = original.filter(b => b?.type !== 'text');
  const first = original.findIndex(b => b?.type === 'text');
  blocks.splice(first < 0 ? 0 : first, 0, { type: 'text', text });
  return blocks;
}

export async function rewindSession({ ctx, storeDir, dshHome, sessionId, messageId, mode = 'withdraw', newText = '' }) {
  validateMessage(messageId);
  if (!['withdraw', 'edit'].includes(mode)) throw new Error('无效的 mode');
  if (mode === 'edit' && (typeof newText !== 'string' || !newText.trim())) throw new Error('编辑内容不能为空');
  const dir = path.join(storeDir, 'rewind-backups');
  const { boundary, backupId } = await mutate(ctx, dshHome, sessionId, file => {
    const original = fs.readFileSync(file);
    const { header, events } = decodeSessionZstd(original);
    const boundary = findRewindBoundary(events, messageId);
    if (!boundary.found) throw new Error('未找到目标消息');
    const bytes = encodeSessionZstd(header, events.slice(0, boundary.cutIndex));
    return { bytes, result: { boundary, backupId: backup(dir, sessionId, original) } };
  });
  let promptDispatched = false;
  if (mode === 'edit') {
    try {
      const controller = service(ctx, 'sessionController');
      if (typeof controller?.prompt === 'function') {
        const sent = await controller.prompt({ sessionId, requestId: crypto.randomUUID(), mode: 'queue',
          content: editedContent(boundary.originalContent, newText) }, { kind: 'user' });
        promptDispatched = sent !== false && sent?.ok !== false;
      }
    } catch { /* client will retry through the composer */ }
  }
  const { removedCount, keptCount, text: originalText, hasAttachments } = boundary;
  return { ok: true, sessionId, messageId, mode, backupId, removedCount, keptCount, originalText, hasAttachments, promptDispatched };
}

export async function restoreSessionBackup({ ctx, storeDir, dshHome, sessionId, backupId }) {
  validateSession(sessionId);
  if (!Number.isFinite(backupTime(backupId, sessionId))) throw new Error('无效的 backupId');
  const source = path.join(storeDir, 'rewind-backups', backupId);
  if (!regularFile(source)) throw new Error('备份不存在');
  const bytes = fs.readFileSync(source);
  decodeSessionZstd(bytes);
  return mutate(ctx, dshHome, sessionId, () => ({ bytes, result: { ok: true, sessionId, backupId } }));
}

export async function inspectSessionMessage({ ctx, dshHome, sessionId, messageId }) {
  validateMessage(messageId);
  const file = await locateSessionLogFile(ctx, sessionId, dshHome);
  const { events } = decodeSessionZstd(fs.readFileSync(file));
  const { found, text, hasAttachments, attachmentsCount, removedCount, keptCount } = findRewindBoundary(events, messageId);
  return { ok: true, found, text, hasAttachments, attachmentsCount, removedCount, keptCount };
}

export function registerMessageRewind(ctx, { storeDir, registerRoute, withRequestGuard, setCors, readJsonBody, sendJson }) {
  for (const [route, action] of [['message-rewind-ui.js', null], ['rewind/inspect', inspectSessionMessage],
    ['rewind', rewindSession], ['rewind/restore', restoreSessionBackup]]) {
    registerRoute({ kind: 'exact', path: '/api/azure-glass/' + route, handler: withRequestGuard(ctx, async (req, res) => {
      if (setCors(req, res, action ? undefined : 'application/javascript; charset=utf-8')) return;
      if (req.method !== (action ? 'POST' : 'GET')) return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      res.setHeader('Cache-Control', 'no-store');
      try {
        if (!action) {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(fs.readFileSync(new URL('./client-ui.js', import.meta.url)));
        }
        const { sessionId, messageId, mode, newText, backupId } = await readJsonBody(req, 8 * 1024 * 1024);
        return sendJson(res, 200, await action({ ctx, storeDir, sessionId, messageId, mode, newText, backupId }));
      } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
    }) });
  }
}
