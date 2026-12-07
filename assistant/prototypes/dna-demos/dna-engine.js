import { I18N, createInitialBots } from './dna-data.js?v=2';

const DNA = document.documentElement.dataset.dna || 'porcelain';

/* ==========================================================================
 * Bespoke Original Vector Avatar Emblems per DNA (ZERO Hob pixels, ZERO blurry gradients!)
 * ========================================================================== */
function dnaAvatarSvg(color) {
  if (DNA === 'porcelain') {
    // Precision Faceted Porcelain Geometric Crests (Indigo / Terracotta / Plum / Amber / Ink)
    const tones = {
      terracotta: { a: '#b8563c', b: '#e39b84', c: '#f8ece7' },
      cobalt:     { a: '#1f3b73', b: '#5c82d6', c: '#edf2fc' },
      plum:       { a: '#533f87', b: '#947ed4', c: '#f2eefb' },
      amber:      { a: '#9e6a24', b: '#d9a455', c: '#fbf3e6' },
      ink:        { a: '#1e2533', b: '#6b778f', c: '#eef1f6' },
    };
    const p = tones[color] || tones.cobalt;
    if (color === 'cobalt') {
      return `<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect x="4" y="4" width="24" height="24" rx="7" fill="${p.c}"/>
        <path d="M16 7.5 23.5 16 16 24.5 8.5 16 16 7.5Z" stroke="${p.a}" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M16 11.5 20 16 16 20.5 12 16 16 11.5Z" fill="${p.b}" fill-opacity="0.32" stroke="${p.a}" stroke-width="1.2"/>
        <circle cx="16" cy="16" r="1.8" fill="${p.a}"/>
      </svg>`;
    }
    if (color === 'plum') {
      return `<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect x="4" y="4" width="24" height="24" rx="7" fill="${p.c}"/>
        <circle cx="13.2" cy="16" r="5.6" stroke="${p.a}" stroke-width="1.45"/>
        <circle cx="18.8" cy="16" r="5.6" fill="${p.b}" fill-opacity="0.22" stroke="${p.a}" stroke-width="1.45"/>
        <circle cx="16" cy="16" r="1.6" fill="${p.a}"/>
      </svg>`;
    }
    return `<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="4" y="4" width="24" height="24" rx="7" fill="${p.c}"/>
      <circle cx="16" cy="16" r="7.5" stroke="${p.a}" stroke-width="1.4" stroke-dasharray="2.5 2.5"/>
      <circle cx="16" cy="16" r="4.2" fill="${p.b}" fill-opacity="0.32" stroke="${p.a}" stroke-width="1.45"/>
      <circle cx="16" cy="16" r="1.5" fill="${p.a}"/>
    </svg>`;
  }

  if (DNA === 'instrument') {
    // Braun / Leica Machined Calibration Dial Emblems
    const needle = {
      terracotta: '#b85236',
      cobalt: '#2e54a8',
      plum: '#6952a8',
      amber: '#b57b28',
      ink: '#221e1c',
    }[color] || '#b85236';
    const angle = color === 'cobalt' ? 35 : color === 'plum' ? -42 : -18;
    return `<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <circle cx="16" cy="16" r="10.5" stroke="#221e1c" stroke-opacity="0.16" stroke-width="1.2"/>
      <path d="M16 5.5v2.2M16 24.3v2.2M5.5 16h2.2M24.3 16h2.2" stroke="#221e1c" stroke-opacity="0.45" stroke-width="1.3" stroke-linecap="round"/>
      <g transform="rotate(${angle} 16 16)">
        <line x1="16" y1="16" x2="16" y2="9.2" stroke="${needle}" stroke-width="1.8" stroke-linecap="round"/>
      </g>
      <circle cx="16" cy="16" r="2.2" fill="#221e1c"/>
      <circle cx="16" cy="16" r="0.9" fill="#ffffff"/>
    </svg>`;
  }

  // Chromatic Monolith — Sculptural Orbital Line Seal (harmonizes dynamically with active accent via currentColor!)
  if (color === 'cobalt') {
    return `<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <ellipse cx="16" cy="16" rx="9.5" ry="4.5" transform="rotate(-32 16 16)" stroke="currentColor" stroke-width="1.45"/>
      <ellipse cx="16" cy="16" rx="9.5" ry="4.5" transform="rotate(32 16 16)" stroke="currentColor" stroke-opacity="0.42" stroke-width="1.35"/>
      <circle cx="16" cy="16" r="2.1" fill="currentColor"/>
    </svg>`;
  }
  if (color === 'plum') {
    return `<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M16 6.8c.5 4.4 2 7.2 3.4 8.6 1.4 1.4 4.2 2.9 8.6 3.4-4.4.5-7.2 2-8.6 3.4-1.4 1.4-2.9 4.2-3.4 8.6-.5-4.4-2-7.2-3.4-8.6-1.4-1.4-4.2-2.9-8.6-3.4 4.4-.5 7.2-2 8.6-3.4 1.4-1.4 2.9-4.2 3.4-8.6Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" transform="scale(0.84) translate(3 1.4)"/>
    </svg>`;
  }
  return `<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <circle cx="16" cy="16" r="8.6" stroke="currentColor" stroke-width="1.45"/>
    <path d="M11.8 18.8c1.1-4.8 3.1-7.4 6.2-7.4 2.2 0 3.3 1.5 2.8 3.6-.6 2.5-3.1 4.4-6.4 4.4" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/>
    <circle cx="20.4" cy="11.2" r="1.5" fill="currentColor"/>
  </svg>`;
}

const state = {
  lang: 'zh',
  mode: 'light',
  accent: DNA === 'chromatic' ? 'terracotta' : DNA === 'instrument' ? 'terracotta' : 'indigo',
  bots: createInitialBots(),
  activeBotId: 'daily-chief',
  hubOpen: false,
  hubTab: 'spaces',
  spacesSub: 'spaces',
  evoSub: 'approvals',
  sideSheetOpen: false,
  distillOpen: false,
  activeSideChatByBot: {
    'daily-chief': 'dc-sc-1',
    'code-architect': 'ca-sc-1',
    'research-analyst': 'ra-sc-1',
  },
  traceStateIdx: {},
  expandedTraces: {},
  inlineApprovalLayers: {},
  expandedSpaceTraces: {},
  newBotColor: 'terracotta',
  pendingSideAnchor: '',
  toastTimer: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function t(key, ...args) {
  const val = I18N[state.lang][key];
  return typeof val === 'function' ? val(...args) : val ?? key;
}

function tx(obj) {
  if (obj == null) return '';
  if (typeof obj === 'string') return obj;
  return obj[state.lang] ?? obj.zh ?? obj.en ?? '';
}

function getBot(id = state.activeBotId) {
  return state.bots.find((b) => b.id === id) || state.bots[0];
}

function pendingApprovalsCount(bot) {
  return bot.approvals.filter((a) => a.status === 'pending').length;
}

function anyBotHasNotice() {
  return state.bots.some(
    (b) => pendingApprovalsCount(b) > 0 || b.moments.some((m) => !m.reaction)
  );
}

function showToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatRichText(str) {
  return escapeHtml(str)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`(.+?)`/g, '<code class="inline-code">$1</code>');
}

