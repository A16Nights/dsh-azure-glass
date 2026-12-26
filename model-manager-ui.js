/**
 * dsh-azure-glass — Smart Model Manager UI (ESM browser module).
 * Fully unified with Azure Glass Atelier (.dsh-sg-*) glass cards, custom dropdowns,
 * pill switches, and hover glow feedback.
 */

const CANDIDATE_SORT_OPTIONS = [
  { value: 'az', label: '首字母 A → Z' },
  { value: 'za', label: '首字母 Z → A' },
  { value: 'ctx_desc', label: '上下文从大到小' },
  { value: 'selected_first', label: '已勾选优先' },
  { value: 'upstream', label: '上游原始顺序' }
];

const PROTOCOLS = [
  { value: 'openai-completions', label: 'OpenAI Completions (/chat/completions)' },
  { value: 'openai-responses', label: 'OpenAI Responses (/responses)' },
  { value: 'anthropic-messages', label: 'Anthropic Messages (/messages)' },
  { value: 'google-generative-ai', label: 'Google Gemini (generateContent)' }
];

const ALL_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const NON_OFF_EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const ADD_EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max', 'minimal', 'off'];
const DEFAULT_REASONING_PRIORITY = ['medium', 'high', 'low', 'xhigh', 'max', 'minimal'];
const OFFICIAL_DEFAULT_TIEBREAK = ['high', 'medium', 'low', 'xhigh', 'max', 'minimal'];
const GEMINI_EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high'];

function isReasoningSupportedByAllRows(level, models, protocol) {
  const lv = String(level || '').trim().toLowerCase();
  const allowed = protocol === 'google-generative-ai' ? GEMINI_EFFORT_LEVELS : NON_OFF_EFFORT_LEVELS;
  if (!lv || lv === 'off' || !allowed.includes(lv)) return false;
  let reasoningCount = 0;
  for (const m of Array.isArray(models) ? models : []) {
    if (!m?.reasoningEnabled || !Array.isArray(m.effortRows)) continue;
    const keys = [];
    for (const row of m.effortRows) {
      const k = String(row?.level || '').toLowerCase();
      if (k && k !== 'off' && allowed.includes(k)) keys.push(k);
    }
    if (keys.length === 0) continue;
    reasoningCount += 1;
    if (!keys.includes(lv)) return false;
  }
  return reasoningCount > 0;
}

function pickDefaultReasoningFromRows(models, protocol) {
  const allowed = protocol === 'google-generative-ai' ? GEMINI_EFFORT_LEVELS : NON_OFF_EFFORT_LEVELS;
  const officialVotes = new Map();
  const freq = new Map();
  let commonSet = null;
  for (const m of Array.isArray(models) ? models : []) {
    if (!m?.reasoningEnabled || !Array.isArray(m.effortRows)) continue;
    const keys = [];
    for (const row of m.effortRows) {
      const lv = String(row?.level || '').toLowerCase();
      if (!lv || lv === 'off' || !allowed.includes(lv)) continue;
      keys.push(lv);
      freq.set(lv, (freq.get(lv) || 0) + 1);
    }
    if (keys.length === 0) continue;
    commonSet = commonSet === null
      ? new Set(keys)
      : new Set([...commonSet].filter((k) => keys.includes(k)));
    const defLv = String(m?.defaultReasoning || '').trim().toLowerCase();
    if (defLv && defLv !== 'off' && allowed.includes(defLv) && keys.includes(defLv)) {
      officialVotes.set(defLv, (officialVotes.get(defLv) || 0) + 1);
    }
  }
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
  for (const cand of DEFAULT_REASONING_PRIORITY) {
    if (freq.has(cand)) return cand;
  }
  return Array.from(freq.keys())[0] || '';
}

function slugifyId(name) {
  const s = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!s) return 'custom-provider';
  return /^[a-z]/.test(s) ? s : `p-${s}`;
}

function fmtK(n) {
  const v = Number(n) || 0;
  if (v >= 1000000) return `${(v / 1000000).toFixed(v % 1000000 === 0 ? 0 : 1)}M`;
  if (v >= 1000) return `${Math.round(v / 1000)}K`;
  return String(v);
}

function effortEntriesFromModel(model) {
  const re = model?.reasoningEfforts;
  if (!re || re === false || typeof re !== 'object') return [];
  return Object.entries(re).map(([level, wire]) => ({
    level,
    wire: wire === null ? '' : String(wire ?? '')
  }));
}

function entriesToReasoningEfforts(enabled, entries, protocol) {
  if (!enabled) return false;
  const isGemini = protocol === 'google-generative-ai';
  const out = {};
  for (const row of entries || []) {
    if (!row || !row.level) continue;
    if (isGemini) {
      if (!GEMINI_EFFORT_LEVELS.includes(row.level)) continue;
      out[row.level] = row.level;
    } else if (row.level === 'off') {
      const w = String(row.wire || '').trim();
      out.off = w ? w : null;
    } else {
      const w = String(row.wire || '').trim() || row.level;
      out[row.level] = w;
    }
  }
  const nonOff = Object.keys(out).filter((k) => k !== 'off');
  return nonOff.length > 0 ? out : false;
}

function summarizeEfforts(efforts) {
  if (!efforts || efforts === false || typeof efforts !== 'object') return '无思考';
  const keys = Object.keys(efforts);
  return keys.length ? `思考: ${keys.join('/')}` : '无思考';
}

