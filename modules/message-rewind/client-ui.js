/**
 * dsh-azure-glass — Antigravity-style In-Place Message Rewind & Edit UI (ESM browser module).
 * Mounted into DSH native `conversation.chat.user-actions` slot.
 */

const RELOAD_STORAGE_KEY = 'dsh_ag_rewind_after_reload';
const STYLE_ID = 'dsh-ag-rewind-style';

function ensureRewindStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
    .dsh-ag-rw-actions {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      margin-right: 2px;
    }
    .dsh-ag-rw-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      padding: 0;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--dsw-alias-label-secondary, #64748b);
      cursor: pointer;
      transition: background 0.16s ease, color 0.16s ease, border-color 0.16s ease, transform 0.14s ease, box-shadow 0.16s ease;
    }
    .dsh-ag-rw-btn:hover {
      background: rgba(59, 130, 246, 0.14);
      border-color: rgba(96, 165, 250, 0.34);
      color: #2563eb;
      transform: translateY(-1px);
      box-shadow: 0 2px 8px rgba(59, 130, 246, 0.16);
    }
    .dsh-ag-rw-btn.danger:hover {
      background: rgba(239, 68, 68, 0.14);
      border-color: rgba(248, 113, 113, 0.36);
      color: #dc2626;
      box-shadow: 0 2px 8px rgba(239, 68, 68, 0.16);
    }
    .dsh-ag-rw-btn:active { transform: translateY(0) scale(0.95); }
    body[data-ds-dark-theme] .dsh-ag-rw-btn { color: rgba(203, 213, 225, 0.78); }
    body[data-ds-dark-theme] .dsh-ag-rw-btn:hover { color: #93c5fd; background: rgba(59, 130, 246, 0.22); }
    body[data-ds-dark-theme] .dsh-ag-rw-btn.danger:hover { color: #fca5a5; background: rgba(239, 68, 68, 0.22); }

    .dsh-ag-rw-backdrop {
      position: fixed;
      inset: 0;
      z-index: 2147483000;
      background: transparent;
      pointer-events: auto;
    }
    @keyframes dshAgRwPop {
      from { opacity: 0; transform: translateY(-4px) scale(0.985); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    .dsh-ag-rw-modal {
      position: fixed;
      z-index: 2147483001;
      width: min(560px, calc(100vw - 24px));
      border-radius: 14px;
      padding: 14px 16px 13px;
      background: rgba(255, 255, 255, 0.96);
      border: 1px solid rgba(148, 163, 184, 0.42);
      box-shadow: 0 16px 42px rgba(15, 23, 42, 0.22);
      color: #0f172a;
      backdrop-filter: blur(20px) saturate(145%);
      display: flex;
      flex-direction: column;
      gap: 10px;
      font-family: inherit;
      animation: dshAgRwPop 0.14s ease;
    }
    .dsh-ag-rw-modal.compact { width: min(400px, calc(100vw - 24px)); }
    body[data-ds-dark-theme] .dsh-ag-rw-modal {
      background: rgba(15, 23, 42, 0.94);
      border-color: rgba(148, 163, 184, 0.32);
      color: #e2e8f0;
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.58);
    }
    .dsh-ag-rw-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .dsh-ag-rw-title {
      font-size: 15px;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .dsh-ag-rw-pill {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(59, 130, 246, 0.14);
      border: 1px solid rgba(96, 165, 250, 0.34);
      color: #2563eb;
    }
    body[data-ds-dark-theme] .dsh-ag-rw-pill { color: #93c5fd; }
    .dsh-ag-rw-sub {
      font-size: 12.5px;
      line-height: 1.5;
      color: #475569;
    }
    body[data-ds-dark-theme] .dsh-ag-rw-sub { color: #94a3b8; }
    .dsh-ag-rw-textarea {
      width: 100%;
      min-height: 132px;
      max-height: 52vh;
      resize: vertical;
      box-sizing: border-box;
      border-radius: 12px;
      padding: 11px 13px;
      font-size: 13.5px;
      line-height: 1.6;
      font-family: inherit;
      color: inherit;
      background: rgba(248, 250, 252, 0.92);
      border: 1px solid rgba(148, 163, 184, 0.44);
      outline: none;
      transition: border-color 0.16s ease, box-shadow 0.16s ease;
    }
    body[data-ds-dark-theme] .dsh-ag-rw-textarea {
      background: rgba(30, 41, 59, 0.72);
      border-color: rgba(148, 163, 184, 0.28);
    }
    .dsh-ag-rw-textarea:focus {
      border-color: rgba(59, 130, 246, 0.75);
      box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.18);
    }
    .dsh-ag-rw-err {
      font-size: 12px;
      padding: 8px 10px;
      border-radius: 8px;
      background: rgba(239, 68, 68, 0.12);
      border: 1px solid rgba(239, 68, 68, 0.35);
      color: #dc2626;
    }
    body[data-ds-dark-theme] .dsh-ag-rw-err { color: #fca5a5; }
    .dsh-ag-rw-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .dsh-ag-rw-foot-btns { display: flex; align-items: center; gap: 8px; margin-left: auto; }
    .dsh-ag-rw-cta {
      padding: 7px 14px;
      border-radius: 9px;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      border: 1px solid rgba(148, 163, 184, 0.38);
      background: rgba(241, 245, 249, 0.88);
      color: inherit;
      transition: transform 0.14s ease, box-shadow 0.16s ease, background 0.16s ease, border-color 0.16s ease;
    }
    body[data-ds-dark-theme] .dsh-ag-rw-cta {
      background: rgba(30, 41, 59, 0.76);
      border-color: rgba(148, 163, 184, 0.28);
    }
    .dsh-ag-rw-cta:hover:not(:disabled) {
      transform: translateY(-1px);
      border-color: rgba(96, 165, 250, 0.5);
      box-shadow: 0 4px 12px rgba(15, 23, 42, 0.12);
    }
    .dsh-ag-rw-cta.primary {
      background: linear-gradient(135deg, #3b82f6, #7c3aed);
      border-color: rgba(147, 197, 253, 0.5);
      color: #fff;
    }
    .dsh-ag-rw-cta.danger {
      background: linear-gradient(135deg, #ef4444, #dc2626);
      border-color: rgba(252, 165, 165, 0.5);
      color: #fff;
    }
    .dsh-ag-rw-cta:disabled { opacity: 0.55; cursor: not-allowed; }

    .dsh-ag-rw-toast {
      position: fixed;
      top: 18px;
      right: 22px;
      z-index: 2147483001;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 14px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.92);
      border: 1px solid rgba(96, 165, 250, 0.38);
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.18);
      backdrop-filter: blur(16px) saturate(140%);
      color: #0f172a;
      font-size: 12.5px;
      max-width: min(460px, 92vw);
    }
    body[data-ds-dark-theme] .dsh-ag-rw-toast {
      background: rgba(15, 23, 42, 0.9);
      color: #e2e8f0;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
    }
  `;
  document.head.appendChild(st);
}

function findSessionIdFromElement(el) {
  const host = el?.closest?.('[data-conversation-session]');
  if (host) {
    const sid = host.getAttribute('data-conversation-session');
    if (sid) return sid;
  }
  const any = document.querySelector('[data-conversation-session]');
  return any?.getAttribute('data-conversation-session') || '';
}

function extractFallbackBubbleText(el) {
  const container = el?.closest?.('[data-conversation-region]') || el?.parentElement?.parentElement?.parentElement;
  if (!container) return '';
  const clone = container.cloneNode(true);
  clone.querySelectorAll?.('button, .dsh-ag-rw-actions').forEach((n) => n.remove());
  return (clone.innerText || clone.textContent || '').trim();
}

function findComposerEditor() {
  return (
    document.querySelector('[data-lexical-editor="true"][contenteditable="true"]') ||
    document.querySelector('[data-conversation-region="chat"] [contenteditable="true"]') ||
    document.querySelector('textarea')
  );
}

function fillComposerInput(text) {
  const editor = findComposerEditor();
  if (!editor || !text) return false;
  editor.focus();
  if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) setter.call(editor, text);
    else editor.value = text;
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  try {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    sel?.removeAllRanges();
    sel?.addRange(range);
    if (document.execCommand && document.execCommand('insertText', false, text)) {
      return true;
    }
  } catch {}
  try {
    editor.dispatchEvent(new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertText',
      data: text
    }));
    return true;
  } catch {
    return false;
  }
}

function triggerComposerSend() {
  const editor = findComposerEditor();
  if (!editor) return false;
  const form = editor.closest('form') || editor.parentElement?.parentElement?.parentElement;
  const btn = form?.querySelector?.('button[type="submit"]:not(:disabled), button[aria-label*="发送"]:not(:disabled), button[aria-label*="Send"]:not(:disabled)');
  if (btn) {
    btn.click();
    return true;
  }
  editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  return true;
}

function showUndoToast(apiBase, payload) {
  ensureRewindStyles();
  const prev = document.getElementById('dsh-ag-rw-toast');
  if (prev) prev.remove();
  const toast = document.createElement('div');
  toast.id = 'dsh-ag-rw-toast';
  toast.className = 'dsh-ag-rw-toast';

  const msg = document.createElement('span');
  const verb = payload.mode === 'edit' ? '原地编辑并重发' : '原地撤回';
  msg.textContent = `✨ 已${verb}（清理 ${payload.removedCount || 0} 条记录，已自动备份）`;
  toast.appendChild(msg);

  let timer = null;
  const closeToast = () => {
    if (timer) clearTimeout(timer);
    toast.remove();
  };

  if (payload.backupId && payload.sessionId) {
    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'dsh-ag-rw-cta primary';
    undoBtn.style.padding = '4px 10px';
    undoBtn.style.fontSize = '12px';
    undoBtn.textContent = '↶ 撤销恢复';
    undoBtn.onclick = async () => {
      undoBtn.disabled = true;
      undoBtn.textContent = '恢复中...';
      try {
        const res = await fetch(`${apiBase}/rewind/restore`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: payload.sessionId, backupId: payload.backupId })
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`);
        closeToast();
        window.location.reload();
      } catch (err) {
        undoBtn.disabled = false;
        undoBtn.textContent = '重试恢复';
        msg.textContent = `恢复失败：${err?.message || err}`;
      }
    };
    toast.appendChild(undoBtn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'dsh-ag-rw-btn';
  closeBtn.textContent = '✕';
  closeBtn.onclick = closeToast;
  toast.appendChild(closeBtn);

  toast.onmouseenter = () => { if (timer) clearTimeout(timer); };
  toast.onmouseleave = () => { timer = setTimeout(closeToast, 6000); };
  document.body.appendChild(toast);
  timer = setTimeout(closeToast, 12000);
}

export function installRewindPostReloadHandler(apiBase) {
  try {
    const raw = sessionStorage.getItem(RELOAD_STORAGE_KEY);
    if (!raw) return;
    sessionStorage.removeItem(RELOAD_STORAGE_KEY);
    const payload = JSON.parse(raw);
    if (!payload || typeof payload !== 'object') return;
    if (Date.now() - Number(payload.ts || 0) > 30000) return;

    showUndoToast(apiBase, payload);

    const textToFill = payload.mode === 'edit' ? payload.fallbackSendText : payload.fillText;
    if (textToFill) {
      let tries = 0;
      const attempt = () => {
        tries += 1;
        if (fillComposerInput(textToFill)) {
          if (payload.mode === 'edit' && payload.fallbackSendText) {
            setTimeout(() => triggerComposerSend(), 120);
          }
          return;
        }
        if (tries < 25) setTimeout(attempt, 200);
      };
      setTimeout(attempt, 260);
    }
  } catch {}
}

export function createMessageRewindKit(React, apiBase, getConfig) {
  const h = React.createElement;

  const IconEdit = () =>
    h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M12 20h9' }),
      h('path', { d: 'M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z' })
    );

  const IconWithdraw = () =>
    h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M9 14 4 9l5-5' }),
      h('path', { d: 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11' })
    );

  function mountOverlayModal({ mode, sessionId, messageId, initialText, anchorEl, apiBase: base, onError }) {
    ensureRewindStyles();
    const prev = document.getElementById('dsh-ag-rw-overlay');
    if (prev) prev.remove();

    const backdrop = document.createElement('div');
    backdrop.id = 'dsh-ag-rw-overlay';
    backdrop.className = 'dsh-ag-rw-backdrop';

    const modal = document.createElement('div');
    modal.className = mode === 'edit' ? 'dsh-ag-rw-modal' : 'dsh-ag-rw-modal compact';
    backdrop.appendChild(modal);

    const positionModal = () => {
      const margin = 12;
      const gap = 8;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rect = anchorEl?.getBoundingClientRect?.();
      const mw = modal.offsetWidth || (mode === 'edit' ? Math.min(560, vw - 24) : Math.min(400, vw - 24));
      const mh = modal.offsetHeight || (mode === 'edit' ? 280 : 165);
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        modal.style.left = `${Math.max(margin, Math.round((vw - mw) / 2))}px`;
        modal.style.top = `${Math.max(margin, Math.round((vh - mh) / 2))}px`;
        return;
      }
      // Align right edge with the user bubble / action bar so it sits directly beneath the message
      let left = rect.right - mw;
      if (left < margin) left = margin;
      if (left + mw > vw - margin) left = Math.max(margin, vw - margin - mw);

      let top = rect.bottom + gap;
      if (top + mh > vh - margin) {
        const above = rect.top - gap - mh;
        top = above >= margin ? above : Math.max(margin, vh - margin - mh);
      }
      modal.style.left = `${Math.round(left)}px`;
      modal.style.top = `${Math.round(top)}px`;
    };

    let busy = false;
    const close = () => {
      if (busy) return;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', positionModal);
      backdrop.remove();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !busy) close();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', positionModal);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });

    const head = document.createElement('div');
    head.className = 'dsh-ag-rw-head';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'dsh-ag-rw-title';
    titleWrap.textContent = mode === 'edit' ? '✏️ 原地编辑消息' : '↩️ 原地撤回消息';
    const pill = document.createElement('span');
    pill.className = 'dsh-ag-rw-pill';
    pill.textContent = mode === 'edit' ? '不新建分支' : '自动备份可撤销';
    titleWrap.appendChild(pill);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dsh-ag-rw-btn';
    closeBtn.textContent = '✕';
    closeBtn.onclick = close;
    head.appendChild(titleWrap);
    head.appendChild(closeBtn);
    modal.appendChild(head);

    const sub = document.createElement('div');
    sub.className = 'dsh-ag-rw-sub';
    sub.textContent = mode === 'edit' ? '正在读取原始消息...' : '正在读取消息边界...';
    modal.appendChild(sub);

    let textarea = null;
    if (mode === 'edit') {
      textarea = document.createElement('textarea');
      textarea.className = 'dsh-ag-rw-textarea';
      textarea.value = initialText || '';
      textarea.placeholder = '输入修改后的消息内容...';
      modal.appendChild(textarea);
    }

    const errBox = document.createElement('div');
    errBox.className = 'dsh-ag-rw-err';
    errBox.style.display = 'none';
    modal.appendChild(errBox);

    const foot = document.createElement('div');
    foot.className = 'dsh-ag-rw-foot';
    if (mode === 'edit') {
      const hint = document.createElement('span');
      hint.className = 'dsh-ag-rw-sub';
      hint.textContent = 'Ctrl + Enter 快捷发送 · Esc 取消';
      foot.appendChild(hint);
    }
    const btns = document.createElement('div');
    btns.className = 'dsh-ag-rw-foot-btns';
    foot.appendChild(btns);
    modal.appendChild(foot);

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'dsh-ag-rw-cta';
    cancelBtn.textContent = '取消';
    cancelBtn.onclick = close;
    btns.appendChild(cancelBtn);

    const actionButtons = [cancelBtn, closeBtn];
    const setBusy = (nextBusy) => {
      busy = nextBusy;
      for (const b of actionButtons) b.disabled = nextBusy;
      if (textarea) textarea.disabled = nextBusy;
    };

    const submitRewind = async ({ newText = '', fillBack = true, triggerBtn, idleLabel }) => {
      errBox.style.display = 'none';
      setBusy(true);
      if (triggerBtn) triggerBtn.textContent = '处理中...';
      try {
        const res = await fetch(`${base}/rewind`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, messageId, mode, newText })
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) throw new Error(json?.error || `请求失败 (${res.status})`);
        sessionStorage.setItem(RELOAD_STORAGE_KEY, JSON.stringify({
          ts: Date.now(),
          sessionId,
          mode,
          backupId: json.backupId || '',
          removedCount: json.removedCount || 0,
          fillText: mode === 'withdraw' && fillBack ? (json.originalText || '') : '',
          fallbackSendText: mode === 'edit' && !json.promptDispatched ? newText : ''
        }));
        busy = false;
        close();
        window.location.reload();
      } catch (err) {
        setBusy(false);
        if (triggerBtn && idleLabel) triggerBtn.textContent = idleLabel;
        errBox.textContent = err?.message || String(err);
        errBox.style.display = 'block';
        if (typeof onError === 'function') onError(err);
      }
    };

    if (mode === 'edit') {
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'dsh-ag-rw-cta primary';
      saveBtn.textContent = '✨ 原地保存并重发';
      const syncDisabled = () => { if (!busy) saveBtn.disabled = !textarea.value.trim(); };
      textarea.addEventListener('input', syncDisabled);
      textarea.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !busy && textarea.value.trim()) {
          e.preventDefault();
          void submitRewind({ newText: textarea.value, triggerBtn: saveBtn, idleLabel: '✨ 原地保存并重发' });
        }
      });
      saveBtn.onclick = () => {
        if (!textarea.value.trim()) return;
        void submitRewind({ newText: textarea.value, triggerBtn: saveBtn, idleLabel: '✨ 原地保存并重发' });
      };
      actionButtons.push(saveBtn);
      btns.appendChild(saveBtn);
      syncDisabled();
    } else {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'dsh-ag-rw-cta danger';
      delBtn.textContent = '彻底删除';
      delBtn.onclick = () => void submitRewind({ fillBack: false, triggerBtn: delBtn, idleLabel: '彻底删除' });

      const fillBtn = document.createElement('button');
      fillBtn.type = 'button';
      fillBtn.className = 'dsh-ag-rw-cta primary';
      fillBtn.textContent = '撤回并回填输入框';
      fillBtn.onclick = () => void submitRewind({ fillBack: true, triggerBtn: fillBtn, idleLabel: '撤回并回填输入框' });

      actionButtons.push(delBtn, fillBtn);
      btns.appendChild(delBtn);
      btns.appendChild(fillBtn);
    }

    document.body.appendChild(backdrop);
    positionModal();
    requestAnimationFrame(positionModal);
    if (textarea) {
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    }

    // Async inspect original text & exact event count
    fetch(`${base}/rewind/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, messageId })
    })
      .then((r) => r.json().then((j) => ({ ok: r.ok, j })))
      .then(({ ok, j }) => {
        if (!document.body.contains(backdrop)) return;
        const count = ok && j?.ok && j.found ? (Number(j.removedCount) || '若干') : '若干';
        const hasAtt = ok && j?.ok && j.found && Boolean(j.hasAttachments);
        if (mode === 'edit') {
          if (ok && j?.ok && j.found && typeof j.text === 'string' && textarea && textarea.value === (initialText || '')) {
            textarea.value = j.text;
            textarea.dispatchEvent(new Event('input'));
          }
          sub.textContent = `将在当前会话原地替换为新内容，并彻底清除该消息及之后的 ${count} 条记录（操作前自动备份，可随时撤销恢复）。${hasAtt ? ' 原图片/附件会自动保留。' : ''}`;
        } else {
          sub.textContent = `将彻底移除这条消息及其后的 ${count} 条记录（包括后续回复、报错与连续「继续」），不会在聊天框残留痕迹。`;
        }
      })
      .catch(() => {
        if (!document.body.contains(backdrop)) return;
        sub.textContent = mode === 'edit'
          ? '将在当前会话原地替换为新内容并清除该消息及之后的记录（操作前自动备份，可随时撤销恢复）。'
          : '将彻底移除这条消息及其后的全部记录，不会在聊天框残留痕迹。';
      });
  }

  function UserMessageRewindActions({ messageId }) {
    const cfg = typeof getConfig === 'function' ? getConfig() : {};
    const wrapRef = React.useRef(null);

    React.useEffect(() => {
      ensureRewindStyles();
    }, []);

    if (cfg?.messageRewindEnabled === false || !messageId) return null;

    const handleTrigger = async (mode) => {
      const sessionId = findSessionIdFromElement(wrapRef.current);
      if (!sessionId) return;
      const fallbackText = extractFallbackBubbleText(wrapRef.current);
      if (mode === 'withdraw' && cfg?.messageRewindConfirm === false) {
        try {
          const res = await fetch(`${apiBase}/rewind`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId, messageId, mode: 'withdraw' })
          });
          const json = await res.json();
          if (!res.ok || !json?.ok) throw new Error(json?.error || `请求失败 (${res.status})`);
          sessionStorage.setItem(RELOAD_STORAGE_KEY, JSON.stringify({
            ts: Date.now(),
            sessionId,
            mode: 'withdraw',
            backupId: json.backupId || '',
            removedCount: json.removedCount || 0,
            fillText: json.originalText || ''
          }));
          window.location.reload();
        } catch (err) {
          showUndoToast(apiBase, { mode: 'withdraw', removedCount: 0, backupId: '', sessionId: '' });
          const t = document.getElementById('dsh-ag-rw-toast');
          if (t && t.firstChild) t.firstChild.textContent = `撤回失败：${err?.message || err}`;
        }
        return;
      }
      mountOverlayModal({
        mode,
        sessionId,
        messageId,
        initialText: fallbackText,
        anchorEl: wrapRef.current,
        apiBase
      });
    };

    return h('span', { ref: wrapRef, className: 'dsh-ag-rw-actions' },
      h('button', {
        type: 'button',
        className: 'dsh-ag-rw-btn',
        title: '原地编辑并重发（苍蓝琉璃 · 不新建分支）',
        'aria-label': '原地编辑并重发',
        onClick: (e) => { e.stopPropagation(); void handleTrigger('edit'); }
      }, h(IconEdit)),
      h('button', {
        type: 'button',
        className: 'dsh-ag-rw-btn danger',
        title: '原地撤回（苍蓝琉璃 · 从历史与聊天框彻底移除）',
        'aria-label': '原地撤回',
        onClick: (e) => { e.stopPropagation(); void handleTrigger('withdraw'); }
      }, h(IconWithdraw))
    );
  }

  return { UserMessageRewindActions, installRewindPostReloadHandler };
}