function fineGlyph(icon) {
  if (icon === 'shield') {
    return `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.1 12.5 3.9c.32.12.52.43.52.78v2.6c0 3-2 5-4.68 5.95a1 1 0 0 1-.68 0C4.98 12.28 2.98 10.28 2.98 7.28v-2.6c0-.35.2-.66.52-.78L8 2.1Z" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round"/></svg>`;
  }
  if (icon === 'clock') {
    return `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 3.6v4.4l2.9 1.9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  if (icon === 'wave') {
    return `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.2 6.6v2.8M6.4 4.4v7.2M9.6 3.2v9.6M12.8 5.8v4.4" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"/></svg>`;
  }
  if (icon === 'code') {
    return `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5.6 4.7 2.5 8l3.1 3.3M10.4 4.7 13.5 8l-3.1 3.3M8.9 3.8l-1.8 8.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  if (icon === 'space') {
    return `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.6 4.4c0-.8.65-1.45 1.45-1.45h3.15c.44 0 .8.36.8.8v8.9c0-.44-.36-.8-.8-.8H4.05c-.8 0-1.45.65-1.45 1.45V4.4ZM13.4 4.4c0-.8-.65-1.45-1.45-1.45H8.8c-.44 0-.8.36-.8.8v8.9c0-.44.36-.8.8-.8h3.15c.8 0 1.45.65 1.45 1.45V4.4Z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  return `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.2c.2 2.4.95 4.2 1.7 4.95.75.75 2.55 1.5 4.95 1.7-2.4.2-4.2.95-4.95 1.7-.75.75-1.5 2.55-1.7 4.95-.2-2.4-.95-4.2-1.7-4.95-.75-.75-2.55-1.5-4.95-1.7 2.4-.2 4.2-.95 4.95-1.7.75-.75 1.5-2.55 1.7-4.95Z" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function diaStackHtml(kind = 'memory') {
  const iconMap = { memory: 'wave', space: 'space', code: 'code', identity: 'spark' };
  return `
    <span class="dia-stack" aria-hidden="true">
      <span class="dia-page p1"><i class="title" style="width:58%"></i><i style="width:86%"></i><i style="width:72%"></i></span>
      <span class="dia-page p2"><i class="title" style="width:66%"></i><i style="width:90%"></i><i class="accent" style="width:68%"></i><i style="width:80%"></i></span>
      <span class="dia-page p3"><i class="title" style="width:62%"></i><i style="width:92%"></i><i style="width:82%"></i><i class="accent" style="width:66%"></i><i style="width:74%"></i></span>
      <span class="dia-badge">${fineGlyph(iconMap[kind] || 'wave')}</span>
    </span>
  `;
}

function syncCosmosThumb(containerEl, thumbEl) {
  if (!containerEl || !thumbEl) return;
  const active = containerEl.querySelector('.cosmos-tab.is-active');
  if (!active || active.offsetWidth === 0) return;
  thumbEl.style.width = `${active.offsetWidth}px`;
  thumbEl.style.transform = `translateX(${active.offsetLeft}px)`;
  thumbEl.classList.add('is-ready');
}

function syncAllThumbs() {
  requestAnimationFrame(() => {
    syncCosmosThumb($('#hub-nav-tabs'), $('#hub-nav-thumb'));
    $$('[data-cosmos-wrap]').forEach((wrap) => {
      syncCosmosThumb(wrap, wrap.querySelector('.cosmos-thumb'));
    });
  });
}

function rollFamilyReadout(containerEl, nextLabel, nextSub) {
  const win = $('.family-roll-window', containerEl);
  if (win) win.innerHTML = `<span class="family-roll-label">${escapeHtml(nextLabel)}</span>`;
  const oldSub = $('.family-roll-sub', containerEl);
  if (oldSub) {
    const freshSub = document.createElement('span');
    freshSub.className = 'family-roll-sub';
    freshSub.textContent = nextSub;
    oldSub.replaceWith(freshSub);
  }
}

function syncBadges() {
  const bot = getBot();
  $('#avatar-notice-dot').classList.toggle('hidden', !anyBotHasNotice());
  const activeSideCount = bot.sideChats.filter((s) => s.status !== 'distilled').length;
  $('#side-edge-label').textContent = t('sideEdgeLabel', activeSideCount);

  if (!state.hubOpen) return;
  const pending = pendingApprovalsCount(bot);
  const hubBadge = $('#hub-approvals-badge');
  hubBadge.textContent = String(pending);
  hubBadge.classList.toggle('hidden', pending === 0);
  $('#hub-moments-dot').classList.toggle('hidden', !bot.moments.some((m) => !m.reaction));

  state.bots.forEach((b) => {
    const chip = $(`[data-hub-switch-bot="${b.id}"]`);
    if (!chip) return;
    const pCount = pendingApprovalsCount(b);
    let badgeEl = chip.querySelector('.nav-badge');
    if (pCount > 0) {
      if (!badgeEl) {
        badgeEl = document.createElement('span');
        badgeEl.className = 'nav-badge';
        chip.appendChild(badgeEl);
      }
      badgeEl.textContent = String(pCount);
    } else if (badgeEl) {
      badgeEl.remove();
    }
  });

  const subBadge = $('#evo-sub-pending-badge');
  if (subBadge) {
    subBadge.textContent = String(pending);
    subBadge.classList.toggle('hidden', pending === 0);
  }
  $('#hub-hero-role').textContent = `${tx(bot.role)} · ${t('memoryFactsCount', bot.memoryCount)}`;
}

function renderStaticI18n() {
  document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
  document.documentElement.setAttribute('data-mode', state.mode);
  document.documentElement.setAttribute('data-accent', state.accent);
  $$('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  $('#new-bot-name-input').placeholder = t('botNamePlaceholder');
  $('#new-bot-role-input').placeholder = t('botRolePlaceholder');
  if ($('#new-side-topic-input')) $('#new-side-topic-input').placeholder = t('sideChatTopicPlaceholder');
  if ($('#new-space-name-input')) $('#new-space-name-input').placeholder = t('spaceNamePlaceholder');
  if ($('#new-space-brief-input')) $('#new-space-brief-input').placeholder = t('spaceBriefPlaceholder');
}

function renderTopBar() {
  const bot = getBot();
  const bio = tx(bot.role).split(' · ')[0];
  $('#active-bot-avatar').innerHTML = dnaAvatarSvg(bot.color);
  $('#active-bot-name').textContent = tx(bot.name);
  const bioEl = $('#active-bot-bio');
  if (bioEl) bioEl.textContent = bio;
  const triggerEl = $('#bot-hub-trigger');
  if (triggerEl) triggerEl.title = `${tx(bot.name)} · ${bio}`;
  syncBadges();
}

function renderLiveStrip(bot) {
  const dock = $('.composer-dock');
  let strip = $('#live-activity-strip');
  if (bot.lab) {
    if (!strip) {
      strip = document.createElement('div');
      strip.id = 'live-activity-strip';
      strip.className = 'live-activity-strip';
      dock.insertBefore(strip, $('#main-composer-form'));
    }
    strip.innerHTML = `
      <button type="button" class="live-activity-btn" id="live-activity-open-lab">
        <span class="live-pulse-dot" aria-hidden="true"></span>
        <span>${escapeHtml(tx(t('liveWatchLabel')))}</span>
      </button>
    `;
    $('#live-activity-open-lab', strip).addEventListener('click', () => {
      state.evoSub = 'lab';
      openHub('evolution');
    });
  } else if (strip) {
    strip.remove();
  }
}

/* ---------- Distinct Structured Summary Rendering per DNA ---------- */
function renderSummaryWidgetHtml(summaryTable) {
  const rows = summaryTable.rows.map((r) => r[state.lang] || r.zh);
  const headers = summaryTable.headers[state.lang] || summaryTable.headers.zh;

  if (DNA === 'porcelain') {
    // Porcelain: 2-column glazed ceramic mini-tiles nested in a cool porcelain tray (concentric 16/10)
    return `
      <div class="porcelain-tray">
        <div class="porcelain-tiles-grid">
          ${rows
            .map(
              (r) => `
            <div class="porcelain-mini-tile">
              <div class="pmt-head">
                <span class="pmt-title">${escapeHtml(r[0])}</span>
                <span class="pmt-metric">${escapeHtml(r[1])}</span>
              </div>
              <div class="pmt-note">${escapeHtml(r[2])}</div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    `;
  }

  if (DNA === 'instrument') {
    // Optical Instrument: Machined hairline specification readout (Braun / Leica precision)
    return `
      <div class="spec-sheet">
        <div class="spec-head">
          <span>${escapeHtml(headers[0])}</span>
          <span>${escapeHtml(headers[2])}</span>
          <span class="spec-num">${escapeHtml(headers[1])}</span>
        </div>
        ${rows
          .map(
            (r) => `
          <div class="spec-row">
            <span class="spec-key">${escapeHtml(r[0])}</span>
            <span class="spec-note">${escapeHtml(r[2])}</span>
            <span class="spec-num">${escapeHtml(r[1])}</span>
          </div>
        `
          )
          .join('')}
      </div>
    `;
  }

  // Chromatic Monolith: Containerless gallery hairline specification list breathing directly on snow white!
  return `
    <div class="gallery-ledger">
      ${rows
        .map(
          (r) => `
        <div class="ledger-row">
          <div class="ledger-main">
            <span class="ledger-dot" aria-hidden="true"></span>
            <span class="ledger-title">${escapeHtml(r[0])}</span>
            <span class="ledger-note">${escapeHtml(r[2])}</span>
          </div>
          <span class="ledger-val">${escapeHtml(r[1])}</span>
        </div>
      `
        )
        .join('')}
    </div>
  `;
}

function renderConsoleWidgetHtml(lines) {
  // ZERO Hob black terminal copy! Adapted per DNA materiality:
  return `
    <div class="replay-log-card">
      ${lines
        .map((line) => {
          const parts = line.split(/\s{2,}/);
          return `<div class="replay-log-line"><span class="rl-cmd">${escapeHtml(parts[0] || '')}</span><span class="rl-val">${escapeHtml(parts.slice(1).join('  '))}</span></div>`;
        })
        .join('')}
    </div>
  `;
}

function buildMessageElement(m, bot) {
  const wrapper = document.createElement('div');
  wrapper.dataset.msgId = m.id;

  if (m.role === 'user') {
    wrapper.className = 'msg-row is-user';
    if (DNA === 'instrument') {
      // Optical Instrument: Left-aligned precision prompt callout with vertical rail (ZERO WhatsApp bubble!)
      wrapper.innerHTML = `
        <div class="inst-user-block">
          <div class="inst-user-meta">${escapeHtml(m.time || '')} · YOU</div>
          <div class="inst-user-text">${formatRichText(tx(m.content))}</div>
        </div>
        <div class="msg-hover-bar">
          <button class="msg-branch-btn" type="button" data-branch-msg="${m.id}">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>
            ${escapeHtml(t('branchMessage'))}
          </button>
        </div>
      `;
    } else {
      wrapper.innerHTML = `
        <div class="user-bubble">${formatRichText(tx(m.content))}</div>
        <div class="msg-hover-bar">
          <button class="msg-branch-btn" type="button" data-branch-msg="${m.id}">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>
            ${escapeHtml(t('branchMessage'))}
          </button>
        </div>
      `;
    }
    bindMessageHandlers(wrapper, m, bot);
    return wrapper;
  }

  if (m.isDistilled) {
    wrapper.className = 'msg-row is-assistant inline-body-fade';
    wrapper.innerHTML = `
      <div class="distilled-card">
        <div class="distilled-kicker">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>
          ${escapeHtml(t('distilledFromPrefix'))} · ${escapeHtml(tx(m.topic || ''))}
        </div>
        <div class="distilled-body">${formatRichText(tx(m.content))}</div>
      </div>
    `;
    return wrapper;
  }

  wrapper.className = 'msg-row is-assistant';

  let familyTraceHtml = '';
  if (m.lineage && m.lineage.states?.length) {
    const statesArr = m.lineage.states;
    const activeIdx = (state.traceStateIdx[m.id] ?? 0) % statesArr.length;
    const cur = statesArr[activeIdx];
    const expanded = Boolean(state.expandedTraces[m.id]);

    familyTraceHtml = `
      <div class="family-trace-card" data-trace-card="${m.id}" data-expanded="${expanded}">
        <div class="family-trace-bar">
          <button class="family-trace-main" type="button" data-expand-trace="${m.id}" title="${escapeHtml(t('traceHintCycle'))}">
            <span class="family-roll-window"><span class="family-roll-label">${escapeHtml(tx(cur.label))}</span></span>
            <span class="family-roll-sub">${escapeHtml(tx(cur.sub))}</span>
          </button>
          <div class="family-dot-capsule is-dot-only" role="group" data-cycle-trace="${m.id}" aria-label="Cycle check state" title="${escapeHtml(t('traceHintCycle'))}">
            ${statesArr
              .map(
                (st, i) => `
              <button class="family-dot-step" type="button" data-node-idx="${i}" data-summary="${i === 0}" data-active="${i === activeIdx}" aria-label="${escapeHtml(tx(st.label))}"></button>
            `
              )
              .join('')}
          </div>
        </div>
        <div class="family-expand" data-open="${expanded}">
          <div class="family-expand-inner">
            <div class="family-trace-body">
              ${m.lineage.steps
                .map(
                  (s, idx) => `
                <button class="trace-step-row ${activeIdx === idx + 1 ? 'is-focused' : ''}" type="button" data-jump-trace="${Math.min(idx + 1, statesArr.length - 1)}">
                  <span class="trace-step-left">
                    <span class="trace-step-idx">${idx + 1}</span>
                    <span>${escapeHtml(tx(s.label))}</span>
                  </span>
                  <span class="trace-step-meta">${escapeHtml(s.meta)}</span>
                </button>
              `
                )
                .join('')}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  const tableHtml = m.summaryTable ? renderSummaryWidgetHtml(m.summaryTable) : '';
  const consoleHtml = m.consolePeek?.length ? renderConsoleWidgetHtml(m.consolePeek) : '';

  let approvalHtml = '';
  if (m.approvalId) {
    const app = bot.approvals.find((a) => a.id === m.approvalId);
    if (app) {
      const layer = state.inlineApprovalLayers[app.id] || 'summary';
      approvalHtml = `
        <div class="inline-approval-card dia-hover-host" data-inline-app-card="${app.id}">
          <div class="inline-approval-head">
            <div class="approval-title-group">
              ${diaStackHtml(app.docKind || 'code')}
              <div>
                <div class="inline-approval-title">${escapeHtml(tx(app.title))}</div>
                <div class="inline-approval-sub">${escapeHtml(tx(app.kind))}</div>
              </div>
            </div>
            <div class="cosmos-tabs sub-cosmos" data-cosmos-wrap>
              <span class="cosmos-thumb" aria-hidden="true"></span>
              <button class="cosmos-tab ${layer === 'summary' ? 'is-active' : ''}" type="button" data-layer-app="${app.id}" data-layer="summary">${escapeHtml(t('summaryTab'))}</button>
              <button class="cosmos-tab ${layer === 'diff' ? 'is-active' : ''}" type="button" data-layer-app="${app.id}" data-layer="diff">${escapeHtml(t('diffTab'))}</button>
            </div>
          </div>
          <div class="inline-approval-body">${renderApprovalBodyHtml(app, layer)}</div>
          <div class="inline-approval-foot">
            <span class="approval-metric-text">${escapeHtml(tx(app.metric))}</span>
            <div class="inline-approval-actions">${renderInlineApprovalActionsHtml(app)}</div>
          </div>
        </div>
      `;
    }
  }

  let sideDiaHtml = '';
  if (m.sideChatId) {
    const sc = bot.sideChats.find((s) => s.id === m.sideChatId);
    if (sc) {
      sideDiaHtml = `
        <button class="dia-item" type="button" data-open-side="${sc.id}">
          ${diaStackHtml(sc.docKind || 'memory')}
          <span class="dia-text">
            <span class="dia-title">${escapeHtml(tx(sc.topic))}</span>
            <span class="dia-sub" data-side-count="${sc.id}">${escapeHtml(t('sideDocSub', sc.messages.length))}</span>
          </span>
        </button>
      `;
    }
  }

  wrapper.innerHTML = `
    <div class="assistant-block">
      ${familyTraceHtml}
      <div class="assistant-prose">${formatRichText(tx(m.content))}</div>
      ${tableHtml}
      ${consoleHtml}
      ${approvalHtml}
      ${sideDiaHtml}
    </div>
    <div class="msg-hover-bar">
      <button class="msg-branch-btn" type="button" data-branch-msg="${m.id}">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>
        ${escapeHtml(t('branchMessage'))}
      </button>
    </div>
  `;

  bindMessageHandlers(wrapper, m, bot);
  return wrapper;
}

function renderApprovalBodyHtml(app, layer) {
  if (layer === 'summary') return `<p class="approval-desc inline-body-fade">${escapeHtml(tx(app.desc))}</p>`;
  return `<div class="diff-block inline-body-fade">${app.diff.map((d) => `<div class="diff-line is-${d.type}">${escapeHtml(d.text)}</div>`).join('')}</div>`;
}

function renderInlineApprovalActionsHtml(app) {
  if (app.status !== 'pending') {
    return `<span class="approval-resolved-note">${escapeHtml(app.status === 'approved' ? t('approvedNote') : t('rejectedNote'))}</span>`;
  }
  return `
    <div class="btn-group">
      <button class="soft-pill-btn" type="button" data-resolve-app="${app.id}" data-decision="rejected">${escapeHtml(t('deferBtn'))}</button>
      <button class="primary-sm-btn" type="button" data-resolve-app="${app.id}" data-decision="approved">${escapeHtml(t('approveBtn'))}</button>
    </div>
  `;
}

function updateTraceStateInPlace(cardEl, m, nextIdx) {
  const statesArr = m.lineage.states;
  const idx = ((nextIdx % statesArr.length) + statesArr.length) % statesArr.length;
  state.traceStateIdx[m.id] = idx;
  const cur = statesArr[idx];
  rollFamilyReadout($('.family-trace-main', cardEl), tx(cur.label), tx(cur.sub));
  $$('.family-dot-node, .family-dot-step', cardEl).forEach((node) => {
    node.dataset.active = String(Number(node.dataset.nodeIdx) === idx);
  });
  $$('.trace-step-row', cardEl).forEach((row) => {
    row.classList.toggle('is-focused', Number(row.dataset.jumpTrace) === idx);
  });
}

function bindMessageHandlers(root, m, bot) {
  const traceCard = $('.family-trace-card', root);
  if (traceCard && m.lineage?.states?.length) {
    $('[data-cycle-trace]', traceCard)?.addEventListener('click', (e) => {
      e.stopPropagation();
      const clickedDot = e.target.closest('.family-dot-step');
      const currentIdx = state.traceStateIdx[m.id] ?? 0;
      if (clickedDot && Number(clickedDot.dataset.nodeIdx) !== currentIdx) {
        updateTraceStateInPlace(traceCard, m, Number(clickedDot.dataset.nodeIdx));
      } else {
        updateTraceStateInPlace(traceCard, m, currentIdx + 1);
      }
    });
    $('[data-expand-trace]', traceCard)?.addEventListener('click', () => {
      const nextOpen = !state.expandedTraces[m.id];
      state.expandedTraces[m.id] = nextOpen;
      traceCard.dataset.expanded = String(nextOpen);
      $('.family-expand', traceCard).dataset.open = String(nextOpen);
    });
    $$('[data-jump-trace]', traceCard).forEach((row) => {
      row.addEventListener('click', () => updateTraceStateInPlace(traceCard, m, Number(row.dataset.jumpTrace)));
    });
  }

  const appCard = $('.inline-approval-card', root);
  if (appCard && m.approvalId) {
    const app = bot.approvals.find((a) => a.id === m.approvalId);
    const tabsWrap = $('[data-cosmos-wrap]', appCard);
    const thumb = $('.cosmos-thumb', tabsWrap);
    $$('[data-layer-app]', appCard).forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextLayer = btn.dataset.layer;
        const currentLayer = state.inlineApprovalLayers[app.id] || 'summary';
        if (currentLayer === nextLayer) return;
        state.inlineApprovalLayers[app.id] = nextLayer;
        $$('.cosmos-tab', tabsWrap).forEach((tb) => tb.classList.toggle('is-active', tb.dataset.layer === nextLayer));
        syncCosmosThumb(tabsWrap, thumb);
        $('.inline-approval-body', appCard).innerHTML = renderApprovalBodyHtml(app, nextLayer);
      });
    });
    $$('[data-resolve-app]', appCard).forEach((btn) => {
      btn.addEventListener('click', () => resolveApproval(app.id, btn.dataset.decision));
    });
  }

  $('[data-open-side]', root)?.addEventListener('click', (e) => {
    state.activeSideChatByBot[bot.id] = e.currentTarget.dataset.openSide;
    openSideSheet();
  });

  $('[data-branch-msg]', root)?.addEventListener('click', () => {
    createSideChatPrompt(tx(m.content).slice(0, 34) + '…');
  });
}