function ensureManagerStyles() {
  const prev = document.getElementById('dsh-ag-mm-style');
  if (prev && prev.getAttribute('data-ver') === '6') return;
  if (prev) prev.remove();
  const st = document.createElement('style');
  st.id = 'dsh-ag-mm-style';
  st.setAttribute('data-ver', '6');
  st.textContent = `
    .dsh-ag-mm-wrap {
      --dsh-ag-mm-text: var(--dsw-alias-label-primary, #0f172a);
      --dsh-ag-mm-muted: var(--dsw-alias-label-secondary, #475569);
      --dsh-ag-mm-placeholder: #94a3b8;
      --dsh-ag-mm-accent-text: #2563eb;
      --dsh-ag-mm-input-bg: rgba(255, 255, 255, 0.88);
      --dsh-ag-mm-input-hover-bg: rgba(255, 255, 255, 0.98);
      --dsh-ag-mm-input-disabled-bg: rgba(241, 245, 249, 0.82);
      --dsh-ag-mm-input-border: rgba(148, 163, 184, 0.44);
      --dsh-ag-mm-card-bg: rgba(255, 255, 255, 0.78);
      --dsh-ag-mm-card-border: rgba(148, 163, 184, 0.36);
      --dsh-ag-mm-card-shadow: 0 4px 16px rgba(15, 23, 42, 0.06);
      --dsh-ag-mm-picker-bg: rgba(255, 255, 255, 0.94);
      --dsh-ag-mm-picker-item-bg: rgba(248, 250, 252, 0.92);
      --dsh-ag-mm-picker-item-border: rgba(148, 163, 184, 0.32);
      --dsh-ag-mm-chip-bg: rgba(241, 245, 249, 0.9);
      --dsh-ag-mm-chip-border: rgba(148, 163, 184, 0.36);
      --dsh-ag-mm-checkbox-bg: rgba(255, 255, 255, 0.92);
      --dsh-ag-mm-badge-bg: rgba(59, 130, 246, 0.12);
      --dsh-ag-mm-badge-border: rgba(59, 130, 246, 0.32);
      --dsh-ag-mm-badge-text: #1d4ed8;
      --dsh-ag-mm-lock-bg: rgba(16, 185, 129, 0.12);
      --dsh-ag-mm-lock-border: rgba(16, 185, 129, 0.36);
      --dsh-ag-mm-lock-text: #047857;
      --dsh-ag-mm-unlock-bg: rgba(245, 158, 11, 0.14);
      --dsh-ag-mm-unlock-border: rgba(217, 119, 6, 0.38);
      --dsh-ag-mm-unlock-text: #b45309;
      --dsh-ag-mm-err-bg: rgba(239, 68, 68, 0.1);
      --dsh-ag-mm-err-border: rgba(239, 68, 68, 0.36);
      --dsh-ag-mm-err-text: #b91c1c;
      --dsh-ag-mm-ok-bg: rgba(16, 185, 129, 0.12);
      --dsh-ag-mm-ok-border: rgba(16, 185, 129, 0.36);
      --dsh-ag-mm-ok-text: #047857;
      color: var(--dsh-ag-mm-text);
      font-size: 13px;
      line-height: 1.5;
      padding: 4px 2px 28px;
    }
    body[data-ds-dark-theme] .dsh-ag-mm-wrap,
    html[data-ds-dark-theme] .dsh-ag-mm-wrap {
      --dsh-ag-mm-text: var(--dsw-alias-label-primary, #e2e8f0);
      --dsh-ag-mm-muted: var(--dsw-alias-label-secondary, #94a3b8);
      --dsh-ag-mm-placeholder: rgba(148, 163, 184, 0.72);
      --dsh-ag-mm-accent-text: #93c5fd;
      --dsh-ag-mm-input-bg: rgba(15, 23, 42, 0.62);
      --dsh-ag-mm-input-hover-bg: rgba(15, 23, 42, 0.76);
      --dsh-ag-mm-input-disabled-bg: rgba(15, 23, 42, 0.36);
      --dsh-ag-mm-input-border: rgba(148, 163, 184, 0.26);
      --dsh-ag-mm-card-bg: rgba(15, 23, 42, 0.52);
      --dsh-ag-mm-card-border: rgba(148, 163, 184, 0.22);
      --dsh-ag-mm-card-shadow: none;
      --dsh-ag-mm-picker-bg: rgba(15, 23, 42, 0.72);
      --dsh-ag-mm-picker-item-bg: rgba(30, 41, 59, 0.42);
      --dsh-ag-mm-picker-item-border: rgba(148, 163, 184, 0.16);
      --dsh-ag-mm-chip-bg: rgba(15, 23, 42, 0.46);
      --dsh-ag-mm-chip-border: rgba(148, 163, 184, 0.22);
      --dsh-ag-mm-checkbox-bg: rgba(15, 23, 42, 0.6);
      --dsh-ag-mm-badge-bg: rgba(59, 130, 246, 0.16);
      --dsh-ag-mm-badge-border: rgba(96, 165, 250, 0.34);
      --dsh-ag-mm-badge-text: #93c5fd;
      --dsh-ag-mm-lock-bg: rgba(16, 185, 129, 0.15);
      --dsh-ag-mm-lock-border: rgba(52, 211, 153, 0.38);
      --dsh-ag-mm-lock-text: #6ee7b7;
      --dsh-ag-mm-unlock-bg: rgba(245, 158, 11, 0.16);
      --dsh-ag-mm-unlock-border: rgba(251, 191, 36, 0.42);
      --dsh-ag-mm-unlock-text: #fcd34d;
      --dsh-ag-mm-err-bg: rgba(239, 68, 68, 0.16);
      --dsh-ag-mm-err-border: rgba(248, 113, 113, 0.42);
      --dsh-ag-mm-err-text: #fecaca;
      --dsh-ag-mm-ok-bg: rgba(16, 185, 129, 0.16);
      --dsh-ag-mm-ok-border: rgba(52, 211, 153, 0.42);
      --dsh-ag-mm-ok-text: #a7f3d0;
    }
    .dsh-ag-mm-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
      flex-wrap: wrap;
    }
    .dsh-ag-mm-title {
      font-size: 18px;
      font-weight: 700;
      color: var(--dsh-ag-mm-text);
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .dsh-ag-mm-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 9px;
      border-radius: 999px;
      background: var(--dsh-ag-mm-badge-bg);
      border: 1px solid var(--dsh-ag-mm-badge-border);
      color: var(--dsh-ag-mm-badge-text);
      transition: border-color 0.16s ease, box-shadow 0.16s ease, transform 0.14s ease;
    }
    .dsh-ag-mm-badge.lock {
      background: var(--dsh-ag-mm-lock-bg);
      border-color: var(--dsh-ag-mm-lock-border);
      color: var(--dsh-ag-mm-lock-text);
    }
    .dsh-ag-mm-badge.unlock {
      background: var(--dsh-ag-mm-unlock-bg);
      border-color: var(--dsh-ag-mm-unlock-border);
      color: var(--dsh-ag-mm-unlock-text);
    }
    .dsh-ag-mm-badge.err {
      background: var(--dsh-ag-mm-err-bg);
      border-color: var(--dsh-ag-mm-err-border);
      color: var(--dsh-ag-mm-err-text);
    }
    .dsh-ag-mm-model-card.is-stale {
      border-color: var(--dsh-ag-mm-err-border) !important;
      box-shadow: 0 0 0 1px rgba(239, 68, 68, 0.22);
    }
    .dsh-ag-mm-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .dsh-ag-mm-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 12px;
    }
    .dsh-ag-mm-field {
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 0;
    }
    .dsh-ag-mm-field > label {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--dsh-ag-mm-muted);
    }
    .dsh-ag-mm-input {
      width: 100%;
      box-sizing: border-box;
      padding: 7px 11px;
      border-radius: 10px;
      border: 1px solid var(--dsh-ag-mm-input-border);
      background: var(--dsh-ag-mm-input-bg);
      color: var(--dsh-ag-mm-text);
      font-size: 12.5px;
      outline: none;
      transition: border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
    }
    .dsh-ag-mm-input::placeholder {
      color: var(--dsh-ag-mm-placeholder);
    }
    .dsh-ag-mm-input:hover:not(:disabled) {
      border-color: rgba(96, 165, 250, 0.58);
      background: var(--dsh-ag-mm-input-hover-bg);
    }
    .dsh-ag-mm-input:focus:not(:disabled) {
      border-color: rgba(59, 130, 246, 0.85);
      box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.22);
    }
    .dsh-ag-mm-input:disabled {
      opacity: 0.72;
      background: var(--dsh-ag-mm-input-disabled-bg);
      cursor: not-allowed;
    }
    .dsh-ag-mm-model-card {
      border: 1px solid var(--dsh-ag-mm-card-border);
      border-radius: 12px;
      background: var(--dsh-ag-mm-card-bg);
      box-shadow: var(--dsh-ag-mm-card-shadow);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      padding: 13px 14px;
      margin-top: 10px;
      position: relative;
      color: var(--dsh-ag-mm-text);
      transition: border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
    }
    .dsh-ag-mm-model-card.is-collapsed {
      padding: 9px 13px;
      margin-top: 7px;
    }
    .dsh-ag-mm-model-card.is-collapsed:hover {
      border-color: rgba(96, 165, 250, 0.5);
    }
    .dsh-ag-mm-model-head {
      cursor: pointer;
      user-select: none;
    }
    .dsh-ag-mm-caret {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      border-radius: 5px;
      font-size: 11px;
      color: var(--dsh-ag-mm-muted);
      transition: transform 0.16s ease, color 0.16s ease, background 0.16s ease;
      flex-shrink: 0;
    }
    .dsh-ag-mm-model-head:hover .dsh-ag-mm-caret {
      color: var(--dsh-ag-mm-accent-text);
      background: rgba(59, 130, 246, 0.12);
    }
    .dsh-ag-mm-caret[data-open="1"] {
      transform: rotate(90deg);
    }
    .dsh-ag-mm-summary-chips {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .dsh-ag-mm-model-card.is-locked {
      border-color: var(--dsh-ag-mm-lock-border);
    }
    .dsh-ag-mm-model-card:has(.dsh-sg-nselect-trigger[data-open="1"]) {
      z-index: 45;
    }
    .dsh-ag-mm-effort-row {
      display: grid;
      grid-template-columns: 152px 1fr 34px;
      gap: 8px;
      align-items: center;
      margin-top: 7px;
    }
    .dsh-ag-mm-select-wrap {
      position: relative;
      width: 100%;
    }
    .dsh-ag-mm-select-wrap .dsh-sg-nselect-trigger {
      width: 100%;
      max-width: none;
      min-width: 0;
      box-sizing: border-box;
      padding: 7px 11px;
      font-size: 12.5px;
    }
    .dsh-ag-mm-select-wrap .dsh-sg-nselect-trigger:disabled {
      opacity: 0.65;
      cursor: not-allowed;
      box-shadow: none;
    }
    .dsh-ag-mm-select-wrap .dsh-sg-nselect-menu {
      left: 0;
      right: auto;
      min-width: 100%;
      max-width: min(360px, 82vw);
    }
    .dsh-ag-mm-picker {
      margin-top: 12px;
      border: 1px solid rgba(96, 165, 250, 0.42);
      border-radius: 12px;
      background: var(--dsh-ag-mm-picker-bg);
      box-shadow: var(--dsh-ag-mm-card-shadow);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      padding: 12px;
    }
    .dsh-ag-mm-picker-list {
      max-height: 270px;
      overflow-y: auto;
      margin-top: 8px;
      padding: 2px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .dsh-ag-mm-picker-item {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 7px;
      padding: 9px 11px;
      border-radius: 10px;
      border: 1px solid var(--dsh-ag-mm-picker-item-border);
      background: var(--dsh-ag-mm-picker-item-bg);
      cursor: pointer;
      user-select: none;
      transition: border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease, transform 0.14s ease;
    }
    .dsh-ag-mm-picker-top {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
      width: 100%;
    }
    .dsh-ag-mm-picker-titles {
      display: flex;
      align-items: baseline;
      gap: 8px;
      flex-wrap: wrap;
      min-width: 0;
      flex: 1;
    }
    .dsh-ag-mm-picker-name {
      font-weight: 600;
      font-size: 13px;
      color: var(--dsh-ag-mm-text);
      word-break: break-word;
    }
    .dsh-ag-mm-picker-id {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11.5px;
      color: var(--dsh-ag-mm-muted);
      word-break: break-all;
    }
    .dsh-ag-mm-picker-tags {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      padding-left: 25px;
      font-size: 11px;
    }
    .dsh-ag-mm-picker-item:hover {
      border-color: rgba(96, 165, 250, 0.62);
      background: rgba(59, 130, 246, 0.12);
      box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.18), 0 4px 14px rgba(59, 130, 246, 0.14);
      transform: translateY(-1px);
    }
    .dsh-ag-mm-picker-item[data-checked="1"] {
      border-color: rgba(96, 165, 250, 0.56);
      background: rgba(59, 130, 246, 0.14);
    }
    .dsh-ag-mm-checkbox {
      width: 16px;
      height: 16px;
      border-radius: 5px;
      border: 1.5px solid rgba(148, 163, 184, 0.52);
      background: var(--dsh-ag-mm-checkbox-bg);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      font-size: 11px;
      font-weight: 700;
      color: #fff;
      transition: all 0.15s ease;
    }
    .dsh-ag-mm-checkbox[data-checked="1"] {
      border-color: transparent;
      background: linear-gradient(135deg, #3b82f6, #7c3aed);
      box-shadow: 0 2px 8px rgba(59, 130, 246, 0.42);
    }
    .dsh-ag-mm-toggle-chip {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 10px;
      border-radius: 10px;
      border: 1px solid var(--dsh-ag-mm-chip-border);
      background: var(--dsh-ag-mm-chip-bg);
      color: var(--dsh-ag-mm-text);
      font-size: 12px;
      transition: border-color 0.16s ease, box-shadow 0.16s ease;
    }
    .dsh-ag-mm-toggle-chip:hover:not([data-disabled="1"]) {
      border-color: rgba(96, 165, 250, 0.5);
      box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.16);
    }
    .dsh-ag-mm-notice {
      padding: 9px 13px;
      border-radius: 10px;
      margin-bottom: 10px;
      font-size: 12px;
      backdrop-filter: blur(10px);
    }
    .dsh-ag-mm-notice.err {
      background: var(--dsh-ag-mm-err-bg);
      border: 1px solid var(--dsh-ag-mm-err-border);
      color: var(--dsh-ag-mm-err-text);
    }
    .dsh-ag-mm-notice.ok {
      background: var(--dsh-ag-mm-ok-bg);
      border: 1px solid var(--dsh-ag-mm-ok-border);
      color: var(--dsh-ag-mm-ok-text);
    }
    .dsh-ag-mm-inline-notice {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 11px;
      border-radius: 9px;
      font-size: 12px;
      line-height: 1.45;
    }
    .dsh-ag-mm-inline-notice.err {
      background: var(--dsh-ag-mm-err-bg);
      border: 1px solid var(--dsh-ag-mm-err-border);
      color: var(--dsh-ag-mm-err-text);
    }
    .dsh-ag-mm-inline-notice.ok {
      background: var(--dsh-ag-mm-ok-bg);
      border: 1px solid var(--dsh-ag-mm-ok-border);
      color: var(--dsh-ag-mm-ok-text);
    }
    .dsh-ag-mm-inline-close {
      background: transparent;
      border: none;
      color: inherit;
      opacity: 0.72;
      cursor: pointer;
      padding: 0 4px;
      font-size: 13px;
      line-height: 1;
      flex-shrink: 0;
    }
    .dsh-ag-mm-inline-close:hover { opacity: 1; }
    .dsh-ag-mm-float-toast {
      position: fixed;
      left: 50%;
      bottom: 24px;
      transform: translateX(-50%);
      z-index: 2147483002;
      max-width: min(620px, calc(100vw - 32px));
      padding: 10px 14px;
      border-radius: 12px;
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 12.5px;
      line-height: 1.45;
      backdrop-filter: blur(18px) saturate(145%);
      box-shadow: 0 14px 36px rgba(15, 23, 42, 0.24);
      animation: dshAgMmToastIn 0.16s ease;
    }
    @keyframes dshAgMmToastIn {
      from { opacity: 0; transform: translate(-50%, 8px); }
      to { opacity: 1; transform: translate(-50%, 0); }
    }
    .dsh-ag-mm-float-toast.err {
      background: rgba(254, 242, 242, 0.96);
      border: 1px solid rgba(239, 68, 68, 0.48);
      color: #b91c1c;
    }
    .dsh-ag-mm-float-toast.ok {
      background: rgba(236, 253, 245, 0.96);
      border: 1px solid rgba(16, 185, 129, 0.46);
      color: #047857;
    }
    body[data-ds-dark-theme] .dsh-ag-mm-float-toast.err,
    html[data-ds-dark-theme] .dsh-ag-mm-float-toast.err {
      background: rgba(69, 10, 10, 0.94);
      border-color: rgba(248, 113, 113, 0.56);
      color: #fecaca;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.52);
    }
    body[data-ds-dark-theme] .dsh-ag-mm-float-toast.ok,
    html[data-ds-dark-theme] .dsh-ag-mm-float-toast.ok {
      background: rgba(6, 78, 59, 0.94);
      border-color: rgba(52, 211, 153, 0.52);
      color: #a7f3d0;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.52);
    }
    .dsh-ag-mm-wrap .dsh-sg-btn {
      white-space: nowrap;
      flex-shrink: 0;
      transition: border-color 0.16s ease, background 0.16s ease, color 0.16s ease, box-shadow 0.16s ease, transform 0.14s ease;
    }
    .dsh-ag-mm-wrap .dsh-sg-btn:hover:not(:disabled) {
      transform: translateY(-1px);
    }
    .dsh-ag-mm-wrap .dsh-sg-btn:disabled {
      opacity: 0.48;
      cursor: not-allowed;
      transform: none;
    }
    .dsh-ag-mm-wrap .dsh-sg-switch:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
  `;
  document.head.appendChild(st);
}

