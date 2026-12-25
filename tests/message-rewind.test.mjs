import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scanZstdFrameOffsets,
  decodeSessionZstd,
  encodeSessionZstd,
  extractMessageText,
  findRewindBoundary,
  rewindSession,
  restoreSessionBackup,
  inspectSessionMessage
} from '../modules/message-rewind/index.js';

function makeHeader(id = 'session-test-001') {
  return {
    type: 'session',
    version: 4,
    id,
    createdAt: 1797263158042,
    cwd: 'D:\\Test\\Project',
    isSeeded: false,
    delegationDepth: 0,
    agentPreset: 'default'
  };
}

function makeSampleEvents() {
  return [
    { type: 'permission/preset', seq: 0, time: 1, data: { preset: 'danger-full-access' } },
    { type: 'model/selection', seq: 1, time: 2, data: { provider: 'buddy', model: 'deepseek-v4.1' } },
    // Turn 1
    {
      type: 'agent/inbox/spliced', seq: 2, time: 3,
      data: { target: 'next-turn', start: 0, inserted: [{ id: 'msg-1', role: 'user', content: [{ type: 'text', text: '第一句你好' }] }] }
    },
    { type: 'turn/start', seq: 3, time: 4, data: { turn: 1 } },
    { type: 'agent/inbox/spliced', seq: 4, time: 5, data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
    { type: 'step/start', seq: 5, time: 6, data: { turn: 1, step: 1 } },
    { type: 'system/message', seq: 6, time: 7, data: { turn: 1, step: 1, message: { role: 'system', content: 'sys' } } },
    { type: 'user/message', seq: 7, time: 8, data: { turn: 1, step: 1, message: { id: 'msg-1', role: 'user', content: [{ type: 'text', text: '第一句你好' }] } } },
    { type: 'assistant/message', seq: 8, time: 9, data: { turn: 1, step: 1, message: { role: 'assistant', content: '你好呀' } } },
    { type: 'step/end', seq: 9, time: 10, data: { turn: 1, step: 1 } },
    { type: 'turn/end', seq: 10, time: 11, data: { turn: 1 } },
    // Turn 2 (network error + retries)
    {
      type: 'agent/inbox/spliced', seq: 11, time: 12,
      data: {
        target: 'next-turn', start: 0,
        inserted: [{ id: 'msg-2', role: 'user', content: [{ type: 'image', url: 'img://1' }, { type: 'text', text: '继续' }] }]
      }
    },
    { type: 'turn/start', seq: 12, time: 13, data: { turn: 2 } },
    { type: 'user/message', seq: 13, time: 14, data: { turn: 2, message: { id: 'msg-2', role: 'user', content: [{ type: 'image', url: 'img://1' }, { type: 'text', text: '继续' }] } } },
    { type: 'turn/end', seq: 14, time: 15, data: { turn: 2, error: 'NETWORK_TIMEOUT' } },
    // Turn 3 (another retry)
    {
      type: 'agent/inbox/spliced', seq: 15, time: 16,
      data: { target: 'next-turn', start: 0, inserted: [{ id: 'msg-3', role: 'user', content: [{ type: 'text', text: '继续' }] }] }
    },
    { type: 'turn/start', seq: 16, time: 17, data: { turn: 3 } },
    { type: 'user/message', seq: 17, time: 18, data: { turn: 3, message: { id: 'msg-3', role: 'user', content: [{ type: 'text', text: '继续' }] } } }
  ];
}

test('encodeSessionZstd / decodeSessionZstd 保持独立 Header 帧与多帧无损往返', () => {
  const header = makeHeader();
  const events = makeSampleEvents();
  const encoded = encodeSessionZstd(header, events);
  const offsets = scanZstdFrameOffsets(encoded);
  assert.ok(offsets.length >= 2, 'header 与 events 应分为独立 ZSTD 帧');
  assert.equal(offsets[0], 0);
  const decoded = decodeSessionZstd(encoded);
  assert.deepEqual(decoded.header, header);
  assert.deepEqual(decoded.events, events);
});

test('findRewindBoundary 精准截断中间/重试/首条消息并保留前序完整轮次', () => {
  const events = makeSampleEvents();

  // 1. 撤回第 2 轮（第一条“继续”），应一并清理第 2 轮和第 3 轮，停在 Turn 1 的 turn/end 之后
  const b2 = findRewindBoundary(events, 'msg-2');
  assert.equal(b2.found, true);
  assert.equal(b2.cutIndex, 11);
  assert.equal(b2.keptCount, 11);
  assert.equal(b2.removedCount, events.length - 11);
  assert.equal(b2.text, '继续');
  assert.equal(b2.hasAttachments, true);
  assert.equal(b2.attachmentsCount, 1);
  assert.equal(events[b2.cutIndex - 1].type, 'turn/end');

  // 2. 撤回首条用户消息，应保留 permission/preset 与 model/selection
  const b1 = findRewindBoundary(events, 'msg-1');
  assert.equal(b1.found, true);
  assert.equal(b1.cutIndex, 2);
  assert.equal(events[b1.cutIndex - 1].type, 'model/selection');

  // 3. 不存在的 messageId
  const miss = findRewindBoundary(events, 'msg-nonexistent');
  assert.equal(miss.found, false);
});

test('extractMessageText 正确解析字符串与多模态块数组', () => {
  assert.deepEqual(extractMessageText('纯文本'), {
    text: '纯文本', hasAttachments: false, attachmentsCount: 0, rawContent: '纯文本'
  });
  const multi = extractMessageText([{ type: 'image', data: 'x' }, { type: 'text', text: '看图' }]);
  assert.equal(multi.text, '看图');
  assert.equal(multi.hasAttachments, true);
  assert.equal(multi.attachmentsCount, 1);
});

test('rewindSession + restoreSessionBackup 端到端闭环（dispose/清缓存/编辑保留附件/恢复与路径穿越防护）', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-rewind-test-'));
  const dshHome = path.join(tmpRoot, 'dsh-home');
  const storeDir = path.join(tmpRoot, 'store');
  const sessionId = 'session-e2e-001';
  const sessionDir = path.join(dshHome, 'sessions', '--proj--', sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });
  const logFile = path.join(sessionDir, 'session.v4.jsonl.zstd');

  const header = makeHeader(sessionId);
  const events = makeSampleEvents();
  const originalBytes = encodeSessionZstd(header, events);
  fs.writeFileSync(logFile, originalBytes);

  let disposed = 0;
  let canceled = 0;
  let liveAttached = true;
  const coldLogMemo = new Map([[sessionId, { cached: true }]]);
  const deletedProj = [];
  const prompted = [];

  const mockCtx = {
    get(name) {
      if (name === 'agents') {
        return {
          get(id) {
            if (id !== sessionId || !liveAttached) return undefined;
            return {
              cancel() { canceled++; },
              // Simulate real DSH ReactLoopAgent: scope.dispose() alone does not detach;
              // loopCtx.fiber._disposables holds the labeled `agentLoop.scope(<id>)` teardown effect.
              scope: { async dispose() {} },
              loopCtx: {
                fiber: {
                  _disposables: [
                    Object.assign(
                      async () => {
                        disposed++;
                        await new Promise((r) => setTimeout(r, 25));
                        liveAttached = false;
                      },
                      { [Symbol.for('cordis.effect')]: { label: `agentLoop.scope(${sessionId})` } }
                    )
                  ]
                }
              }
            };
          }
        };
      }
      if (name === 'sessions') {
        return {
          get(id) { return (id === sessionId && liveAttached) ? { id } : undefined; }
        };
      }
      if (name === 'sessionPersistence') {
        return {
          findLog(id) { return id === sessionId ? { path: logFile } : null; },
          coldLogMemo
        };
      }
      if (name === 'sessionProjectionCache') {
        return {
          dirty: new Map([[sessionId, true]]),
          table: { async delete(id) { deletedProj.push(id); } }
        };
      }
      if (name === 'sessionController') {
        return {
          async prompt(req, src) {
            prompted.push({ req, src });
            return { accepted: true };
          }
        };
      }
      return undefined;
    }
  };

  try {
    // 1. inspect 只读检查
    const insp = await inspectSessionMessage({ ctx: mockCtx, dshHome, sessionId, messageId: 'msg-2' });
    assert.equal(insp.ok, true);
    assert.equal(insp.found, true);
    assert.equal(insp.text, '继续');
    assert.equal(insp.hasAttachments, true);

    // 2. 原地编辑 msg-2（保留原图片附件 + 替换为新文本 + 直接派发 prompt）
    const editRes = await rewindSession({
      ctx: mockCtx,
      storeDir,
      dshHome,
      sessionId,
      messageId: 'msg-2',
      mode: 'edit',
      newText: '改成新的问题'
    });
    assert.equal(editRes.ok, true);
    assert.equal(editRes.promptDispatched, true);
    assert.equal(disposed, 1);
    assert.equal(canceled, 1);
    assert.equal(coldLogMemo.has(sessionId), false);
    assert.ok(deletedProj.includes(sessionId));
    assert.equal(prompted.length, 1);
    assert.equal(prompted[0].req.sessionId, sessionId);
    assert.deepEqual(prompted[0].req.content, [
      { type: 'image', url: 'img://1' },
      { type: 'text', text: '改成新的问题' }
    ]);

    // 验证磁盘文件已被原地截断且 sessionId 保持不变
    const afterEdit = decodeSessionZstd(fs.readFileSync(logFile));
    assert.equal(afterEdit.header.id, sessionId);
    assert.equal(afterEdit.events.length, 11);

    // 3. 路径穿越 backupId 必须拦截
    await assert.rejects(
      () => restoreSessionBackup({ ctx: mockCtx, storeDir, dshHome, sessionId, backupId: '../evil.v4.jsonl.zstd' }),
      /无效的 backupId/
    );

    // 4. 一键撤销恢复，完整还原原始字节
    const restoreRes = await restoreSessionBackup({
      ctx: mockCtx,
      storeDir,
      dshHome,
      sessionId,
      backupId: editRes.backupId
    });
    assert.equal(restoreRes.ok, true);
    const restored = decodeSessionZstd(fs.readFileSync(logFile));
    assert.equal(restored.events.length, events.length);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