function renderDialogueView() {
  const bot = getBot();
  $('#main-composer-input').placeholder = t('mainComposerPlaceholder', tx(bot.name));
  renderLiveStrip(bot);

  const listEl = $('#main-message-list');
  listEl.innerHTML = '';
  const frag = document.createDocumentFragment();
  let lastStamp = null;

  bot.messages.forEach((m, i) => {
    if (DNA !== 'instrument' && m.time && (i === 0 || (lastStamp && m.time !== lastStamp && (m.role !== 'assistant' || m.approvalId)))) {
      const div = document.createElement('div');
      div.className = 'time-divider';
      div.textContent = `${t('todayPrefix')} ${m.time}`;
      frag.appendChild(div);
      lastStamp = m.time;
    }
    frag.appendChild(buildMessageElement(m, bot));
  });

  listEl.appendChild(frag);
  renderSideChatSheet();
  syncAllThumbs();
}

/* ---------- Side Chat Sheet ---------- */
function openSideSheet() {
  state.sideSheetOpen = true;
  $('#side-edge-pill').classList.add('hidden');
  $('#side-chat-sheet').classList.remove('hidden');
  renderSideChatSheet();
}

function closeSideSheet() {
  state.sideSheetOpen = false;
  state.distillOpen = false;
  $('#distill-expand').dataset.open = 'false';
  $('#side-chat-sheet').classList.add('hidden');
  $('#side-edge-pill').classList.remove('hidden');
}