export function createModelManagerComponent(React, API_BASE) {
  const h = React.createElement;

  /**
   * Custom glass dropdown reusing Azure Glass Atelier's .dsh-sg-nselect-* classes
   * so it automatically inherits active theme colors, blur, and hover glow.
   */
  function GlassSelect({ value, options, disabled, onChange }) {
    const [open, setOpen] = React.useState(false);
    const [openUp, setOpenUp] = React.useState(false);
    const wrapRef = React.useRef(null);

    React.useEffect(() => {
      if (!open) return;
      const onDown = (e) => {
        if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') setOpen(false);
      };
      document.addEventListener('mousedown', onDown);
      document.addEventListener('keydown', onKey);
      return () => {
        document.removeEventListener('mousedown', onDown);
        document.removeEventListener('keydown', onKey);
      };
    }, [open]);

    React.useEffect(() => {
      if (disabled && open) setOpen(false);
    }, [disabled, open]);

    const currentOpt = options.find((o) => o.value === value) || options[0] || { value, label: String(value || '') };

    const toggleOpen = () => {
      if (disabled) return;
      if (!open && wrapRef.current) {
        const rect = wrapRef.current.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        setOpenUp(spaceBelow < 220 && rect.top > spaceBelow);
      }
      setOpen((v) => !v);
    };

    return h('div', { ref: wrapRef, className: 'dsh-ag-mm-select-wrap' },
      h('button', {
        type: 'button',
        className: 'dsh-sg-nselect-trigger',
        'data-open': open ? '1' : '0',
        disabled: Boolean(disabled),
        onClick: toggleOpen
      },
        h('span', { className: 'dsh-sg-nselect-label' }, currentOpt.label),
        h('svg', {
          className: 'dsh-sg-nselect-arrow',
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: '1.8',
          strokeLinecap: 'round',
          strokeLinejoin: 'round'
        }, h('path', { d: 'M4 6l4 4 4-4' }))
      ),
      open ? h('div', {
        className: 'dsh-sg-nselect-menu',
        'data-up': openUp ? '1' : '0'
      },
        options.map((opt) => {
          const selected = opt.value === value;
          return h('div', {
            key: opt.value,
            className: 'dsh-sg-nselect-opt',
            'data-selected': selected ? '1' : '0',
            onClick: () => {
              onChange(opt.value);
              setOpen(false);
            }
          },
            h('span', null, opt.label),
            selected ? h('span', { className: 'dsh-sg-nselect-check' }, '✓') : null
          );
        })
      ) : null
    );
  }

  function PillSwitch({ enabled, disabled, label, onToggle }) {
    return h('button', {
      type: 'button',
      role: 'switch',
      className: 'dsh-sg-switch',
      'aria-checked': enabled ? 'true' : 'false',
      'aria-label': label || (enabled ? '已开启' : '已关闭'),
      disabled: Boolean(disabled),
      onClick: () => { if (!disabled) onToggle(!enabled); }
    }, h('span', { className: 'dsh-sg-switch-thumb' }));
  }

  return function AzureModelManager({ onSwitchToNative }) {
    const [providers, setProviders] = React.useState([]);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState('');
    const [toast, setToast] = React.useState('');
    const [editing, setEditing] = React.useState(null);
    const [discovering, setDiscovering] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [candidates, setCandidates] = React.useState(null);
    const [candidateQuery, setCandidateQuery] = React.useState('');
    const [candidateSort, setCandidateSort] = React.useState('az');
    const [selectedIds, setSelectedIds] = React.useState(new Set());
    const [manualModelId, setManualModelId] = React.useState('');
    const [confirmDeleteId, setConfirmDeleteId] = React.useState('');
    const [batchIdentifying, setBatchIdentifying] = React.useState(false);
    const [expandedModelIds, setExpandedModelIds] = React.useState(() => new Set());

    const toggleModelExpanded = (id) => {
      setExpandedModelIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    };

    const setModelExpanded = (id, open) => {
      setExpandedModelIds((prev) => {
        const next = new Set(prev);
        if (open) next.add(id);
        else next.delete(id);
        return next;
      });
    };

    React.useEffect(() => {
      ensureManagerStyles();
    }, []);

    const loadProviders = React.useCallback(async () => {
      setLoading(true);
      setError('');
      try {
        const res = await fetch(`${API_BASE}/models/providers`);
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '加载失败');
        setProviders(Array.isArray(json.providers) ? json.providers : []);
      } catch (err) {
        setError(err?.message || String(err));
      } finally {
        setLoading(false);
      }
    }, []);

    React.useEffect(() => {
      loadProviders();
    }, [loadProviders]);

    const showFloatingNotice = (kind, msg) => {
      if (!msg || typeof document === 'undefined' || !document.body) return;
      ensureManagerStyles();
      const prev = document.getElementById('dsh-ag-mm-float-toast');
      if (prev) prev.remove();
      const box = document.createElement('div');
      box.id = 'dsh-ag-mm-float-toast';
      box.className = `dsh-ag-mm-float-toast ${kind === 'err' ? 'err' : 'ok'}`;
      const icon = document.createElement('span');
      icon.textContent = kind === 'err' ? '⚠️' : '✨';
      const textEl = document.createElement('span');
      textEl.textContent = msg;
      textEl.style.wordBreak = 'break-word';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'dsh-ag-mm-inline-close';
      closeBtn.textContent = '✕';
      let timer = null;
      const dismiss = () => {
        if (timer) clearTimeout(timer);
        box.remove();
      };
      closeBtn.onclick = dismiss;
      box.appendChild(icon);
      box.appendChild(textEl);
      box.appendChild(closeBtn);
      const duration = kind === 'err' ? 7500 : 4200;
      box.onmouseenter = () => { if (timer) clearTimeout(timer); };
      box.onmouseleave = () => { timer = setTimeout(dismiss, 3500); };
      document.body.appendChild(box);
      timer = setTimeout(dismiss, duration);
    };

    const reportError = (msg) => {
      const text = String(msg || '').trim();
      setError(text);
      if (text) showFloatingNotice('err', text);
    };

    const flashToast = (msg) => {
      setToast(msg);
      showFloatingNotice('ok', msg);
      setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 3500);
    };

    const startCreate = () => {
      setError('');
      setCandidates(null);
      setExpandedModelIds(new Set());
      setEditing({
        isNew: true,
        id: '',
        idTouched: false,
        displayName: '',
        api: 'openai-completions',
        baseURL: '',
        apiKeyEnv: '',
        apiKey: '',
        reasoning: '',
        hasKey: false,
        models: []
      });
    };

    const startEdit = (p) => {
      setError('');
      setCandidates(null);
      setExpandedModelIds(new Set());
      const initReasoning = NON_OFF_EFFORT_LEVELS.includes(String(p.reasoning || '').toLowerCase())
        ? String(p.reasoning).toLowerCase()
        : '';
      setEditing({
        isNew: false,
        id: p.id,
        idTouched: true,
        displayName: p.displayName || p.id,
        api: p.api || 'openai-completions',
        baseURL: p.baseURL || '',
        apiKeyEnv: p.apiKeyEnv || `${p.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`,
        apiKey: '',
        reasoning: initReasoning,
        hasKey: Boolean(p.hasKey),
        models: (p.models || []).map((m) => ({
          id: m.id,
          name: m.name || m.id,
          contextWindow: Number(m.contextWindow) || 128000,
          maxTokens: Number(m.maxTokens) || 16384,
          supportsImage: Array.isArray(m.input) && m.input.includes('image'),
          reasoningEnabled: Boolean(m.reasoningEfforts && m.reasoningEfforts !== false && Object.keys(m.reasoningEfforts).length > 0),
          effortRows: effortEntriesFromModel(m),
          autoDetected: Boolean(m.autoDetected),
          locked: Boolean(m.locked),
          detectedReason: m.detectedReason || (m.locked ? '自动识别' : '已有配置')
        }))
      });
    };

    const handleDiscover = async () => {
      if (!editing) return;
      setDiscovering(true);
      setError('');
      try {
        const res = await fetch(`${API_BASE}/models/discover`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            baseURL: editing.baseURL,
            api: editing.api,
            apiKey: editing.apiKey,
            apiKeyEnv: editing.apiKeyEnv
          })
        });
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '读取上游模型失败');
        const existingSet = new Set(editing.models.map((m) => m.id));
        const initSel = new Set();
        for (const m of json.models || []) {
          if (existingSet.has(m.id)) initSel.add(m.id);
        }
        setSelectedIds(initSel);
        setCandidateQuery('');
        setCandidates(json.models || []);
        flashToast(`成功从上游读取 ${(json.models || []).length} 个模型，已自动识别图片与思考档位`);
      } catch (err) {
        setError(err?.message || String(err));
      } finally {
        setDiscovering(false);
      }
    };

    const applyInferredToRow = (inf) => ({
      id: inf.id,
      name: inf.name || inf.id,
      contextWindow: Number(inf.contextWindow) || 128000,
      maxTokens: Number(inf.maxTokens) || 16384,
      supportsImage: Array.isArray(inf.input) && inf.input.includes('image'),
      reasoningEnabled: Boolean(inf.reasoningEfforts && inf.reasoningEfforts !== false && Object.keys(inf.reasoningEfforts).length > 0),
      effortRows: effortEntriesFromModel(inf),
      defaultReasoning: inf.defaultReasoning || '',
      autoDetected: true,
      locked: true,
      metaWarning: inf.metaWarning || '',
      detectedReason: inf.detectedReason || '自动识别'
    });

    const handleImportSelected = () => {
      if (!editing || !candidates) return;
      const chosen = candidates.filter((c) => selectedIds.has(c.id));
      if (chosen.length === 0) {
        setError('请至少勾选 1 个上游模型');
        return;
      }
      const existingMap = new Map(editing.models.map((m) => [m.id, m]));
      const merged = [...editing.models];
      let addedCount = 0;
      for (const inf of chosen) {
        if (!existingMap.has(inf.id)) {
          merged.push(applyInferredToRow(inf));
          addedCount++;
        }
      }
      const nextReasoning = isReasoningSupportedByAllRows(editing.reasoning, merged, editing.api)
        ? editing.reasoning
        : pickDefaultReasoningFromRows(merged, editing.api);
      setEditing({ ...editing, models: merged, reasoning: nextReasoning });
      setCandidates(null);
      flashToast(`已导入 ${addedCount} 个模型并自动锁定识别信息（可随时点击「手动更改信息」解锁）`);
    };

    const handleAddManualModel = async () => {
      if (!editing) return;
      const id = manualModelId.trim();
      if (!id) return;
      if (editing.models.some((m) => m.id === id)) {
        setError(`模型 ${id} 已在列表中`);
        return;
      }
      setError('');
      try {
        const res = await fetch(`${API_BASE}/models/infer`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modelId: id, api: editing.api })
        });
        const json = await res.json();
        const inf = json?.models?.[0];
        if (inf) {
          const nextModels = [...editing.models, applyInferredToRow(inf)];
          const nextReasoning = isReasoningSupportedByAllRows(editing.reasoning, nextModels, editing.api)
            ? editing.reasoning
            : pickDefaultReasoningFromRows(nextModels, editing.api);
          setEditing({ ...editing, models: nextModels, reasoning: nextReasoning });
          setManualModelId('');
          flashToast(`已自动识别并添加模型 ${id}`);
        }
      } catch (err) {
        setError(err?.message || String(err));
      }
    };

    const handleCheckStaleModels = async () => {
      if (!editing || !Array.isArray(editing.models) || editing.models.length === 0) return;
      if (!editing.baseURL.trim()) {
        reportError('请先填写有效的 API 地址 (Base URL) 再检测失效模型');
        return;
      }
      setReInferBusyKey('all:stale');
      setError('');
      try {
        const res = await fetch(`${API_BASE}/models/discover`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            baseURL: editing.baseURL,
            api: editing.api,
            apiKey: editing.apiKey,
            apiKeyEnv: editing.apiKeyEnv
          })
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) throw new Error(json?.error || `读取上游模型失败 (${res.status})`);
        const upstreamIds = new Set((json.models || []).map((x) => String(x?.id || '').trim()).filter(Boolean));
        const ep = json.endpoint || editing.baseURL;
        let staleCount = 0;
        const nextModels = editing.models.map((m) => {
          const exists = upstreamIds.has(String(m.id || '').trim());
          if (!exists) {
            staleCount += 1;
            return {
              ...m,
              staleStatus: 'missing',
              inlineNotice: { kind: 'err', text: `上游模型列表 (${ep}) 中已找不到该模型` }
            };
          }
          return {
            ...m,
            staleStatus: 'ok',
            inlineNotice: m.staleStatus === 'missing' ? null : m.inlineNotice
          };
        });
        setEditing({ ...editing, models: nextModels });
        if (staleCount > 0) {
          reportError(`检测完成：发现 ${staleCount} 个上游失效模型（已在对应卡片标红，可点击「一键清理失效」移除）`);
        } else {
          flashToast(`检测完成：全部 ${nextModels.length} 个模型均在上游列表中有效 ✨`);
        }
      } catch (err) {
        reportError(err?.message || String(err));
      } finally {
        setReInferBusyKey('');
      }
    };

    const handleRemoveStaleModels = () => {
      if (!editing) return;
      const staleCount = editing.models.filter((m) => m.staleStatus === 'missing').length;
      if (staleCount === 0) return;
      const kept = editing.models.filter((m) => m.staleStatus !== 'missing');
      setEditing({ ...editing, models: kept });
      setError('');
      flashToast(`已从列表移除 ${staleCount} 个失效模型（点击「保存并热生效」后落盘）`);
    };

    const handleReInferAllEditing = async () => {
      if (!editing || !Array.isArray(editing.models) || editing.models.length === 0) return;
      setReInferBusyKey('all:catalog');
      setError('');
      try {
        const ids = editing.models.map((m) => m.id);
        const res = await fetch(`${API_BASE}/models/infer`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modelIds: ids, api: editing.api, source: 'catalog' })
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) throw new Error(json?.error || `批量识别失败 (${res.status})`);
        const infMap = new Map((json.models || []).map((x) => [x.id, x]));
        const nextModels = editing.models.map((m) => {
          const inf = infMap.get(m.id);
          return inf ? applyInferredToRow({ ...inf, name: m.name || inf.name }) : m;
        });
        const nextReasoning = isReasoningSupportedByAllRows(editing.reasoning, nextModels, editing.api)
          ? editing.reasoning
          : pickDefaultReasoningFromRows(nextModels, editing.api);
        setEditing({ ...editing, models: nextModels, reasoning: nextReasoning });
        flashToast(`已用苍蓝模型库一键更新全部 ${nextModels.length} 个模型${nextReasoning ? `（默认推理：${nextReasoning}）` : ''} ✨`);
      } catch (err) {
        setError(err?.message || String(err));
      } finally {
        setReInferBusyKey('');
      }
    };

    const handleReidentifyAllProviders = async () => {
      setBatchIdentifying(true);
      setError('');
      try {
        const res = await fetch(`${API_BASE}/models/reidentify-all`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) throw new Error(json?.error || `批量识别失败 (${res.status})`);
        await loadProviders();
        flashToast(`已用苍蓝模型库一键识别更新 ${json.updatedProviders || 0} 个供应商共 ${json.updatedModels || 0} 个模型并热生效 ✨`);
      } catch (err) {
        setError(err?.message || String(err));
      } finally {
        setBatchIdentifying(false);
      }
    };

    const [reInferBusyKey, setReInferBusyKey] = React.useState('');

    const applyUpstreamOnlyToRow = (prev, inf) => {
      const next = { ...prev };
      if (inf.name) next.name = inf.name;
      if (Number.isFinite(Number(inf.contextWindow)) && Number(inf.contextWindow) >= 1024) {
        next.contextWindow = Number(inf.contextWindow);
      }
      if (Number.isFinite(Number(inf.maxTokens)) && Number(inf.maxTokens) >= 256) {
        next.maxTokens = Number(inf.maxTokens);
      }
      if (Array.isArray(inf.input)) {
        next.supportsImage = inf.input.includes('image');
      }
      if (inf.reasoningEfforts !== undefined) {
        const hasEfforts = Boolean(inf.reasoningEfforts && inf.reasoningEfforts !== false && Object.keys(inf.reasoningEfforts).length > 0);
        next.reasoningEnabled = hasEfforts;
        next.effortRows = effortEntriesFromModel({ reasoningEfforts: inf.reasoningEfforts });
      }
      if (inf.defaultReasoning) next.defaultReasoning = inf.defaultReasoning;
      next.autoDetected = true;
      next.locked = true;
      next.metaWarning = inf.metaWarning || '';
      next.detectedReason = inf.detectedReason || '仅上游实读';
      return next;
    };

    const handleReInferModel = async (idx, source = 'catalog') => {
      if (!editing) return;
      const target = editing.models[idx];
      if (!target) return;
      const busyKey = `${idx}:${source}`;
      setReInferBusyKey(busyKey);
      setError('');
      try {
        const payload = {
          modelId: target.id,
          api: editing.api,
          source
        };
        if (source === 'upstream') {
          payload.baseURL = editing.baseURL;
          payload.apiKey = editing.apiKey;
          payload.apiKeyEnv = editing.apiKeyEnv;
        }
        const res = await fetch(`${API_BASE}/models/infer`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) {
          throw new Error(json?.error || `读取失败 (${res.status})`);
        }
        const inf = json?.models?.[0];
        if (inf) {
          const nextRow = source === 'upstream'
            ? applyUpstreamOnlyToRow(target, inf)
            : applyInferredToRow(inf);
          nextRow.inlineNotice = null;
          const nextModels = editing.models.map((m, i) => (i === idx ? nextRow : m));
          setEditing({ ...editing, models: nextModels });
          if (source === 'upstream') {
            const fields = Array.isArray(inf.upstreamFields) && inf.upstreamFields.length > 0
              ? inf.upstreamFields.join('/')
              : '未返回扩展字段，保留原值';
            flashToast(`已仅从上游实读 ${target.id}（${fields}）`);
          } else {
            const matched = inf.matchedModel || inf.detectedReason || '默认规则';
            flashToast(`已按模型库匹配 ${target.id} → 匹配模型：${matched}`);
          }
        }
      } catch (err) {
        const errText = err?.message || String(err);
        reportError(errText);
        updateModelAt(idx, { inlineNotice: { kind: 'err', text: errText } });
      } finally {
        setReInferBusyKey('');
      }
    };

    const updateModelAt = (idx, patch) => {
      if (!editing) return;
      setEditing({
        ...editing,
        models: editing.models.map((m, i) => (i === idx ? { ...m, ...patch } : m))
      });
    };

    const removeModelAt = (idx) => {
      if (!editing) return;
      setEditing({
        ...editing,
        models: editing.models.filter((_, i) => i !== idx)
      });
    };

    const handleSave = async () => {
      if (!editing) return;
      setSaving(true);
      setError('');
      try {
        const finalId = (editing.id || slugifyId(editing.displayName)).trim().toLowerCase();
        const finalEnv = (editing.apiKeyEnv || `${finalId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`).trim();
        const payload = {
          id: finalId,
          displayName: editing.displayName.trim() || finalId,
          api: editing.api,
          baseURL: editing.baseURL.trim(),
          apiKeyEnv: finalEnv,
          apiKey: editing.apiKey.trim(),
          reasoning: NON_OFF_EFFORT_LEVELS.includes(String(editing.reasoning || '').toLowerCase())
            ? String(editing.reasoning).toLowerCase()
            : '',
          models: editing.models.map((m) => ({
            id: m.id,
            name: m.name || m.id,
            contextWindow: Number(m.contextWindow) || 128000,
            maxTokens: Number(m.maxTokens) || 16384,
            input: m.supportsImage ? ['text', 'image'] : ['text'],
            reasoningEfforts: entriesToReasoningEfforts(m.reasoningEnabled, m.effortRows, editing.api),
            locked: Boolean(m.locked),
            autoDetected: Boolean(m.autoDetected),
            detectedReason: m.detectedReason || ''
          }))
        };
        const res = await fetch(`${API_BASE}/models/save-provider`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '保存失败');
        setEditing(null);
        setCandidates(null);
        await loadProviders();
        flashToast(`已保存供应商「${payload.displayName}」并热生效 ✨`);
      } catch (err) {
        setError(err?.message || String(err));
      } finally {
        setSaving(false);
      }
    };

    const handleDeleteProvider = async (id) => {
      setError('');
      try {
        const res = await fetch(`${API_BASE}/models/delete-provider`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id })
        });
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '删除失败');
        setConfirmDeleteId('');
        await loadProviders();
        flashToast(`已删除供应商 ${id}`);
      } catch (err) {
        setError(err?.message || String(err));
      }
    };

    const allowedLevels = editing?.api === 'google-generative-ai' ? GEMINI_EFFORT_LEVELS : ALL_EFFORT_LEVELS;
    const effortOptions = allowedLevels.map((lv) => ({ value: lv, label: lv }));
    const allowedDefaultReasoningLevels = editing?.api === 'google-generative-ai' ? GEMINI_EFFORT_LEVELS : NON_OFF_EFFORT_LEVELS;
    const defaultReasoningOptions = [
      { value: '', label: '不强制（遵循上游默认，不给 off）' },
      ...allowedDefaultReasoningLevels.map((lv) => ({ value: lv, label: lv }))
    ];

    // --- Render Editor View ---
    if (editing) {
      const filteredCandidates = (candidates || [])
        .filter((c) => {
          if (!candidateQuery.trim()) return true;
          const q = candidateQuery.trim().toLowerCase();
          return c.id.toLowerCase().includes(q) || (c.name || '').toLowerCase().includes(q);
        })
        .slice()
        .sort((a, b) => {
          if (candidateSort === 'upstream') return 0;
          const keyA = String(a.name || a.id || '');
          const keyB = String(b.name || b.id || '');
          const cmpAz = keyA.localeCompare(keyB, undefined, { sensitivity: 'base', numeric: true });
          if (candidateSort === 'za') return -cmpAz;
          if (candidateSort === 'ctx_desc') {
            const diff = (Number(b.contextWindow) || 0) - (Number(a.contextWindow) || 0);
            return diff !== 0 ? diff : cmpAz;
          }
          if (candidateSort === 'selected_first') {
            const selA = selectedIds.has(a.id) ? 1 : 0;
            const selB = selectedIds.has(b.id) ? 1 : 0;
            if (selA !== selB) return selB - selA;
            return cmpAz;
          }
          return cmpAz;
        });

      return h('div', { className: 'dsh-ag-mm-wrap' },
        h('div', { className: 'dsh-ag-mm-header' },
          h('div', { className: 'dsh-ag-mm-title' },
            editing.isNew ? '✨ 添加自定义模型供应商' : `✨ 编辑供应商：${editing.displayName || editing.id}`,
            h('span', { className: 'dsh-ag-mm-badge' }, '苍蓝智能识别')
          ),
          h('div', { style: { display: 'flex', gap: '8px' } },
            h('button', { type: 'button', className: 'dsh-sg-btn', onClick: () => { setEditing(null); setCandidates(null); } }, '← 返回列表'),
            h('button', { type: 'button', className: 'dsh-sg-btn dsh-sg-btn-primary', disabled: saving, onClick: handleSave }, saving ? '保存中...' : '💾 保存并热生效')
          )
        ),
        error ? h('div', { className: 'dsh-ag-mm-notice err' }, error) : null,
        toast ? h('div', { className: 'dsh-ag-mm-notice ok' }, toast) : null,

        h('div', { className: 'dsh-sg-card' },
          h('div', { className: 'dsh-ag-mm-grid' },
            h('div', { className: 'dsh-ag-mm-field' },
              h('label', null, '供应商显示名称'),
              h('input', {
                className: 'dsh-ag-mm-input',
                placeholder: '例如：我的中转站 / OpenRouter',
                value: editing.displayName,
                onChange: (e) => {
                  const val = e.target.value;
                  const next = { ...editing, displayName: val };
                  if (editing.isNew && !editing.idTouched) {
                    const slug = slugifyId(val);
                    next.id = slug;
                    next.apiKeyEnv = `${slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
                  }
                  setEditing(next);
                }
              })
            ),
            h('div', { className: 'dsh-ag-mm-field' },
              h('label', null, '协议类型'),
              h(GlassSelect, {
                value: editing.api,
                options: PROTOCOLS,
                disabled: false,
                onChange: (val) => setEditing({ ...editing, api: val })
              })
            ),
            h('div', { className: 'dsh-ag-mm-field' },
              h('label', null, 'API 地址 (Base URL)'),
              h('input', {
                className: 'dsh-ag-mm-input',
                placeholder: 'https://api.example.com/v1',
                value: editing.baseURL,
                onChange: (e) => setEditing({ ...editing, baseURL: e.target.value })
              })
            ),
            h('div', { className: 'dsh-ag-mm-field' },
              h('label', null, editing.hasKey ? 'API 密钥（留空则沿用已保存密钥）' : 'API 密钥'),
              h('input', {
                className: 'dsh-ag-mm-input',
                type: 'password',
                placeholder: editing.hasKey ? '已安全保存，如需更换请粘贴新密钥' : 'sk-...',
                value: editing.apiKey,
                onChange: (e) => setEditing({ ...editing, apiKey: e.target.value })
              })
            ),
            h('div', { className: 'dsh-ag-mm-field' },
              h('label', null, '供应商 ID（小写字母/数字/连字符）'),
              h('input', {
                className: 'dsh-ag-mm-input',
                disabled: !editing.isNew,
                placeholder: 'my-provider',
                value: editing.id,
                onChange: (e) => setEditing({ ...editing, id: e.target.value, idTouched: true })
              })
            ),
            h('div', { className: 'dsh-ag-mm-field' },
              h('label', null, '凭据引用名 (apiKeyEnv)'),
              h('input', {
                className: 'dsh-ag-mm-input',
                placeholder: 'MY_PROVIDER_API_KEY',
                value: editing.apiKeyEnv,
                onChange: (e) => setEditing({ ...editing, apiKeyEnv: e.target.value })
              })
            ),
            h('div', { className: 'dsh-ag-mm-field' },
              h('label', null, '默认推理档位（不含 off）'),
              h(GlassSelect, {
                value: allowedDefaultReasoningLevels.includes(editing.reasoning) ? editing.reasoning : '',
                options: defaultReasoningOptions,
                disabled: false,
                onChange: (val) => setEditing({ ...editing, reasoning: val })
              })
            )
          ),
          h('div', { className: 'dsh-ag-mm-row' },
            h('button', {
              type: 'button',
              className: 'dsh-sg-btn dsh-sg-btn-primary',
              disabled: discovering || !editing.baseURL.trim(),
              onClick: handleDiscover
            }, discovering ? '⏳ 正在读取并识别上游模型...' : '🔍 读取上游模型并自动识别'),
            h('div', { style: { display: 'flex', gap: '6px', flex: '1', maxWidth: '360px' } },
              h('input', {
                className: 'dsh-ag-mm-input',
                placeholder: '或手动输入模型 ID（回车自动识别）',
                value: manualModelId,
                onChange: (e) => setManualModelId(e.target.value),
                onKeyDown: (e) => { if (e.key === 'Enter') handleAddManualModel(); }
              }),
              h('button', { type: 'button', className: 'dsh-sg-btn', onClick: handleAddManualModel }, '+ 添加')
            )
          ),

          // Upstream candidate picker
          candidates ? h('div', { className: 'dsh-ag-mm-picker' },
            h('div', { className: 'dsh-ag-mm-row' },
              h('strong', null, `上游模型列表（共 ${candidates.length} 个，已勾选 ${selectedIds.size} 个）`),
              h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                h('button', {
                  type: 'button',
                  className: 'dsh-sg-btn',
                  onClick: () => setSelectedIds(new Set(filteredCandidates.map((c) => c.id)))
                }, '全选当前'),
                h('button', {
                  type: 'button',
                  className: 'dsh-sg-btn',
                  onClick: () => setSelectedIds(new Set())
                }, '清空'),
                h('button', { type: 'button', className: 'dsh-sg-btn dsh-sg-btn-primary', onClick: handleImportSelected }, '✓ 导入已选模型'),
                h('button', { type: 'button', className: 'dsh-sg-btn', onClick: () => setCandidates(null) }, '收起')
              )
            ),
            h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '8px', flexWrap: 'wrap' } },
              h('input', {
                className: 'dsh-ag-mm-input',
                style: { flex: '1', minWidth: '180px' },
                placeholder: '搜索模型名 / ID...',
                value: candidateQuery,
                onChange: (e) => setCandidateQuery(e.target.value)
              }),
              h('div', { style: { width: '168px', flexShrink: 0 } },
                h(GlassSelect, {
                  value: candidateSort,
                  options: CANDIDATE_SORT_OPTIONS,
                  disabled: false,
                  onChange: (val) => setCandidateSort(val)
                })
              )
            ),
            h('div', { className: 'dsh-ag-mm-picker-list' },
              filteredCandidates.map((c) => {
                const checked = selectedIds.has(c.id);
                const imgOk = Array.isArray(c.input) && c.input.includes('image');
                return h('div', {
                  key: c.id,
                  className: 'dsh-ag-mm-picker-item',
                  'data-checked': checked ? '1' : '0',
                  onClick: () => {
                    const next = new Set(selectedIds);
                    if (next.has(c.id)) next.delete(c.id);
                    else next.add(c.id);
                    setSelectedIds(next);
                  }
                },
                  h('div', { className: 'dsh-ag-mm-picker-top' },
                    h('span', { className: 'dsh-ag-mm-checkbox', 'data-checked': checked ? '1' : '0' }, checked ? '✓' : ''),
                    h('div', { className: 'dsh-ag-mm-picker-titles' },
                      h('span', { className: 'dsh-ag-mm-picker-name' }, c.name || c.id),
                      h('span', { className: 'dsh-ag-mm-picker-id' }, `ID: ${c.id}`)
                    )
                  ),
                  h('div', { className: 'dsh-ag-mm-picker-tags' },
                    h('span', { className: 'dsh-ag-mm-badge' }, fmtK(c.contextWindow)),
                    h('span', { className: 'dsh-ag-mm-badge' }, imgOk ? '🖼️ 文本+图片' : '📝 纯文本'),
                    h('span', { className: 'dsh-ag-mm-badge' }, summarizeEfforts(c.reasoningEfforts)),
                    c.metaBadge
                      ? h('span', {
                          className: `dsh-ag-mm-badge${c.metaStatus === 'full' ? ' lock' : ''}`,
                          title: c.metaStatus === 'full'
                            ? '全部能力字段均直接读取自上游 /models 接口'
                            : '上游 /models 仅返回模型 ID，已由苍蓝内置模型库自动推断'
                        }, c.metaStatus === 'full' ? `✓ ${c.metaBadge}` : `✨ ${c.metaBadge}`)
                      : null,
                    c.metaWarning
                      ? h('span', {
                          className: 'dsh-ag-mm-badge unlock',
                          title: `该模型在上游 /models 响应中未提供完整字段：${c.metaWarning}，缺失项已由内置规则兜底`
                        }, `⚠️ ${c.metaWarning}`)
                      : null
                  )
                );
              })
            )
          ) : null
        ),

        // Configured Models List
        h('div', { className: 'dsh-ag-mm-row', style: { marginTop: '14px' } },
          h('div', { style: { fontWeight: 600, fontSize: '14px' } },
            `已配置模型（${editing.models.length}）`
          ),
          editing.models.length > 0
            ? (() => {
                const staleCount = editing.models.filter((m) => m.staleStatus === 'missing').length;
                const allExpanded = editing.models.every((m) => expandedModelIds.has(m.id));
                return h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
                  h('button', {
                    type: 'button',
                    className: 'dsh-sg-btn',
                    title: allExpanded ? '将全部模型卡片合上为紧凑视图' : '将全部模型卡片展开查看详细参数',
                    onClick: () => {
                      if (allExpanded) setExpandedModelIds(new Set());
                      else setExpandedModelIds(new Set(editing.models.map((m) => m.id)));
                    }
                  }, allExpanded ? '📁 合上全部卡片' : '📂 展开全部卡片'),
                  h('button', {
                    type: 'button',
                    className: 'dsh-sg-btn',
                    disabled: Boolean(reInferBusyKey) || !editing.baseURL.trim(),
                    title: '请求当前供应商上游 /models 接口，逐一核对已配置模型是否仍在列表中',
                    onClick: handleCheckStaleModels
                  }, reInferBusyKey === 'all:stale' ? '⏳ 正在检测失效模型...' : '🩺 检测失效模型'),
                  staleCount > 0
                    ? h('button', {
                        type: 'button',
                        className: 'dsh-sg-btn dsh-sg-btn-danger',
                        disabled: Boolean(reInferBusyKey),
                        title: '将已标红的上游失效模型一次性从当前列表移除',
                        onClick: handleRemoveStaleModels
                      }, `🗑️ 一键清理失效 (${staleCount})`)
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'dsh-sg-btn dsh-sg-btn-primary',
                    disabled: Boolean(reInferBusyKey),
                    title: '一次性用苍蓝琉璃最新模型库重新识别当前供应商下全部模型，并自动校准非 off 默认推理档位',
                    onClick: handleReInferAllEditing
                  }, reInferBusyKey === 'all:catalog' ? '⏳ 正在批量识别全部模型...' : '✨ 一键苍蓝识别全部模型')
                );
              })()
            : null
        ),
        editing.models.length === 0
          ? h('div', { className: 'dsh-sg-card', style: { color: '#94a3b8', marginTop: '8px' } },
              '暂无模型。填好 API 地址和密钥后，点上方「🔍 读取上游模型并自动识别」勾选导入，或直接输入模型 ID 添加。'
            )
          : editing.models.map((m, idx) => {
              const isLocked = Boolean(m.locked);
              const isStale = m.staleStatus === 'missing';
              const isExpanded = expandedModelIds.has(m.id);
              const effortSummary = m.reasoningEnabled && Array.isArray(m.effortRows) && m.effortRows.length > 0
                ? `🧠 ${m.effortRows.map((r) => r.level).join('/')}`
                : '无思考';
              return h('div', {
                key: m.id,
                className: `dsh-ag-mm-model-card dsh-sg-subcard${isLocked ? ' is-locked' : ''}${isStale ? ' is-stale' : ''}${isExpanded ? '' : ' is-collapsed'}`
              },
                h('div', {
                  className: 'dsh-ag-mm-row dsh-ag-mm-model-head',
                  style: { marginBottom: isExpanded || (m.inlineNotice && m.inlineNotice.text) ? '10px' : '0' },
                  onClick: () => toggleModelExpanded(m.id),
                  title: isExpanded ? '点击合上此模型卡片' : '点击展开查看与编辑详细参数'
                },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap', minWidth: 0, flex: '1' } },
                    h('span', { className: 'dsh-ag-mm-caret', 'data-open': isExpanded ? '1' : '0' }, '▸'),
                    h('strong', { style: { fontSize: '13.5px' } }, m.id),
                    !isExpanded && m.name && m.name !== m.id
                      ? h('span', { style: { fontSize: '12px', color: 'var(--dsh-ag-mm-muted)' } }, `(${m.name})`)
                      : null,
                    isStale
                      ? h('span', { className: 'dsh-ag-mm-badge err' }, '⚠️ 上游已失效')
                      : null,
                    !isExpanded
                      ? h('span', { className: 'dsh-ag-mm-summary-chips' },
                          h('span', { className: 'dsh-ag-mm-badge' }, fmtK(m.contextWindow)),
                          h('span', { className: 'dsh-ag-mm-badge' }, m.supportsImage ? '🖼️ 图文' : '📝 纯文'),
                          h('span', { className: 'dsh-ag-mm-badge' }, effortSummary),
                          isLocked
                            ? h('span', { className: 'dsh-ag-mm-badge lock' }, '🔒 已锁定')
                            : h('span', { className: 'dsh-ag-mm-badge unlock' }, '🔓 编辑中')
                        )
                      : (isLocked
                          ? h('span', { className: 'dsh-ag-mm-badge lock' }, `🔒 自动识别已锁定 · ${m.detectedReason || ''}`)
                          : h('span', { className: 'dsh-ag-mm-badge unlock' }, '🔓 手动编辑模式')),
                    m.metaWarning
                      ? h('span', { className: 'dsh-ag-mm-badge unlock', title: '上游未返回该部分字段，当前值为内置规则兜底，如需调整可点「手动更改信息」解锁' }, `⚠️ ${m.metaWarning}`)
                      : null
                  ),
                  h('div', {
                    style: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
                    onClick: (e) => e.stopPropagation()
                  },
                    h('button', {
                      type: 'button',
                      className: 'dsh-sg-btn',
                      onClick: () => {
                        const nextLocked = !isLocked;
                        updateModelAt(idx, { locked: nextLocked });
                        if (!nextLocked && !isExpanded) setModelExpanded(m.id, true);
                      }
                    }, isLocked ? '🔓 手动更改信息' : '🔒 锁定信息'),
                    h('button', {
                      type: 'button',
                      className: 'dsh-sg-btn',
                      disabled: Boolean(reInferBusyKey) || !editing.baseURL.trim(),
                      title: '只从当前上游 /models 接口读取真实元数据（不套用内置模型库默认值，适合本地部署自定义上下文的模型）',
                      onClick: () => handleReInferModel(idx, 'upstream')
                    }, reInferBusyKey === `${idx}:upstream` ? '⏳ 读取上游...' : '📡 仅读上游'),
                    h('button', {
                      type: 'button',
                      className: 'dsh-sg-btn',
                      disabled: Boolean(reInferBusyKey),
                      title: '按内置模型库规则匹配能力参数，并在上方徽章标出实际命中的模型名',
                      onClick: () => handleReInferModel(idx, 'catalog')
                    }, reInferBusyKey === `${idx}:catalog` ? '⏳ 匹配中...' : '📚 匹配模型库'),
                    h('button', {
                      type: 'button',
                      className: 'dsh-sg-btn dsh-sg-btn-danger',
                      onClick: () => removeModelAt(idx)
                    }, '删除')
                  )
                ),

                m.inlineNotice && m.inlineNotice.text
                  ? h('div', {
                      className: `dsh-ag-mm-inline-notice ${m.inlineNotice.kind === 'ok' ? 'ok' : 'err'}`,
                      style: { marginBottom: isExpanded ? '10px' : '0' }
                    },
                      h('span', null, `${m.inlineNotice.kind === 'ok' ? '✨ ' : '⚠️ '}${m.inlineNotice.text}`),
                      h('button', {
                        type: 'button',
                        className: 'dsh-ag-mm-inline-close',
                        title: '关闭提示',
                        onClick: () => updateModelAt(idx, { inlineNotice: null })
                      }, '✕')
                    )
                  : null,

                isExpanded ? h('div', null,
                h('div', { className: 'dsh-ag-mm-grid' },
                  h('div', { className: 'dsh-ag-mm-field' },
                    h('label', null, '显示名称'),
                    h('input', {
                      className: 'dsh-ag-mm-input',
                      disabled: isLocked,
                      value: m.name,
                      onChange: (e) => updateModelAt(idx, { name: e.target.value })
                    })
                  ),
                  h('div', { className: 'dsh-ag-mm-field' },
                    h('label', null, '输入类型'),
                    h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
                      h('div', { className: 'dsh-ag-mm-toggle-chip', 'data-disabled': '1' },
                        h('span', null, '📝 文本'),
                        h(PillSwitch, { enabled: true, disabled: true, label: '文本输入', onToggle: () => {} })
                      ),
                      h('div', { className: 'dsh-ag-mm-toggle-chip', 'data-disabled': isLocked ? '1' : '0' },
                        h('span', null, '🖼️ 图片'),
                        h(PillSwitch, {
                          enabled: Boolean(m.supportsImage),
                          disabled: isLocked,
                          label: '图片输入',
                          onToggle: (v) => updateModelAt(idx, { supportsImage: v })
                        })
                      )
                    )
                  ),
                  h('div', { className: 'dsh-ag-mm-field' },
                    h('label', null, '上下文窗口 (contextWindow)'),
                    h('input', {
                      className: 'dsh-ag-mm-input',
                      type: 'number',
                      disabled: isLocked,
                      value: m.contextWindow,
                      onChange: (e) => updateModelAt(idx, { contextWindow: Number(e.target.value) || 0 })
                    })
                  ),
                  h('div', { className: 'dsh-ag-mm-field' },
                    h('label', null, '最大输出 (maxTokens)'),
                    h('input', {
                      className: 'dsh-ag-mm-input',
                      type: 'number',
                      disabled: isLocked,
                      value: m.maxTokens,
                      onChange: (e) => updateModelAt(idx, { maxTokens: Number(e.target.value) || 0 })
                    })
                  )
                ),

                // Reasoning efforts block
                h('div', { style: { borderTop: '1px solid rgba(148,163,184,0.16)', paddingTop: '10px' } },
                  h('div', { className: 'dsh-ag-mm-row' },
                    h('span', { style: { fontWeight: 600 } }, '推理等级（思考档位）'),
                    h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px' } },
                      h('span', { style: { fontSize: '12px', color: m.reasoningEnabled ? 'var(--dsh-ag-mm-accent-text)' : 'var(--dsh-ag-mm-muted)' } },
                        m.reasoningEnabled ? '已启用' : '已关闭（非思考模型）'
                      ),
                      h(PillSwitch, {
                        enabled: Boolean(m.reasoningEnabled),
                        disabled: isLocked,
                        label: '推理等级',
                        onToggle: (on) => {
                          const rows = m.effortRows && m.effortRows.length > 0
                            ? m.effortRows
                            : [
                                { level: 'low', wire: 'low' },
                                { level: 'medium', wire: 'medium' },
                                { level: 'high', wire: 'high' }
                              ];
                          updateModelAt(idx, { reasoningEnabled: on, effortRows: rows });
                        }
                      })
                    )
                  ),
                  m.reasoningEnabled ? h('div', { style: { marginTop: '8px' } },
                    h('div', { className: 'dsh-ag-mm-effort-row', style: { color: 'var(--dsh-ag-mm-muted)', fontSize: '11px' } },
                      h('span', null, '档位'),
                      h('span', null, 'API 参数值'),
                      h('span', null, '')
                    ),
                    (m.effortRows || []).map((row, rIdx) =>
                      h('div', { key: `${row.level}-${rIdx}`, className: 'dsh-ag-mm-effort-row' },
                        h(GlassSelect, {
                          value: row.level,
                          options: effortOptions,
                          disabled: isLocked,
                          onChange: (lv) => {
                            const nextRows = m.effortRows.map((x, j) =>
                              j === rIdx ? { level: lv, wire: lv === 'off' ? '' : lv } : x
                            );
                            updateModelAt(idx, { effortRows: nextRows });
                          }
                        }),
                        h('input', {
                          className: 'dsh-ag-mm-input',
                          disabled: isLocked || editing.api === 'google-generative-ai',
                          placeholder: row.level === 'off' ? '关闭思考（留空即 null）' : row.level,
                          value: row.wire,
                          onChange: (e) => {
                            const nextRows = m.effortRows.map((x, j) =>
                              j === rIdx ? { ...x, wire: e.target.value } : x
                            );
                            updateModelAt(idx, { effortRows: nextRows });
                          }
                        }),
                        h('button', {
                          type: 'button',
                          className: 'dsh-sg-btn dsh-sg-btn-danger',
                          style: { padding: '5px 0', width: '34px', justifyContent: 'center' },
                          disabled: isLocked,
                          onClick: () => {
                            const nextRows = m.effortRows.filter((_, j) => j !== rIdx);
                            updateModelAt(idx, { effortRows: nextRows });
                          }
                        }, '×')
                      )
                    ),
                    !isLocked ? h('button', {
                      type: 'button',
                      className: 'dsh-sg-btn',
                      style: { marginTop: '8px' },
                      onClick: () => {
                        const used = new Set((m.effortRows || []).map((x) => x.level));
                        const preferredOrder = editing.api === 'google-generative-ai' ? GEMINI_EFFORT_LEVELS : ADD_EFFORT_ORDER;
                        const nextLv = preferredOrder.find((lv) => allowedLevels.includes(lv) && !used.has(lv));
                        if (!nextLv) return;
                        updateModelAt(idx, {
                          effortRows: [...(m.effortRows || []), { level: nextLv, wire: nextLv === 'off' ? '' : nextLv }]
                        });
                      }
                    }, '+ 添加档位') : null
                  ) : null
                )
                ) : null
              );
            })
      );
    }

    // --- Render Provider List View ---
    return h('div', { className: 'dsh-ag-mm-wrap' },
      h('div', { className: 'dsh-ag-mm-header' },
        h('div', { className: 'dsh-ag-mm-title' },
          '✨ 模型与 API 管理',
          h('span', { className: 'dsh-ag-mm-badge' }, '苍蓝琉璃接管增强')
        ),
        h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          providers.length > 0
            ? h('button', {
                type: 'button',
                className: 'dsh-sg-btn',
                disabled: batchIdentifying || loading,
                title: '一次性用苍蓝琉璃最新模型库识别并更新所有供应商的全部模型参数与默认推理档位，自动保存热生效',
                onClick: handleReidentifyAllProviders
              }, batchIdentifying ? '⏳ 正在一键识别全部...' : '✨ 一键苍蓝识别全部模型')
            : null,
          h('button', { type: 'button', className: 'dsh-sg-btn dsh-sg-btn-primary', onClick: startCreate }, '+ 添加自定义供应商'),
          h('button', { type: 'button', className: 'dsh-sg-btn', onClick: loadProviders }, '↻ 刷新'),
          onSwitchToNative
            ? h('button', { type: 'button', className: 'dsh-sg-btn', onClick: onSwitchToNative }, '切换官方原版界面')
            : null
        )
      ),
      h('div', { style: { color: '#94a3b8', fontSize: '12px', marginBottom: '12px' } },
        '填入 API 地址与密钥读取上游模型后，自动精准识别图片支持、上下文窗口与各模型专属思考档位并默认锁定防误改；需要微调时点击「手动更改信息」即可解锁。DeepSeek 官方账号请点右上角「切换官方原版界面」。'
      ),
      error ? h('div', { className: 'dsh-ag-mm-notice err' }, error) : null,
      toast ? h('div', { className: 'dsh-ag-mm-notice ok' }, toast) : null,
      loading
        ? h('div', { className: 'dsh-sg-card', style: { color: '#94a3b8' } }, '正在读取自定义供应商列表...')
        : providers.length === 0
          ? h('div', { className: 'dsh-sg-card', style: { color: '#94a3b8' } }, '当前还没有自定义供应商，点击右上角「+ 添加自定义供应商」即可开始。')
          : providers.map((p) =>
              h('div', { key: p.id, className: 'dsh-sg-card dsh-sg-subcard' },
                h('div', { className: 'dsh-ag-mm-row' },
                  h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                      h('strong', { style: { fontSize: '14px' } }, p.displayName || p.id),
                      h('span', { className: 'dsh-ag-mm-badge' }, p.api),
                      h('span', { className: 'dsh-ag-mm-badge' }, `${(p.models || []).length} 个模型`),
                      p.reasoning
                        ? h('span', { className: 'dsh-ag-mm-badge lock' }, `🧠 默认推理: ${p.reasoning}`)
                        : null,
                      p.hasKey
                        ? h('span', { style: { color: '#34d399', fontSize: '11px', fontWeight: 600 } }, p.maskedKey ? `● 密钥已配置 (${p.maskedKey})` : '● 密钥已配置')
                        : h('span', { style: { color: '#fbbf24', fontSize: '11px', fontWeight: 600 } }, '○ 未配置密钥')
                    ),
                    h('div', { style: { fontSize: '11.5px', color: '#94a3b8', wordBreak: 'break-all' } }, p.baseURL || '未设置 Base URL')
                  ),
                  h('div', { style: { display: 'flex', gap: '8px', flexShrink: 0 } },
                    h('button', { type: 'button', className: 'dsh-sg-btn', onClick: () => startEdit(p) }, '编辑'),
                    confirmDeleteId === p.id
                      ? h(React.Fragment, null,
                          h('button', { type: 'button', className: 'dsh-sg-btn dsh-sg-btn-danger', onClick: () => handleDeleteProvider(p.id) }, '确认删除'),
                          h('button', { type: 'button', className: 'dsh-sg-btn', onClick: () => setConfirmDeleteId('') }, '取消')
                        )
                      : h('button', { type: 'button', className: 'dsh-sg-btn dsh-sg-btn-danger', onClick: () => setConfirmDeleteId(p.id) }, '删除')
                  )
                )
              )
            )
    );
  };
}
