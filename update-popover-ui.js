/**
 * dsh-azure-glass — Unified Azure Update Popover (synced 1:1 with Antigravity AzureUpdatePopover).
 *
 * Features:
 *  - Floating glass card anchored to the version pill button (light & dark themes)
 *  - Dual version cards (Current installed vs GitHub latest) with hover glow
 *  - Status box, daily auto-check toggle, auto-apply on new version toggle (Git / Archive mode)
 *  - One-click safe self-update (backup + pull/archive replace) + Go to Release + Reload UI
 *  - Non-intrusive top floating new-version banner (at most once per day per version)
 */

const DAILY_MS = 24 * 60 * 60 * 1000;
const KEY_AUTO = 'dsh_ag_upd_auto';
const KEY_AUTO_APPLY = 'dsh_ag_upd_auto_apply';
const KEY_LAST_TS = 'dsh_ag_upd_last_ts';
const KEY_CACHE = 'dsh_ag_upd_cache';
const KEY_NOTIFIED = 'dsh_ag_upd_notified';
const REPO_RELEASES = 'https://github.com/A16Nights/dsh-azure-glass/releases';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function compareVersions(a, b) {
  const parse = (v) => {
    const raw = String(v || '').trim().replace(/^v/i, '').split('+', 1)[0];
    const dash = raw.indexOf('-');
    const core = dash >= 0 ? raw.slice(0, dash) : raw;
    const pre = dash >= 0 ? raw.slice(dash + 1).trim() : '';
    const nums = core.split('.').map((n) => {
      const num = Number.parseInt(n, 10);
      return Number.isFinite(num) && num >= 0 ? num : 0;
    });
    return { nums: [nums[0] || 0, nums[1] || 0, nums[2] || 0], pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i] ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

function formatAgo(ts) {
  if (!ts) return '尚未检查';
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  return `${Math.floor(diff / 86400000)} 天前`;
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function ensurePopoverStyles() {
  const prev = document.getElementById('dsh-ag-upd-popover-style');
  if (prev && prev.getAttribute('data-ver') === '1') return;
  if (prev) prev.remove();
  const st = document.createElement('style');
  st.id = 'dsh-ag-upd-popover-style';
  st.setAttribute('data-ver', '1');
  st.textContent = `
    .dsh-ag-upd-popover {
      position: fixed;
      z-index: 99985;
      width: min(352px, calc(100vw - 24px));
      padding: 14px 15px;
      border-radius: 16px;
      background: rgba(255, 255, 255, 0.97);
      background-image: linear-gradient(165deg, rgba(255, 255, 255, 0.98), rgba(241, 245, 249, 0.97));
      border: 1px solid rgba(37, 99, 235, 0.30);
      box-shadow: 0 16px 40px rgba(15, 23, 42, 0.16), 0 0 0 1px rgba(59, 130, 246, 0.08) inset;
      backdrop-filter: blur(20px) saturate(165%);
      -webkit-backdrop-filter: blur(20px) saturate(165%);
      display: flex;
      flex-direction: column;
      gap: 10px;
      font-size: 12px;
      color: #0f172a;
      transform-origin: top right;
      animation: dshAgUpdPopIn 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    body[data-ds-dark-theme] .dsh-ag-upd-popover,
    html[data-ds-dark-theme] .dsh-ag-upd-popover {
      background: #111827;
      background-image: linear-gradient(165deg, rgba(30, 41, 59, 0.94), rgba(15, 23, 42, 0.98));
      border-color: rgba(56, 189, 248, 0.36);
      box-shadow: 0 18px 46px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(59, 130, 246, 0.12) inset;
      color: #f1f5f9;
    }
    .dsh-ag-upd-popover.hidden { display: none !important; }
    @keyframes dshAgUpdPopIn {
      from { opacity: 0; transform: translateY(-6px) scale(0.98); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    .dsh-ag-upd-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .dsh-ag-upd-title {
      font-weight: 700;
      font-size: 13.5px;
      letter-spacing: 0.01em;
    }
    .dsh-ag-upd-close {
      width: 28px;
      height: 28px;
      min-width: 28px;
      padding: 0;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      line-height: 1;
      background: rgba(148, 163, 184, 0.12);
      border: 1px solid rgba(148, 163, 184, 0.28);
      color: #64748b;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    body[data-ds-dark-theme] .dsh-ag-upd-close,
    html[data-ds-dark-theme] .dsh-ag-upd-close {
      color: #94a3b8;
    }
    .dsh-ag-upd-close:hover {
      background: rgba(59, 130, 246, 0.18);
      border-color: rgba(59, 130, 246, 0.68);
      color: inherit;
      transform: translateY(-1px);
      box-shadow: 0 4px 12px rgba(59, 130, 246, 0.24);
    }
    .dsh-ag-upd-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .dsh-ag-upd-box,
    .dsh-ag-upd-status,
    .dsh-ag-upd-auto-row {
      border-radius: 11px;
      background: rgba(15, 23, 42, 0.035);
      border: 1px solid rgba(15, 23, 42, 0.10);
      transition: all 0.15s ease;
    }
    body[data-ds-dark-theme] .dsh-ag-upd-box,
    body[data-ds-dark-theme] .dsh-ag-upd-status,
    body[data-ds-dark-theme] .dsh-ag-upd-auto-row,
    html[data-ds-dark-theme] .dsh-ag-upd-box,
    html[data-ds-dark-theme] .dsh-ag-upd-status,
    html[data-ds-dark-theme] .dsh-ag-upd-auto-row {
      background: rgba(148, 163, 184, 0.08);
      border-color: rgba(148, 163, 184, 0.18);
    }
    .dsh-ag-upd-box:hover,
    .dsh-ag-upd-status:hover,
    .dsh-ag-upd-auto-row:hover {
      border-color: rgba(59, 130, 246, 0.62);
      background: rgba(59, 130, 246, 0.08);
      transform: translateY(-1px);
      box-shadow: 0 6px 16px rgba(37, 99, 235, 0.12);
    }
    body[data-ds-dark-theme] .dsh-ag-upd-box:hover,
    body[data-ds-dark-theme] .dsh-ag-upd-status:hover,
    body[data-ds-dark-theme] .dsh-ag-upd-auto-row:hover,
    html[data-ds-dark-theme] .dsh-ag-upd-box:hover,
    html[data-ds-dark-theme] .dsh-ag-upd-status:hover,
    html[data-ds-dark-theme] .dsh-ag-upd-auto-row:hover {
      background: rgba(59, 130, 246, 0.12);
      box-shadow: 0 6px 16px rgba(37, 99, 235, 0.18);
    }
    .dsh-ag-upd-box { padding: 9px 11px; cursor: default; }
    .dsh-ag-upd-k { font-size: 11px; color: #64748b; }
    body[data-ds-dark-theme] .dsh-ag-upd-k,
    html[data-ds-dark-theme] .dsh-ag-upd-k { color: #94a3b8; }
    .dsh-ag-upd-v {
      font-size: 14.5px;
      font-weight: 700;
      margin-top: 3px;
      color: #0284c7;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    }
    .dsh-ag-upd-v.is-new { color: #d97706; }
    body[data-ds-dark-theme] .dsh-ag-upd-v,
    html[data-ds-dark-theme] .dsh-ag-upd-v { color: #38bdf8; }
    body[data-ds-dark-theme] .dsh-ag-upd-v.is-new,
    html[data-ds-dark-theme] .dsh-ag-upd-v.is-new { color: #fbbf24; }
    .dsh-ag-upd-status {
      overflow-wrap: anywhere;
      padding: 9px 11px;
      line-height: 1.5;
      font-size: 12px;
      font-weight: 500;
    }
    .dsh-ag-upd-status.is-ok { color: #047857; }
    .dsh-ag-upd-status.is-new { color: #92400e; border-color: rgba(245, 158, 11, 0.40); background: rgba(245, 158, 11, 0.10); }
    .dsh-ag-upd-status.is-err { color: #be123c; }
    body[data-ds-dark-theme] .dsh-ag-upd-status.is-ok,
    html[data-ds-dark-theme] .dsh-ag-upd-status.is-ok { color: #4ade80; }
    body[data-ds-dark-theme] .dsh-ag-upd-status.is-new,
    html[data-ds-dark-theme] .dsh-ag-upd-status.is-new { color: #fbbf24; border-color: rgba(251, 191, 36, 0.36); background: rgba(245, 158, 11, 0.09); }
    body[data-ds-dark-theme] .dsh-ag-upd-status.is-err,
    html[data-ds-dark-theme] .dsh-ag-upd-status.is-err { color: #fda4af; }
    .dsh-ag-upd-auto-row {
      padding: 8px 11px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      cursor: pointer;
      user-select: none;
    }
    .dsh-ag-upd-auto-meta {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .dsh-ag-upd-auto-title { font-size: 12px; font-weight: 600; }
    .dsh-ag-upd-auto-sub {
      font-size: 10.5px;
      color: #64748b;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    body[data-ds-dark-theme] .dsh-ag-upd-auto-sub,
    html[data-ds-dark-theme] .dsh-ag-upd-auto-sub { color: #94a3b8; }
    .dsh-ag-upd-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: 2px;
    }
    .dsh-ag-upd-banner {
      position: fixed;
      top: 14px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 99990;
      max-width: min(560px, calc(100vw - 24px));
      padding: 9px 12px 9px 14px;
      border-radius: 13px;
      background: rgba(255, 255, 255, 0.96);
      border: 1px solid rgba(59, 130, 246, 0.42);
      box-shadow: 0 14px 36px rgba(15, 23, 42, 0.16);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      color: #0f172a;
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 12.5px;
      animation: dshAgUpdPopIn 0.18s ease;
    }
    body[data-ds-dark-theme] .dsh-ag-upd-banner,
    html[data-ds-dark-theme] .dsh-ag-upd-banner {
      background: rgba(15, 23, 42, 0.95);
      border-color: rgba(56, 189, 248, 0.48);
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.48);
      color: #f1f5f9;
    }
    .dsh-ag-upd-banner-text { flex: 1; min-width: 0; line-height: 1.4; }
    .dsh-sg-ver-btn.has-update {
      border-color: rgba(245, 158, 11, 0.72) !important;
      background: rgba(245, 158, 11, 0.16) !important;
      color: #d97706 !important;
      font-weight: 600 !important;
    }
    body[data-ds-dark-theme] .dsh-sg-ver-btn.has-update,
    html[data-ds-dark-theme] .dsh-sg-ver-btn.has-update {
      color: #fbbf24 !important;
    }
  `;
  document.head.appendChild(st);
}

export function createUpdatePopoverController({ apiBase, initialVersion, onVersionChange }) {
  ensurePopoverStyles();

  let latestInfo = null;
  let checking = false;
  let updating = false;
  let updateResult = null;
  let autoAppliedVersion = '';
  let popEl = null;
  let bannerEl = null;
  let anchorEl = null;
  let checkedInSession = false;
  let currentVer = String(initialVersion || '').replace(/^v/i, '').trim() || '0.0.0';

  const isAutoEnabled = () => { try { return localStorage.getItem(KEY_AUTO) !== '0'; } catch { return true; } };
  const setAutoEnabled = (on) => { try { localStorage.setItem(KEY_AUTO, on ? '1' : '0'); } catch {} };
  const isAutoApplyEnabled = () => { try { return localStorage.getItem(KEY_AUTO_APPLY) === '1'; } catch { return false; } };
  const setAutoApplyEnabled = (on) => { try { localStorage.setItem(KEY_AUTO_APPLY, on ? '1' : '0'); } catch {} };
  const getLastTs = () => { try { return Number(localStorage.getItem(KEY_LAST_TS) || 0) || 0; } catch { return 0; } };
  const setLastTs = (ts) => { try { localStorage.setItem(KEY_LAST_TS, String(ts)); } catch {} };
  const loadCache = () => { try { const r = localStorage.getItem(KEY_CACHE); return r ? JSON.parse(r) : null; } catch { return null; } };
  const saveCache = (info) => { try { localStorage.setItem(KEY_CACHE, JSON.stringify(info)); } catch {} };

  function notifyHost() {
    const cur = (latestInfo && latestInfo.currentVersion) || currentVer;
    const hasUpd = Boolean(
      !updateResult?.updated &&
      latestInfo && latestInfo.ok && latestInfo.latestVersion &&
      compareVersions(latestInfo.latestVersion, cur) > 0
    );
    if (typeof onVersionChange === 'function') {
      onVersionChange({ currentVersion: cur, latestVersion: latestInfo?.latestVersion || '', hasUpdate: hasUpd });
    }
  }

  function ensurePopover() {
    if (popEl && document.body.contains(popEl)) return popEl;
    popEl = document.createElement('div');
    popEl.id = 'dshAzureGlassUpdatePopover';
    popEl.className = 'dsh-ag-upd-popover hidden';
    popEl.setAttribute('role', 'dialog');
    popEl.setAttribute('aria-label', '苍蓝琉璃 · 版本与更新检查');
    popEl.addEventListener('click', (ev) => ev.stopPropagation());
    document.body.appendChild(popEl);
    return popEl;
  }

  function position() {
    const pop = ensurePopover();
    if (!pop || pop.classList.contains('hidden')) return;
    const btn = (anchorEl && document.body.contains(anchorEl)) ? anchorEl : document.querySelector('.dsh-sg-ver-btn');
    const popW = pop.offsetWidth || 352;
    const popH = pop.offsetHeight || 280;
    if (!btn) {
      pop.style.left = `${Math.max(12, Math.round(window.innerWidth - popW - 16))}px`;
      pop.style.top = '52px';
      return;
    }
    const rect = btn.getBoundingClientRect();
    const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.right - popW));
    let top = rect.bottom + 8;
    if (top + popH > window.innerHeight - 12 && rect.top - popH - 8 > 12) {
      top = rect.top - popH - 8;
    } else {
      top = Math.min(window.innerHeight - popH - 12, Math.max(12, top));
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function close() {
    if (popEl) popEl.classList.add('hidden');
  }

  function showNewVersionBanner(info) {
    if (!info || !info.ok || !info.hasUpdate || !info.latestVersion) return;
    const day = todayStr();
    try {
      const prev = JSON.parse(localStorage.getItem(KEY_NOTIFIED) || 'null');
      if (prev && prev.version === info.latestVersion && prev.day === day) return;
      localStorage.setItem(KEY_NOTIFIED, JSON.stringify({ version: info.latestVersion, day }));
    } catch {}
    if (bannerEl) { try { bannerEl.remove(); } catch {} }
    bannerEl = document.createElement('div');
    bannerEl.className = 'dsh-ag-upd-banner';
    bannerEl.innerHTML =
      `<div class="dsh-ag-upd-banner-text">✨ <strong>苍蓝琉璃</strong> 发现新版本 <strong>v${esc(info.latestVersion)}</strong>（当前 v${esc(info.currentVersion)}）</div>` +
      `<button type="button" class="dsh-sg-btn dsh-sg-btn-primary" id="dshAgBannerView" style="padding:4px 10px;font-size:11.5px;">查看 / 更新</button>` +
      `<button type="button" class="dsh-ag-upd-close" id="dshAgBannerClose" title="稍后提醒">✕</button>`;
    document.body.appendChild(bannerEl);
    bannerEl.querySelector('#dshAgBannerView')?.addEventListener('click', () => {
      bannerEl?.remove();
      bannerEl = null;
      open(null, false);
    });
    bannerEl.querySelector('#dshAgBannerClose')?.addEventListener('click', () => {
      bannerEl?.remove();
      bannerEl = null;
    });
  }

  function showAutoUpdatedBanner(newVer) {
    if (bannerEl) { try { bannerEl.remove(); } catch {} }
    bannerEl = document.createElement('div');
    bannerEl.className = 'dsh-ag-upd-banner';
    bannerEl.innerHTML =
      `<div class="dsh-ag-upd-banner-text">✅ <strong>苍蓝琉璃</strong> 已自动备份并更新至 <strong>v${esc(newVer)}</strong>，重启 DSH 或刷新生效</div>` +
      `<button type="button" class="dsh-sg-btn dsh-sg-btn-primary" id="dshAgBannerReload" style="padding:4px 10px;font-size:11.5px;">刷新</button>` +
      `<button type="button" class="dsh-ag-upd-close" id="dshAgBannerClose" title="关闭">✕</button>`;
    document.body.appendChild(bannerEl);
    bannerEl.querySelector('#dshAgBannerReload')?.addEventListener('click', () => location.reload());
    bannerEl.querySelector('#dshAgBannerClose')?.addEventListener('click', () => {
      bannerEl?.remove();
      bannerEl = null;
    });
  }

  function render() {
    const pop = ensurePopover();
    const cur = (latestInfo && latestInfo.currentVersion) || currentVer;
    const info = latestInfo;
    const hasUpd = Boolean(info && info.ok && info.latestVersion && compareVersions(info.latestVersion, cur) > 0);
    const latestVerText = checking ? '检查中...' : (info && info.ok && info.latestVersion ? `v${info.latestVersion}` : '—');
    const canApply = hasUpd && info.canSelfUpdate !== false && !updateResult?.updated;

    let statusCls = checking ? '' : (hasUpd ? 'is-new' : (info && info.ok ? 'is-ok' : (info && info.error ? 'is-err' : '')));
    let statusText = checking
      ? '正在连接 GitHub 检查最新版本...'
      : (info && info.ok
          ? (hasUpd ? `🎉 发现新版本 v${info.latestVersion}（当前 v${cur}）` : `当前已是最新版本 v${cur}`)
          : (info && info.error ? `检查失败：${info.error}` : '点击下方按钮检查 GitHub 最新版本'));

    if (updating) {
      statusCls = '';
      statusText = `⏳ 正在自动备份数据并更新至 v${info?.latestVersion || ''}...`;
    } else if (updateResult?.updated) {
      statusCls = 'is-ok';
      statusText = `✅ 已更新至 v${cur}（重启 DSH 或按 Ctrl+R 刷新页面生效）`;
    } else if (updateResult?.error) {
      statusCls = 'is-err';
      statusText = updateResult.error;
    }

    const autoOn = isAutoEnabled();
    const autoApplyOn = isAutoApplyEnabled();
    const lastTs = (info && info.checkedAt) || getLastTs();
    const autoSub = autoOn ? `每 24 小时自动检测 · 上次：${formatAgo(lastTs)}` : '已关闭，仅手动点击时检查';
    const modeLabel = info?.installMethod === 'git' ? 'Git 模式' : '归档模式';
    const autoApplySub = autoApplyOn
      ? `已开启 · 发现新版自动备份并拉取（${modeLabel}）`
      : `已关闭 · 发现新版可手动一键安全更新（${modeLabel}）`;
    const releaseUrl = (info && info.releaseUrl) || REPO_RELEASES;

    pop.innerHTML =
      `<div class="dsh-ag-upd-head">` +
        `<span class="dsh-ag-upd-title">✨ 苍蓝琉璃 · 版本更新</span>` +
        `<button type="button" class="dsh-ag-upd-close" id="dshAgUpdClose" title="关闭">✕</button>` +
      `</div>` +
      `<div class="dsh-ag-upd-grid">` +
        `<div class="dsh-ag-upd-box"><div class="dsh-ag-upd-k">当前安装版本</div><div class="dsh-ag-upd-v">v${esc(cur)}</div></div>` +
        `<div class="dsh-ag-upd-box"><div class="dsh-ag-upd-k">GitHub 最新版</div><div class="dsh-ag-upd-v${hasUpd ? ' is-new' : ''}">${esc(latestVerText)}</div></div>` +
      `</div>` +
      `<div class="dsh-ag-upd-status ${statusCls}">${esc(statusText)}${updateResult?.updated && updateResult.backupDir ? '<br><small>已自动备份配置文件</small>' : ''}</div>` +
      `<div class="dsh-ag-upd-auto-row" id="dshAgUpdAutoRow" title="控制是否每天自动在后台检查新版本">` +
        `<div class="dsh-ag-upd-auto-meta">` +
          `<div class="dsh-ag-upd-auto-title">每日自动检查更新</div>` +
          `<div class="dsh-ag-upd-auto-sub">${esc(autoSub)}</div>` +
        `</div>` +
        `<button type="button" role="switch" class="dsh-sg-switch" id="dshAgUpdAutoChk" aria-checked="${autoOn ? 'true' : 'false'}"><span class="dsh-sg-switch-thumb"></span></button>` +
      `</div>` +
      `<div class="dsh-ag-upd-auto-row" id="dshAgUpdAutoApplyRow" title="开启后在后台检测到新版本时自动备份数据并拉取更新（默认关闭）">` +
        `<div class="dsh-ag-upd-auto-meta">` +
          `<div class="dsh-ag-upd-auto-title">发现新版时自动更新</div>` +
          `<div class="dsh-ag-upd-auto-sub">${esc(autoApplySub)}</div>` +
        `</div>` +
        `<button type="button" role="switch" class="dsh-sg-switch" id="dshAgUpdAutoApplyChk" aria-checked="${autoApplyOn ? 'true' : 'false'}"><span class="dsh-sg-switch-thumb"></span></button>` +
      `</div>` +
      `<div class="dsh-ag-upd-actions">` +
        `<button type="button" class="dsh-sg-btn" id="dshAgUpdRelBtn">前往 Release ↗</button>` +
        (updateResult?.updated ? `<button type="button" class="dsh-sg-btn dsh-sg-btn-primary" id="dshAgUpdReloadBtn">↻ 刷新界面</button>` : '') +
        (canApply ? `<button type="button" class="dsh-sg-btn dsh-sg-btn-primary" id="dshAgUpdApplyBtn">⚡ 立即更新</button>` : '') +
        `<button type="button" class="dsh-sg-btn${canApply || updateResult?.updated ? '' : ' dsh-sg-btn-primary'}" id="dshAgUpdCheckBtn"${checking ? ' disabled' : ''}>${checking ? '检查中...' : '↻ 检查更新'}</button>` +
      `</div>`;

    if (updating) pop.querySelectorAll('button').forEach((el) => { el.disabled = true; });

    pop.querySelector('#dshAgUpdClose')?.addEventListener('click', close);
    pop.querySelector('#dshAgUpdRelBtn')?.addEventListener('click', () => {
      try { window.open(releaseUrl, '_blank', 'noopener,noreferrer'); } catch {}
    });
    pop.querySelector('#dshAgUpdReloadBtn')?.addEventListener('click', () => location.reload());
    pop.querySelector('#dshAgUpdApplyBtn')?.addEventListener('click', () => applyUpdate(false));
    pop.querySelector('#dshAgUpdCheckBtn')?.addEventListener('click', () => check(true, true));

    const toggleAuto = () => {
      if (updating) return;
      const next = !isAutoEnabled();
      setAutoEnabled(next);
      render();
      if (next && (!getLastTs() || Date.now() - getLastTs() >= DAILY_MS)) check(false, false);
    };
    pop.querySelector('#dshAgUpdAutoRow')?.addEventListener('click', toggleAuto);

    const toggleAutoApply = () => {
      if (updating) return;
      setAutoApplyEnabled(!isAutoApplyEnabled());
      render();
    };
    pop.querySelector('#dshAgUpdAutoApplyRow')?.addEventListener('click', toggleAutoApply);

    requestAnimationFrame(position);
  }

  async function applyUpdate(silent = false) {
    if (checking || updating) return;
    updating = true;
    updateResult = null;
    bannerEl?.remove();
    bannerEl = null;
    if (!silent || (popEl && !popEl.classList.contains('hidden'))) render();
    try {
      const res = await fetch(`${apiBase}/self-update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      const result = await res.json();
      if (!res.ok || !result?.ok) throw new Error(result?.error || `更新失败：HTTP ${res.status}`);
      updateResult = result;
      if (result.newVersion) {
        currentVer = result.newVersion;
        if (latestInfo) {
          latestInfo.currentVersion = result.newVersion;
          latestInfo.latestVersion = result.latestVersion || result.newVersion;
          latestInfo.hasUpdate = false;
        }
      }
      checkedInSession = true;
      if (latestInfo) saveCache(latestInfo);
      notifyHost();
      if (silent && result.updated) showAutoUpdatedBanner(currentVer);
    } catch (err) {
      updateResult = { error: err?.message || '网络请求失败' };
      if (silent && latestInfo?.hasUpdate) showNewVersionBanner(latestInfo);
    } finally {
      updating = false;
      if (!silent || (popEl && !popEl.classList.contains('hidden'))) render();
    }
  }

  async function check(force = false, showPopover = false) {
    if (checking || updating) return latestInfo;
    updateResult = null;
    if (showPopover) ensurePopover().classList.remove('hidden');
    checking = true;
    if (showPopover || (popEl && !popEl.classList.contains('hidden'))) render();
    try {
      const res = await fetch(`${apiBase}/version?check=1${force ? '&force=1' : ''}`, { cache: 'no-store' });
      const data = await res.json();
      const now = Date.now();
      if (data?.currentVersion) currentVer = String(data.currentVersion).replace(/^v/i, '').trim();
      latestInfo = { ...data, currentVersion: currentVer, checkedAt: data?.checkedAt || now };
      checkedInSession = true;
      if (data?.ok) {
        setLastTs(now);
        saveCache(latestInfo);
      }
      notifyHost();
      if (data?.ok && data.hasUpdate && !showPopover) {
        if (data.canSelfUpdate !== false && isAutoApplyEnabled() && autoAppliedVersion !== data.latestVersion) {
          autoAppliedVersion = data.latestVersion;
          setTimeout(() => applyUpdate(true), 60);
        } else {
          showNewVersionBanner(latestInfo);
        }
      }
    } catch (err) {
      latestInfo = {
        ok: false,
        currentVersion: currentVer,
        error: err?.message || '网络请求失败',
        checkedAt: Date.now()
      };
      notifyHost();
    } finally {
      checking = false;
      if (showPopover || (popEl && !popEl.classList.contains('hidden'))) render();
    }
    return latestInfo;
  }

  function open(anchor, shouldCheck = true) {
    if (anchor) anchorEl = anchor;
    ensurePopover().classList.remove('hidden');
    render();
    if (shouldCheck && (!checkedInSession || !latestInfo || !latestInfo.ok)) {
      check(false, true);
    }
  }

  function toggle(anchor) {
    if (anchor) anchorEl = anchor;
    const pop = ensurePopover();
    if (!pop.classList.contains('hidden')) {
      close();
      return;
    }
    open(anchor, true);
  }

  function maybeDailyCheck() {
    if (updating || !isAutoEnabled()) return;
    const lastTs = getLastTs();
    if (!lastTs || Date.now() - lastTs >= DAILY_MS) {
      check(false, false);
    } else if (latestInfo?.ok && latestInfo.hasUpdate) {
      showNewVersionBanner(latestInfo);
    }
  }

  const onDocClick = (ev) => {
    if (!popEl || popEl.classList.contains('hidden')) return;
    const btn = (anchorEl && document.body.contains(anchorEl)) ? anchorEl : document.querySelector('.dsh-sg-ver-btn');
    if (popEl.contains(ev.target) || (btn && btn.contains(ev.target))) return;
    close();
  };
  const onDocKey = (ev) => { if (ev.key === 'Escape') close(); };

  function init() {
    const cached = loadCache();
    if (cached) {
      if (cached.latestVersion) {
        cached.currentVersion = currentVer;
        cached.hasUpdate = compareVersions(cached.latestVersion, currentVer) > 0;
      }
      latestInfo = cached;
    }
    notifyHost();
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKey);
    window.addEventListener('resize', position);
    setTimeout(maybeDailyCheck, 1600);
  }

  function dispose() {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKey);
    window.removeEventListener('resize', position);
    popEl?.remove();
    bannerEl?.remove();
  }

  return { init, open, close, toggle, check, applyUpdate, dispose, setCurrentVersion: (v) => { if (v) { currentVer = String(v).replace(/^v/i, '').trim(); notifyHost(); } } };
}