function renderSideChatSheet() {
  const bot = getBot();
  syncBadges();
  $('#side-edge-pill').classList.toggle('hidden', state.sideSheetOpen);
  $('#side-chat-sheet').classList.toggle('hidden', !state.sideSheetOpen);
  $('#distill-expand').dataset.open = String(state.distillOpen);
  if (!state.sideSheetOpen) return;

  let activeId = state.activeSideChatByBot[bot.id];
  if (!bot.sideChats.some((s) => s.id === activeId)) {
    activeId = bot.sideChats[0]?.id || null;
    state.activeSideChatByBot[bot.id] = activeId;
  }

  const tabsEl = $('#side-tabs-row');
  tabsEl.innerHTML =
    bot.sideChats
      .map(
        (sc) => `
      <button class="side-tab-chip ${sc.id === activeId ? 'is-active' : ''} ${sc.status === 'distilled' ? 'is-distilled' : ''}" type="button" data-select-side="${sc.id}">
        ${escapeHtml(tx(sc.topic))}${sc.status === 'distilled' ? ` · ${escapeHtml(t('distilledBadge'))}` : ''}
      </button>
    `
      )
      .join('') +
    `<button class="side-tab-chip" type="button" id="new-side-tab-btn">${escapeHtml(t('newSideTab'))}</button>`;

  tabsEl.querySelectorAll('[data-select-side]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextId = btn.dataset.selectSide;
      if (state.activeSideChatByBot[bot.id] === nextId) return;
      state.activeSideChatByBot[bot.id] = nextId;
      state.distillOpen = false;
      $('#distill-expand').dataset.open = 'false';
      $$('[data-select-side]', tabsEl).forEach((b) => b.classList.toggle('is-active', b.dataset.selectSide === nextId));
      renderSideChatMessages(bot);
    });
  });
  $('#new-side-tab-btn').addEventListener('click', () => createSideChatPrompt(''));
  requestAnimationFrame(() => updateHorizontalFade(tabsEl));
  renderSideChatMessages(bot);
}

function renderSideChatMessages(bot) {
  const sc = bot.sideChats.find((s) => s.id === state.activeSideChatByBot[bot.id]);
  const anchorEl = $('#side-anchor-bar');
  const msgEl = $('#side-message-list');
  $('#side-composer-input').placeholder = t('sideComposerPlaceholder');

  if (!sc) {
    anchorEl.classList.add('hidden');
    msgEl.innerHTML = `<div style="padding:24px 4px;color:var(--fg-muted);font-size:12.5px">${escapeHtml(t('sideEdgeLabel', 0))}</div>`;
    return;
  }
  if (sc.anchorText && tx(sc.anchorText)) {
    anchorEl.classList.remove('hidden');
    anchorEl.textContent = `${t('sideAnchorPrefix')}${tx(sc.anchorText)}`;
  } else {
    anchorEl.classList.add('hidden');
  }
  msgEl.innerHTML = sc.messages
    .map((m) =>
      m.role === 'user'
        ? `<div class="side-msg-user">${formatRichText(tx(m.content))}</div>`
        : `<div class="side-msg-assistant">${formatRichText(tx(m.content))}</div>`
    )
    .join('');
  msgEl.scrollTop = msgEl.scrollHeight;
}

function appendSideMessageInPlace(sc, m) {
  const msgEl = $('#side-message-list');
  const div = document.createElement('div');
  div.className = m.role === 'user' ? 'side-msg-user inline-body-fade' : 'side-msg-assistant inline-body-fade';
  div.innerHTML = formatRichText(tx(m.content));
  msgEl.appendChild(div);
  msgEl.scrollTop = msgEl.scrollHeight;
  const countLabel = $(`[data-side-count="${sc.id}"]`);
  if (countLabel) countLabel.textContent = t('sideDocSub', sc.messages.length);
}

/* ---------- Companion Hub Page ---------- */
function openHub(tab = state.hubTab) {
  state.hubTab = tab;
  state.hubOpen = true;
  $('#app').classList.add('has-hub-open');
  $('#hub-backdrop').classList.remove('hidden');
  $('#avatar-hub').classList.remove('hidden');
  $('#bot-hub-trigger').setAttribute('aria-expanded', 'true');
  renderHubChrome();
  renderHubBody();
}

function closeHub() {
  state.hubOpen = false;
  $('#app').classList.remove('has-hub-open');
  $('#hub-backdrop').classList.add('hidden');
  $('#avatar-hub').classList.add('hidden');
  $('#bot-hub-trigger').setAttribute('aria-expanded', 'false');
}

function renderHubChrome() {
  const bot = getBot();
  const stripEl = $('#hub-bot-strip');
  stripEl.innerHTML =
    state.bots
      .map((b) => {
        const pCount = pendingApprovalsCount(b);
        const isActive = b.id === state.activeBotId;
        return `
          <button class="hub-bot-chip ${isActive ? 'is-active' : ''}" type="button" data-hub-switch-bot="${b.id}">
            <span class="muse-avatar muse-avatar-sm">${dnaAvatarSvg(b.color)}</span>
            <span>${escapeHtml(tx(b.name))}</span>
            ${pCount > 0 ? `<span class="nav-badge">${pCount}</span>` : ''}
          </button>
        `;
      })
      .join('') +
    `<button class="hub-new-bot-chip" type="button" id="hub-new-bot-btn">+ ${escapeHtml(t('newBotShort'))}</button>`;

  stripEl.querySelectorAll('[data-hub-switch-bot]').forEach((btn) => {
    btn.addEventListener('click', () => switchBot(btn.dataset.hubSwitchBot, true));
  });
  $('#hub-new-bot-btn').addEventListener('click', openNewBotModal);
  requestAnimationFrame(() => updateHorizontalFade(stripEl));

  $('#hub-hero-avatar').innerHTML = dnaAvatarSvg(bot.color);
  $('#hub-hero-name').textContent = tx(bot.name);
  $('#hub-hero-role').textContent = `${tx(bot.role)} · ${t('memoryFactsCount', bot.memoryCount)}`;

  $$('#hub-nav-tabs .cosmos-tab').forEach((btn) => {
    const active = btn.dataset.hubTab === state.hubTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  syncBadges();
  syncCosmosThumb($('#hub-nav-tabs'), $('#hub-nav-thumb'));
}

function renderHubBody() {
  if (!state.hubOpen) return;
  const bot = getBot();
  const body = $('#hub-body');
  if (state.hubTab === 'spaces') mountHubSpaces(body, bot);
  else if (state.hubTab === 'evolution') mountHubEvolution(body, bot);
  else if (state.hubTab === 'profile') mountHubProfile(body, bot);
  else mountHubSettings(body, bot);
  syncAllThumbs();
}

function mountHubSpaces(body, bot) {
  body.innerHTML = `
    <div class="hub-pane-anim">
      <div class="hub-sub-header">
        <p id="spaces-sub-desc" class="hub-sub-desc"></p>
        <div class="btn-group">
          <button class="primary-sm-btn" type="button" id="create-space-btn">+ ${escapeHtml(t('newSpaceBtn'))}</button>
          <div id="spaces-sub-cosmos" class="cosmos-tabs sub-cosmos" data-cosmos-wrap>
            <span class="cosmos-thumb" aria-hidden="true"></span>
            <button class="cosmos-tab ${state.spacesSub === 'spaces' ? 'is-active' : ''}" type="button" data-spaces-sub="spaces">${escapeHtml(t('subSpaces'))}</button>
            <button class="cosmos-tab ${state.spacesSub === 'moments' ? 'is-active' : ''}" type="button" data-spaces-sub="moments">${escapeHtml(t('subMoments'))}</button>
          </div>
        </div>
      </div>
      <div id="hub-spaces-slot"></div>
    </div>
  `;
  const subWrap = $('#spaces-sub-cosmos', body);
  const subThumb = $('.cosmos-thumb', subWrap);
  $$('[data-spaces-sub]', subWrap).forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.spacesSub;
      if (state.spacesSub === next) return;
      state.spacesSub = next;
      $$('.cosmos-tab', subWrap).forEach((tb) => tb.classList.toggle('is-active', tb.dataset.spacesSub === next));
      syncCosmosThumb(subWrap, subThumb);
      renderHubSpacesSlot(bot);
    });
  });
  $('#create-space-btn', body).addEventListener('click', () => {
    openNewSpaceModal();
  });
  renderHubSpacesSlot(bot);
}

function renderHubSpacesSlot(bot) {
  $('#spaces-sub-desc').textContent = state.spacesSub === 'spaces' ? t('spacesSubSpaces') : t('spacesSubMoments');
  $('#create-space-btn').classList.toggle('hidden', state.spacesSub !== 'spaces');
  const slot = $('#hub-spaces-slot');

  if (state.spacesSub === 'spaces') {
    if (bot.spaces.length === 0) {
      slot.innerHTML = `<div class="empty-calm inline-body-fade"><h3>${escapeHtml(t('noSpacesTitle'))}</h3><p>${escapeHtml(t('noSpacesDesc'))}</p></div>`;
      return;
    }
    slot.innerHTML = `
      <div class="spaces-grid inline-body-fade">
        ${bot.spaces
          .map((sp) => {
            const traceOpen = Boolean(state.expandedSpaceTraces[sp.id]);
            const hasTraces = sp.bgTraces && sp.bgTraces.length > 0;
            return `
              <article class="space-card dia-hover-host">
                <div class="space-title-wrap">
                  ${diaStackHtml(sp.docKind || 'space')}
                  <div>
                    <h2 class="space-card-title">${escapeHtml(tx(sp.title))}</h2>
                    <span class="space-tag">${escapeHtml(tx(sp.tag))}</span>
                  </div>
                </div>
                <p class="space-brief">${escapeHtml(tx(sp.brief))}</p>
                <div class="checklist">
                  ${sp.checklist
                    .map(
                      (item) => `
                    <label class="check-row ${item.done ? 'is-done' : ''}">
                      <input type="checkbox" ${item.done ? 'checked' : ''} data-toggle-check="${sp.id}::${item.id}" />
                      <span>${escapeHtml(tx(item.text))}</span>
                    </label>
                  `
                    )
                    .join('')}
                </div>
                <div class="space-card-bottom">
                  <div class="space-card-foot">
                    <button class="soft-pill-btn" type="button" data-space-to-side="${sp.id}">${escapeHtml(t('openInSideChat'))}</button>
                    ${hasTraces ? `<button class="soft-pill-btn" type="button" data-toggle-trace="${sp.id}">${escapeHtml(traceOpen ? t('hideBgExec') : t('peekBgExec'))}</button>` : ''}
                  </div>
                  ${
                    hasTraces
                      ? `<div class="family-expand" data-open="${traceOpen}"><div class="family-expand-inner"><div class="quiet-exec-peek">${sp.bgTraces
                          .map((tr) => `<div>${escapeHtml(tx(tr.label))} · <span style="font-family:var(--font-mono)">${escapeHtml(tr.time)}</span></div>`)
                          .join('')}</div></div></div>`
                      : ''
                  }
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `;
    $$('[data-toggle-check]', slot).forEach((cb) => {
      cb.addEventListener('change', () => {
        const [spId, itemId] = cb.dataset.toggleCheck.split('::');
        const item = bot.spaces.find((s) => s.id === spId)?.checklist.find((i) => i.id === itemId);
        if (item) item.done = cb.checked;
        cb.closest('.check-row').classList.toggle('is-done', cb.checked);
      });
    });
    $$('[data-toggle-trace]', slot).forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.toggleTrace;
        const nextOpen = !state.expandedSpaceTraces[id];
        state.expandedSpaceTraces[id] = nextOpen;
        btn.textContent = nextOpen ? t('hideBgExec') : t('peekBgExec');
        $('.family-expand', btn.closest('.space-card')).dataset.open = String(nextOpen);
      });
    });
    $$('[data-space-to-side]', slot).forEach((btn) => {
      btn.addEventListener('click', () => {
        const sp = bot.spaces.find((s) => s.id === btn.dataset.spaceToSide);
        if (sp) spawnSideChatAndJump(tx(sp.title), tx(sp.brief));
      });
    });
  } else {
    slot.innerHTML = `
      <div class="inline-body-fade">
        <div class="moments-quiet-strip">
          <span>${escapeHtml(t('wakeToolbarText'))}</span>
          <button class="soft-pill-btn" type="button" id="trigger-wake-btn">${escapeHtml(t('triggerWakeBtn'))}</button>
        </div>
        <div class="moments-list">
          ${
            bot.moments.length === 0
              ? `<div class="empty-calm"><h3>${escapeHtml(t('noMomentsTitle'))}</h3><p>${escapeHtml(t('noMomentsDesc'))}</p></div>`
              : bot.moments
                  .map(
                    (m) => `
            <article class="moment-card">
              <div class="moment-meta"><span class="moment-cat">${escapeHtml(tx(m.category))}</span><span>${escapeHtml(m.time)}</span></div>
              <h2 class="moment-title">${escapeHtml(tx(m.title))}</h2>
              <p class="moment-body">${escapeHtml(tx(m.body))}</p>
              <div class="moment-foot">
                <div class="reaction-row">
                  ${[
                    ['resonated', t('reactResonated')],
                    ['interesting', t('reactInteresting')],
                    ['noted', t('reactNoted')],
                  ]
                    .map(
                      ([k, label]) => `<button class="reaction-chip ${m.reaction === k ? 'is-active' : ''}" type="button" data-react="${m.id}::${k}" data-label="${escapeHtml(label)}">${m.reaction === k ? '✓ ' : ''}${escapeHtml(label)}</button>`
                    )
                    .join('')}
                </div>
                <div class="moment-actions">
                  <button class="soft-pill-btn" type="button" data-moment-side="${m.id}">${escapeHtml(t('openInSideChat'))}</button>
                  <button class="soft-pill-btn" type="button" data-moment-space="${m.id}">${escapeHtml(t('turnToSpace'))}</button>
                </div>
              </div>
            </article>
          `
                  )
                  .join('')
          }
        </div>
      </div>
    `;
    $('#trigger-wake-btn', slot)?.addEventListener('click', () => showToast(t('toastWakeSilent')));
    $$('[data-react]', slot).forEach((btn) => {
      btn.addEventListener('click', () => {
        const [mId, key] = btn.dataset.react.split('::');
        const m = bot.moments.find((item) => item.id === mId);
        if (!m) return;
        m.reaction = m.reaction === key ? null : key;
        $$('[data-react]', btn.closest('.moment-card')).forEach((chip) => {
          const [, ck] = chip.dataset.react.split('::');
          const active = m.reaction === ck;
          chip.classList.toggle('is-active', active);
          chip.textContent = (active ? '✓ ' : '') + chip.dataset.label;
        });
        syncBadges();
      });
    });
    $$('[data-moment-side]', slot).forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = bot.moments.find((item) => item.id === btn.dataset.momentSide);
        if (m) spawnSideChatAndJump(tx(m.title), tx(m.body).slice(0, 48) + '…');
      });
    });
    $$('[data-moment-space]', slot).forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = bot.moments.find((item) => item.id === btn.dataset.momentSpace);
        if (!m) return;
        bot.spaces.unshift({
          id: 'sp-' + Date.now(),
          docKind: 'memory',
          title: m.title,
          tag: m.category,
          brief: m.body,
          checklist: [{ id: 'mc-' + Date.now(), text: { zh: '延展这条观察并记录行动项', en: 'Expand this observation into concrete steps' }, done: false }],
          bgTraces: [],
        });
        state.spacesSub = 'spaces';
        const subWrap = $('#spaces-sub-cosmos');
        $$('.cosmos-tab', subWrap).forEach((tb) => tb.classList.toggle('is-active', tb.dataset.spacesSub === 'spaces'));
        syncCosmosThumb(subWrap, $('.cosmos-thumb', subWrap));
        renderHubSpacesSlot(bot);
      });
    });
  }
}

function mountHubEvolution(body, bot) {
  const pending = pendingApprovalsCount(bot);
  body.innerHTML = `
    <div class="hub-pane-anim">
      <div class="hub-sub-header">
        <p id="evo-sub-desc" class="hub-sub-desc"></p>
        <div id="evo-sub-cosmos" class="cosmos-tabs sub-cosmos" data-cosmos-wrap>
          <span class="cosmos-thumb" aria-hidden="true"></span>
          <button class="cosmos-tab ${state.evoSub === 'approvals' ? 'is-active' : ''}" type="button" data-evo-sub="approvals">
            <span>${escapeHtml(t('subApprovals'))}</span>
            <span id="evo-sub-pending-badge" class="nav-badge ${pending === 0 ? 'hidden' : ''}">${pending}</span>
          </button>
          <button class="cosmos-tab ${state.evoSub === 'lab' ? 'is-active' : ''}" type="button" data-evo-sub="lab">${escapeHtml(t('subLab'))}</button>
        </div>
      </div>
      <div id="hub-evo-slot"></div>
    </div>
  `;
  const subWrap = $('#evo-sub-cosmos', body);
  const subThumb = $('.cosmos-thumb', subWrap);
  $$('[data-evo-sub]', subWrap).forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.evoSub;
      if (state.evoSub === next) return;
      state.evoSub = next;
      $$('.cosmos-tab', subWrap).forEach((tb) => tb.classList.toggle('is-active', tb.dataset.evoSub === next));
      syncCosmosThumb(subWrap, subThumb);
      renderHubEvoSlot(bot);
    });
  });
  renderHubEvoSlot(bot);
}

function renderHubEvoSlot(bot) {
  $('#evo-sub-desc').textContent = state.evoSub === 'approvals' ? t('evoSubApprovals') : t('evoSubLab');
  const slot = $('#hub-evo-slot');

  if (state.evoSub === 'approvals') {
    if (bot.approvals.length === 0) {
      slot.innerHTML = `<div class="empty-calm inline-body-fade"><h3>${escapeHtml(t('noApprovalsTitle'))}</h3><p>${escapeHtml(t('noApprovalsDesc'))}</p></div>`;
      return;
    }
    slot.innerHTML = `
      <div class="approvals-stack inline-body-fade">
        ${bot.approvals
          .map((a) => {
            const layer = state.inlineApprovalLayers[a.id] || 'summary';
            return `
          <article class="approval-card dia-hover-host" data-hub-app-card="${a.id}">
            <div class="inline-approval-head">
              <div class="approval-title-group">
                ${diaStackHtml(a.docKind || 'code')}
                <div>
                  <h2 class="approval-title">${escapeHtml(tx(a.title))}</h2>
                  <div class="inline-approval-sub">${escapeHtml(tx(a.kind))}</div>
                </div>
              </div>
              <div class="cosmos-tabs sub-cosmos" data-cosmos-wrap>
                <span class="cosmos-thumb" aria-hidden="true"></span>
                <button class="cosmos-tab ${layer === 'summary' ? 'is-active' : ''}" type="button" data-hub-layer-app="${a.id}" data-layer="summary">${escapeHtml(t('summaryTab'))}</button>
                <button class="cosmos-tab ${layer === 'diff' ? 'is-active' : ''}" type="button" data-hub-layer-app="${a.id}" data-layer="diff">${escapeHtml(t('diffTab'))}</button>
              </div>
            </div>
            <div class="hub-approval-body">${renderApprovalBodyHtml(a, layer)}</div>
            <div class="approval-actions-row">
              <div style="display:flex;align-items:center;gap:10px">
                <span class="approval-metric-text">${escapeHtml(tx(a.metric))}</span>
                <span class="approval-resolved-note">${a.status === 'pending' ? '' : escapeHtml(a.status === 'approved' ? t('approvedNote') : t('rejectedNote'))}</span>
              </div>
              <div class="hub-app-btn-slot">
                ${
                  a.status === 'pending'
                    ? `<div class="btn-group">
                        <button class="soft-btn" type="button" data-evo-resolve="${a.id}" data-decision="rejected">${escapeHtml(t('rejectBtn'))}</button>
                        <button class="primary-btn" type="button" data-evo-resolve="${a.id}" data-decision="approved">${escapeHtml(t('approveBtn'))}</button>
                      </div>`
                    : ''
                }
              </div>
            </div>
          </article>
        `;
          })
          .join('')}
      </div>
    `;
    $$('[data-hub-layer-app]', slot).forEach((btn) => {
      btn.addEventListener('click', () => {
        const appId = btn.dataset.hubLayerApp;
        const nextLayer = btn.dataset.layer;
        const currentLayer = state.inlineApprovalLayers[appId] || 'summary';
        if (currentLayer === nextLayer) return;
        state.inlineApprovalLayers[appId] = nextLayer;
        const card = btn.closest('.approval-card');
        const wrap = btn.closest('[data-cosmos-wrap]');
        $$('.cosmos-tab', wrap).forEach((tb) => tb.classList.toggle('is-active', tb.dataset.layer === nextLayer));
        syncCosmosThumb(wrap, $('.cosmos-thumb', wrap));
        const appObj = bot.approvals.find((x) => x.id === appId);
        if (appObj) $('.hub-approval-body', card).innerHTML = renderApprovalBodyHtml(appObj, nextLayer);
      });
    });
    $$('[data-evo-resolve]', slot).forEach((btn) => {
      btn.addEventListener('click', () => resolveApproval(btn.dataset.evoResolve, btn.dataset.decision));
    });
    syncAllThumbs();
  } else if (!bot.lab) {
    slot.innerHTML = `<div class="empty-calm inline-body-fade"><h3>${escapeHtml(t('noLabTitle'))}</h3><p>${escapeHtml(t('noLabDesc'))}</p></div>`;
  } else {
    const lab = bot.lab;
    const pct = Math.round((lab.windowHours / lab.totalHours) * 100);
    slot.innerHTML = `
      <div class="lab-surface inline-body-fade">
        <div class="hub-sub-header" style="margin-bottom:0">
          <h2 class="approval-title">${escapeHtml(tx(lab.title))}</h2>
          <div class="btn-group">
            <button class="soft-btn" type="button" id="lab-rollback-btn">${escapeHtml(t('rollbackBtn'))}</button>
            <button class="primary-btn" type="button" id="lab-promote-btn">${escapeHtml(t('promoteBtn'))}</button>
          </div>
        </div>
        <div class="kpi-strip">
          ${lab.kpis.map((k) => `<div class="kpi-item"><div class="kpi-value ${k.accent ? 'is-accent' : ''}">${escapeHtml(k.value)}</div><div class="kpi-label">${escapeHtml(tx(k.label))}</div></div>`).join('')}
        </div>
        <div class="progress-wrap">
          <div class="progress-head"><span>${escapeHtml(t('observationWindow'))}</span><span style="font-family:var(--font-mono)">${lab.windowHours}/${lab.totalHours}h</span></div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>
        <table class="eval-table">
          <thead><tr><th>${escapeHtml(t('colSplit'))}</th><th class="num">${escapeHtml(t('colBaseline'))}</th><th class="num">${escapeHtml(t('colCandidate'))}</th><th class="num">${escapeHtml(t('colDelta'))}</th></tr></thead>
          <tbody>${lab.splits.map((s) => `<tr><td style="font-family:var(--font-mono);font-size:12px">${escapeHtml(s.name)}</td><td class="num">${escapeHtml(s.base)}</td><td class="num">${escapeHtml(s.cand)}</td><td class="num eval-delta">${escapeHtml(s.delta)}</td></tr>`).join('')}</tbody>
        </table>
      </div>
    `;
    $('#lab-promote-btn', slot)?.addEventListener('click', () => showToast(t('toastPromoted')));
    $('#lab-rollback-btn', slot)?.addEventListener('click', () => showToast(t('toastRollback')));
  }
}

function mountHubProfile(body, bot) {
  const facts = bot.memoryFacts[state.lang] || bot.memoryFacts.zh || [];
  body.innerHTML = `
    <div class="hub-pane-anim hub-two-col">
      <div class="hub-surface-box">
        <div class="section-kicker">SOUL.md · ${escapeHtml(tx(bot.name))}</div>
        <textarea id="soul-md-editor" class="md-editor">${escapeHtml(bot.soulMd)}</textarea>
        <div style="display:flex;justify-content:flex-end"><button class="primary-sm-btn" type="button" id="save-soul-btn">${escapeHtml(t('saveMdBtn'))}</button></div>
        <div class="section-kicker" style="margin-top:4px">${escapeHtml(t('isolatedMemoryHeading'))} (${bot.memoryCount})</div>
        <div class="memory-facts-list">${facts.map((f) => `<div class="memory-fact-item">${escapeHtml(f)}</div>`).join('')}</div>
      </div>
      <div class="hub-surface-box">
        <div class="section-kicker">${escapeHtml(t('drawerTabSkills'))}</div>
        ${
          bot.skills.length === 0
            ? `<p class="hub-sub-desc" style="padding:10px 2px">${escapeHtml(t('noSkillsDesc'))}</p>`
            : bot.skills
                .map(
                  (sk, idx) => `
          <div class="skill-item">
            <div><strong>${escapeHtml(tx(sk.name))}</strong><small>${escapeHtml(tx(sk.desc))}</small></div>
            <button class="${sk.enabled ? 'primary-sm-btn' : 'soft-pill-btn'}" type="button" data-toggle-skill="${idx}">${escapeHtml(sk.enabled ? t('activeLabel') : t('pausedLabel'))}</button>
          </div>
        `
                )
                .join('')
        }
      </div>
    </div>
  `;
  $('#save-soul-btn', body).addEventListener('click', () => {
    bot.soulMd = $('#soul-md-editor', body).value;
    showToast(t('toastSavedMd'));
  });
  $$('[data-toggle-skill]', body).forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.toggleSkill);
      bot.skills[idx].enabled = !bot.skills[idx].enabled;
      btn.className = bot.skills[idx].enabled ? 'primary-sm-btn' : 'soft-pill-btn';
      btn.textContent = bot.skills[idx].enabled ? t('activeLabel') : t('pausedLabel');
    });
  });
}

function mountHubSettings(body, bot) {
  const tiers = [
    { id: 'cautious', title: t('autonomyCautious'), desc: t('autonomyCautiousDesc'), tone: 'slate', icon: 'shield' },
    { id: 'balanced', title: t('autonomyBalanced'), desc: t('autonomyBalancedDesc'), tone: 'cobalt', icon: 'clock' },
    { id: 'explore', title: t('autonomyExplore'), desc: t('autonomyExploreDesc'), tone: 'plum', icon: 'spark' },
  ];
  const curTier = tiers.find((x) => x.id === bot.autonomy) || tiers[1];
  const accents =
    DNA === 'chromatic'
      ? [
          { id: 'misty-indigo', hex: '#3b5482' },
          { id: 'cobalt', hex: '#284a99' },
          { id: 'smoked-iris', hex: '#594b7a' },
          { id: 'terracotta', hex: '#a85540' },
          { id: 'espresso', hex: '#473c35' },
          { id: 'graphite', hex: '#333b48' },
        ]
      : [
          { id: 'indigo', hex: '#1e3a7a' },
          { id: 'terracotta', hex: '#b85236' },
          { id: 'plum', hex: '#644da8' },
          { id: 'burgundy', hex: '#6b273e' },
        ];

  body.innerHTML = `
    <div class="hub-pane-anim hub-two-col">
      <div class="hub-surface-box">
        <div class="section-kicker">${escapeHtml(t('autonomyHeading'))}</div>
        <button class="settings-family-pill" type="button" id="cycle-autonomy-pill">
          <span class="family-trace-main">
            <span class="family-roll-window"><span class="family-roll-label">${escapeHtml(curTier.title)}</span></span>
            <span class="family-roll-sub">${escapeHtml(curTier.desc)}</span>
          </span>
          <span class="family-dot-capsule" aria-hidden="true">
            ${tiers.map((tr) => `<span class="family-dot-node" data-tier-id="${tr.id}" data-tone="${tr.tone}" data-active="${tr.id === bot.autonomy}">${fineGlyph(tr.icon)}</span>`).join('')}
          </span>
        </button>

        <div class="section-kicker" style="margin-top:4px">${escapeHtml(t('modelHeading'))}</div>
        <div class="setting-row">
          <span id="settings-model-val" style="font-family:var(--font-mono);font-size:12.5px">${escapeHtml(bot.model)}</span>
          <button class="soft-pill-btn" type="button" id="cycle-model-btn">${escapeHtml(t('switchModelBtn'))}</button>
        </div>

        <div class="setting-row">
          <div><strong>${escapeHtml(t('bgPauseHeading'))}</strong><small>${escapeHtml(t('bgPauseDesc'))}</small></div>
          <button class="${bot.bgPaused ? 'soft-pill-btn' : 'primary-sm-btn'}" type="button" id="toggle-bg-pause">${escapeHtml(bot.bgPaused ? t('pausedLabel') : t('activeLabel'))}</button>
        </div>
      </div>

      <div class="hub-surface-box">
        <div class="section-kicker">${escapeHtml(t('appearanceHeading'))}</div>
        <div class="setting-row">
          <div><strong>${escapeHtml(t('accentLabel'))}</strong></div>
          <div class="accent-dots-row">
            ${accents.map((a) => `<button type="button" class="accent-dot-btn ${state.accent === a.id ? 'is-active' : ''}" data-set-accent="${a.id}" style="--dot-c:${a.hex}" aria-label="${a.id}"></button>`).join('')}
          </div>
        </div>
        <div class="setting-row">
          <div><strong>${escapeHtml(t('langLabel'))}</strong></div>
          <div class="btn-group">
            <button class="${state.lang === 'zh' ? 'primary-sm-btn' : 'soft-pill-btn'}" type="button" data-set-lang="zh">中文</button>
            <button class="${state.lang === 'en' ? 'primary-sm-btn' : 'soft-pill-btn'}" type="button" data-set-lang="en">English</button>
          </div>
        </div>
      </div>
    </div>
  `;

  const pillBtn = $('#cycle-autonomy-pill', body);
  pillBtn.addEventListener('click', () => {
    const order = ['cautious', 'balanced', 'explore'];
    const nextId = order[(order.indexOf(bot.autonomy) + 1) % order.length];
    bot.autonomy = nextId;
    const nextTier = tiers.find((x) => x.id === nextId);
    rollFamilyReadout($('.family-trace-main', pillBtn), nextTier.title, nextTier.desc);
    $$('.family-dot-node', pillBtn).forEach((node) => {
      node.dataset.active = String(node.dataset.tierId === nextId);
    });
  });

  $('#cycle-model-btn', body).addEventListener('click', () => {
    const models = ['claude-sonnet-4.5', 'gpt-5.4', 'claude-opus-4.1'];
    bot.model = models[(models.indexOf(bot.model) + 1) % models.length];
    $('#settings-model-val', body).textContent = bot.model;
  });

  $('#toggle-bg-pause', body).addEventListener('click', (e) => {
    bot.bgPaused = !bot.bgPaused;
    e.currentTarget.className = bot.bgPaused ? 'soft-pill-btn' : 'primary-sm-btn';
    e.currentTarget.textContent = bot.bgPaused ? t('pausedLabel') : t('activeLabel');
  });

  $$('[data-set-accent]', body).forEach((btn) => {
    btn.addEventListener('click', () => {
      applyAccent(btn.dataset.setAccent);
    });
  });

  $$('[data-set-lang]', body).forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.lang === btn.dataset.setLang) return;
      state.lang = btn.dataset.setLang;
      renderAll();
    });
  });
}

function switchBot(botId, stayInHub = false) {
  if (botId === state.activeBotId) return;
  state.activeBotId = botId;
  state.sideSheetOpen = false;
  state.distillOpen = false;
  renderTopBar();
  renderDialogueView();
  $('#main-chat-scroll').scrollTop = 0;

  if (state.hubOpen) {
    const bot = getBot();
    $$('[data-hub-switch-bot]').forEach((chip) => chip.classList.toggle('is-active', chip.dataset.hubSwitchBot === botId));
    $('#hub-hero-avatar').innerHTML = dnaAvatarSvg(bot.color);
    $('#hub-hero-name').textContent = tx(bot.name);
    syncBadges();
    renderHubBody();
  }
  if (!stayInHub) closeHub();
  showToast(t('toastSwitched', tx(getBot().name)));
}

function resolveApproval(appId, decision) {
  const bot = getBot();
  const app = bot.approvals.find((a) => a.id === appId);
  if (!app) return;
  app.status = decision;
  const note = decision === 'approved' ? t('approvedNote') : t('rejectedNote');

  const inlineCard = $(`[data-inline-app-card="${appId}"]`);
  if (inlineCard) $('.inline-approval-actions', inlineCard).innerHTML = `<span class="approval-resolved-note">${escapeHtml(note)}</span>`;
  const hubCard = $(`[data-hub-app-card="${appId}"]`);
  if (hubCard) {
    $('.approval-resolved-note', hubCard).textContent = note;
    $('.hub-app-btn-slot', hubCard).innerHTML = '';
  }
  syncBadges();
  syncAllThumbs();
  showToast(decision === 'approved' ? t('toastApproved') : t('toastRejected'));
}

function ensureSubModals() {
  const root = $('#app');
  if (!root) return;
  if (!$('#new-side-modal')) {
    const el = document.createElement('div');
    el.id = 'new-side-modal';
    el.className = 'modal-card hidden';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.innerHTML = `
      <div class="modal-header"><h2 class="modal-title" data-i18n="sideChatModalTitle"></h2><button id="side-modal-close-btn" class="icon-sm-btn" type="button" aria-label="Close"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
      <p class="modal-desc" data-i18n="sideChatModalDesc"></p>
      <div id="side-modal-anchor-quote" class="modal-anchor-quote hidden"></div>
      <form id="new-side-form" class="modal-form">
        <label class="field-group"><span class="field-label" data-i18n="sideChatTopicLabel"></span><input id="new-side-topic-input" class="text-input" type="text" required /></label>
        <div class="modal-actions"><button id="side-modal-cancel-btn" class="soft-btn" type="button" data-i18n="cancel"></button><button class="primary-btn" type="submit" data-i18n="sideChatCreateConfirm"></button></div>
      </form>
    `;
    root.appendChild(el);
  }
  if (!$('#new-space-modal')) {
    const el = document.createElement('div');
    el.id = 'new-space-modal';
    el.className = 'modal-card hidden';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.innerHTML = `
      <div class="modal-header"><h2 class="modal-title" data-i18n="spaceModalTitle"></h2><button id="space-modal-close-btn" class="icon-sm-btn" type="button" aria-label="Close"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
      <p class="modal-desc" data-i18n="spaceModalDesc"></p>
      <form id="new-space-form" class="modal-form">
        <label class="field-group"><span class="field-label" data-i18n="spaceNameLabel"></span><input id="new-space-name-input" class="text-input" type="text" required /></label>
        <label class="field-group"><span class="field-label" data-i18n="spaceBriefLabel"></span><input id="new-space-brief-input" class="text-input" type="text" /></label>
        <div class="modal-actions"><button id="space-modal-cancel-btn" class="soft-btn" type="button" data-i18n="cancel"></button><button class="primary-btn" type="submit" data-i18n="spaceCreateConfirm"></button></div>
      </form>
    `;
    root.appendChild(el);
  }
}

function hasOpenSubModal() {
  return ['#new-bot-modal', '#new-side-modal', '#new-space-modal'].some((sel) => {
    const el = $(sel);
    return el && !el.classList.contains('hidden');
  });
}

function closeAllSubModals() {
  $('#modal-backdrop')?.classList.add('hidden');
  ['#new-bot-modal', '#new-side-modal', '#new-space-modal'].forEach((sel) => $(sel)?.classList.add('hidden'));
}

function createSideChatPrompt(anchorText = '') {
  closeAllSubModals();
  state.pendingSideAnchor = anchorText || '';
  $('#modal-backdrop').classList.remove('hidden');
  $('#new-side-modal').classList.remove('hidden');
  const quoteEl = $('#side-modal-anchor-quote');
  if (state.pendingSideAnchor) {
    quoteEl.textContent = `${t('sideAnchorPrefix')}${state.pendingSideAnchor}`;
    quoteEl.classList.remove('hidden');
  } else {
    quoteEl.classList.add('hidden');
  }
  const input = $('#new-side-topic-input');
  input.value = '';
  requestAnimationFrame(() => input.focus());
}

function openNewSpaceModal() {
  closeAllSubModals();
  $('#modal-backdrop').classList.remove('hidden');
  $('#new-space-modal').classList.remove('hidden');
  const nameInput = $('#new-space-name-input');
  nameInput.value = '';
  $('#new-space-brief-input').value = '';
  requestAnimationFrame(() => nameInput.focus());
}

function spawnSideChatAndJump(topic, anchorText = '') {
  const bot = getBot();
  const id = 'sc-' + Date.now();
  bot.sideChats.unshift({
    id,
    docKind: 'memory',
    topic: { zh: topic, en: topic },
    status: 'active',
    anchorText: { zh: anchorText, en: anchorText },
    messages: [{ id: 'scm-' + Date.now(), role: 'assistant', content: { zh: `已为你在这个 Bot（${tx(bot.name)}）下开启「${topic}」旁聊，聊完可随时沉淀结论回主对话。`, en: `Opened side chat “${topic}” under ${tx(bot.name)}.` } }],
  });
  state.activeSideChatByBot[bot.id] = id;
  state.distillOpen = false;
  closeHub();
  openSideSheet();
}

function openNewBotModal() {
  closeAllSubModals();
  $('#modal-backdrop').classList.remove('hidden');
  $('#new-bot-modal').classList.remove('hidden');
  $('#new-bot-name-input').value = '';
  $('#new-bot-role-input').value = '';
  $$('.color-chip').forEach((c) => c.classList.toggle('is-selected', c.dataset.color === state.newBotColor));
  requestAnimationFrame(() => $('#new-bot-name-input').focus());
}

function closeNewBotModal() {
  closeAllSubModals();
}

function renderAll() {
  renderStaticI18n();
  renderTopBar();
  renderDialogueView();
  if (state.hubOpen) {
    renderHubChrome();
    renderHubBody();
  }
  syncAllThumbs();
}

function applyAccent(nextAccent) {
  state.accent = nextAccent;
  document.documentElement.setAttribute('data-accent', nextAccent);
  $$('[data-set-accent]').forEach((b) => b.classList.toggle('is-active', b.dataset.setAccent === nextAccent));
  $$('[data-quick-accent]').forEach((b) => {
    const active = b.dataset.quickAccent === nextAccent;
    b.classList.toggle('is-active', active);
    if (active && $('#tasting-label')) $('#tasting-label').textContent = b.dataset.accentName || '';
  });
}

function updateHorizontalFade(el) {
  if (!el) return;
  const maxScroll = el.scrollWidth - el.clientWidth;
  el.classList.toggle('has-fade-left', el.scrollLeft > 4);
  el.classList.toggle('has-fade-right', maxScroll > 4 && el.scrollLeft < maxScroll - 4);
}

function enableDragScroll(el) {
  if (!el || el.dataset.dragBound) return;
  el.dataset.dragBound = '1';
  let isDown = false;
  let didDrag = false;
  let startX = 0;
  let startScrollLeft = 0;

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    isDown = true;
    didDrag = false;
    startX = e.clientX;
    startScrollLeft = el.scrollLeft;
  });

  window.addEventListener('pointermove', (e) => {
    if (!isDown) return;
    const dx = e.clientX - startX;
    if (!didDrag && Math.abs(dx) > 4) {
      didDrag = true;
      el.classList.add('is-dragging');
    }
    if (didDrag) {
      el.scrollLeft = startScrollLeft - dx;
      updateHorizontalFade(el);
    }
  });

  const endDrag = () => {
    if (!isDown) return;
    isDown = false;
    el.classList.remove('is-dragging');
    if (didDrag) setTimeout(() => { didDrag = false; }, 0);
  };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  el.addEventListener(
    'click',
    (e) => {
      if (didDrag) {
        e.preventDefault();
        e.stopPropagation();
        didDrag = false;
      }
    },
    true
  );

  el.addEventListener(
    'wheel',
    (e) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
        updateHorizontalFade(el);
      }
    },
    { passive: false }
  );

  el.addEventListener('scroll', () => updateHorizontalFade(el), { passive: true });
}

function init() {
  ensureSubModals();
  enableDragScroll($('#side-tabs-row'));
  enableDragScroll($('#hub-bot-strip'));
  $$('[data-quick-accent]').forEach((btn) => {
    btn.addEventListener('click', () => applyAccent(btn.dataset.quickAccent));
  });
  $('#bot-hub-trigger').addEventListener('click', () => openHub());
  $('#hub-close-btn').addEventListener('click', closeHub);
  $('#hub-back-chat').addEventListener('click', closeHub);
  $('#hub-backdrop').addEventListener('click', closeHub);

  $$('#hub-nav-tabs .cosmos-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTab = btn.dataset.hubTab;
      if (state.hubTab === nextTab) return;
      state.hubTab = nextTab;
      $$('#hub-nav-tabs .cosmos-tab').forEach((tb) => {
        const active = tb.dataset.hubTab === nextTab;
        tb.classList.toggle('is-active', active);
        tb.setAttribute('aria-selected', String(active));
      });
      syncCosmosThumb($('#hub-nav-tabs'), $('#hub-nav-thumb'));
      renderHubBody();
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (hasOpenSubModal()) closeAllSubModals();
    else if (state.hubOpen) closeHub();
    else if (state.sideSheetOpen) closeSideSheet();
  });

  $('#side-edge-pill').addEventListener('click', openSideSheet);
  $('#side-close-btn').addEventListener('click', closeSideSheet);
  $('#composer-branch-btn').addEventListener('click', () => createSideChatPrompt(''));

  $('#side-distill-toggle').addEventListener('click', () => {
    const bot = getBot();
    const sc = bot.sideChats.find((s) => s.id === state.activeSideChatByBot[bot.id]);
    if (!sc) return;
    state.distillOpen = !state.distillOpen;
    if (state.distillOpen) {
      $('#distill-textarea').value =
        state.lang === 'zh'
          ? `关于「${tx(sc.topic)}」的旁聊结论已确认，按当前方案推进并保留隔离记录。`
          : `Confirmed takeaway from “${tx(sc.topic)}” and synced back into main conversation.`;
    }
    $('#distill-expand').dataset.open = String(state.distillOpen);
  });
  $('#distill-cancel-btn').addEventListener('click', () => {
    state.distillOpen = false;
    $('#distill-expand').dataset.open = 'false';
  });
  $('#distill-confirm-btn').addEventListener('click', () => {
    const bot = getBot();
    const sc = bot.sideChats.find((s) => s.id === state.activeSideChatByBot[bot.id]);
    const summary = $('#distill-textarea').value.trim();
    if (!sc || !summary) return;
    sc.status = 'distilled';
    const distilledMsg = { id: 'distill-' + Date.now(), role: 'assistant', isDistilled: true, topic: sc.topic, time: new Date().toTimeString().slice(0, 5), content: { zh: summary, en: summary } };
    bot.messages.push(distilledMsg);
    $('#main-message-list').appendChild(buildMessageElement(distilledMsg, bot));
    $('#main-chat-scroll').scrollTo({ top: $('#main-chat-scroll').scrollHeight, behavior: 'smooth' });
    if ($('#distill-memory-check').checked) {
      bot.memoryCount += 1;
      bot.memoryFacts.zh.unshift(summary);
      bot.memoryFacts.en.unshift(summary);
    }
    state.distillOpen = false;
    $('#distill-expand').dataset.open = 'false';
    const tabChip = $(`[data-select-side="${sc.id}"]`);
    if (tabChip) {
      tabChip.classList.add('is-distilled');
      tabChip.textContent = `${tx(sc.topic)} · ${t('distilledBadge')}`;
    }
    syncBadges();
    showToast(t('toastDistilled'));
  });

  $('#main-composer-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#main-composer-input');
    const text = input.value.trim();
    if (!text) return;
    const bot = getBot();
    const now = new Date().toTimeString().slice(0, 5);
    const uMsg = { id: 'u-' + Date.now(), role: 'user', time: now, content: { zh: text, en: text } };
    bot.messages.push(uMsg);
    input.value = '';
    $('#main-message-list').appendChild(buildMessageElement(uMsg, bot));
    const scrollEl = $('#main-chat-scroll');
    scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: 'smooth' });
    setTimeout(() => {
      const aMsg = { id: 'a-' + Date.now(), role: 'assistant', time: new Date().toTimeString().slice(0, 5), content: { zh: `收到，已基于「${tx(bot.name)}」的独立上下文记下这条进展。`, en: `Noted within ${tx(bot.name)}’s isolated context.` } };
      bot.messages.push(aMsg);
      $('#main-message-list').appendChild(buildMessageElement(aMsg, bot));
      scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: 'smooth' });
    }, 240);
  });

  $('#side-composer-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#side-composer-input');
    const text = input.value.trim();
    if (!text) return;
    const bot = getBot();
    const sc = bot.sideChats.find((s) => s.id === state.activeSideChatByBot[bot.id]);
    if (!sc) return;
    const uMsg = { id: 'su-' + Date.now(), role: 'user', content: { zh: text, en: text } };
    sc.messages.push(uMsg);
    input.value = '';
    appendSideMessageInPlace(sc, uMsg);
    setTimeout(() => {
      const aMsg = { id: 'sa-' + Date.now(), role: 'assistant', content: { zh: '已补充到这条旁聊；确认后可随时「沉淀回主线」。', en: 'Added to this branch. Distill to main whenever ready.' } };
      sc.messages.push(aMsg);
      appendSideMessageInPlace(sc, aMsg);
    }, 220);
  });

  $('#modal-close-btn').addEventListener('click', closeAllSubModals);
  $('#modal-cancel-btn').addEventListener('click', closeAllSubModals);
  $('#side-modal-close-btn')?.addEventListener('click', closeAllSubModals);
  $('#side-modal-cancel-btn')?.addEventListener('click', closeAllSubModals);
  $('#space-modal-close-btn')?.addEventListener('click', closeAllSubModals);
  $('#space-modal-cancel-btn')?.addEventListener('click', closeAllSubModals);
  $('#modal-backdrop').addEventListener('click', closeAllSubModals);

  $('#new-side-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const topic = $('#new-side-topic-input').value.trim();
    if (!topic) return;
    const anchor = state.pendingSideAnchor;
    state.pendingSideAnchor = '';
    closeAllSubModals();
    spawnSideChatAndJump(topic, anchor);
  });

  $('#new-space-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = $('#new-space-name-input').value.trim();
    const brief = $('#new-space-brief-input').value.trim();
    if (!title) return;
    const bot = getBot();
    bot.spaces.unshift({
      id: 'sp-' + Date.now(),
      docKind: 'space',
      title: { zh: title, en: title },
      tag: { zh: '新建空间', en: 'New Space' },
      brief: { zh: brief || t('spaceDefaultBrief'), en: brief || t('spaceDefaultBrief') },
      checklist: [{ id: 'c-' + Date.now(), text: { zh: '梳理第一阶段目标', en: 'Outline first milestone' }, done: false }],
      bgTraces: [],
    });
    closeAllSubModals();
    if (state.hubOpen && state.hubTab === 'spaces') renderHubSpacesSlot(bot);
  });
  $$('.color-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.newBotColor = chip.dataset.color;
      $$('.color-chip').forEach((c) => c.classList.toggle('is-selected', c === chip));
    });
  });

  $('#new-bot-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('#new-bot-name-input').value.trim();
    const role = $('#new-bot-role-input').value.trim();
    if (!name || !role) return;
    const id = 'bot-' + Date.now();
    state.bots.push({
      id,
      color: state.newBotColor,
      avatarChar: { zh: name[0], en: name[0] },
      name: { zh: name, en: name },
      role: { zh: role, en: role },
      greeting: { zh: '', en: '' },
      memoryCount: 0,
      autonomy: 'balanced',
      model: 'claude-sonnet-4.5',
      bgPaused: false,
      soulMd: `# SOUL.md — ${name}\n- ${role}\n- 记忆与主对话完全独立隔离。`,
      memoryFacts: { zh: ['尚未沉淀记忆事实。'], en: ['No isolated memories yet.'] },
      skills: [],
      messages: [{ id: 'init-' + Date.now(), role: 'assistant', time: new Date().toTimeString().slice(0, 5), content: { zh: '这个新 Bot 已建立完全独立的人设与空记忆库。', en: 'Clean isolated memory vault initialized.' } }],
      sideChats: [],
      spaces: [],
      moments: [],
      approvals: [],
      lab: null,
    });
    closeNewBotModal();
    state.activeBotId = id;
    state.sideSheetOpen = false;
    closeHub();
    renderAll();
    showToast(t('toastNewBot', name));
  });

  window.addEventListener('resize', syncAllThumbs);
  if (document.fonts?.ready) document.fonts.ready.then(syncAllThumbs);
  renderAll();
}

init();
