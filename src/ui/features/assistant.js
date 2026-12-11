// @ts-check
import { getAiConfig, askGroundedAssistant, generateCosmeticsRoutine } from '../../services/ai/aiService.js';
import { getEnrichedLibrary } from '../../services/databaseService.js';
import { getStudyDisclaimer, renderSafeMarkdown } from '../../domain/grounding.js';
import { getCosmeticBrandCounts } from '../../domain/search.js';
import { ROUTINE_PROFILES, ROUTINE_SCOPES } from '../../domain/cosmeticsRoutine.js';
import { navigateToLibraryItem } from './library.js';
import { t, getLang } from '../i18n/i18n.js';
import { openSheet } from '../components/sheet.js';
import { esc as escapeHtml } from '../utils/html.js';
import { normalizeSearch } from '../../domain/normalize.js';

const aiState = {
  /** @type {'chat' | 'routine'} */
  subTab: 'chat',
  lastConsumedHash: '',
  /** @type {Array<{ role: 'user' | 'model', text: string }>} */
  messages: [],
  /** @type {Array<any>} */
  attached: [],
  loading: false,
  error: '',
  routine: {
    profile: 'oily_combo',
    scope: 'full_routine',
    cosmeticBrand: '',
    notes: '',
    loading: false,
    error: '',
    /** @type {any | null} */
    result: null,
    candidateCount: 0
  }
};

function consumeAssistantDeepLink() {
  const hash = location.hash || '';
  if (hash === aiState.lastConsumedHash) return;
  aiState.lastConsumedHash = hash;
  const qIdx = hash.indexOf('?');
  if (qIdx === -1) return;
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  const sub = params.get('sub');
  if (sub === 'routine' || sub === 'chat') {
    aiState.subTab = sub;
  }
  if (sub === 'routine') {
    aiState.routine.cosmeticBrand = params.get('brand') || '';
  }
}

function openDrugPicker(allItems, onPicked) {
  const html = `
    <input class="input" id="picker-search" type="search" placeholder="${escapeHtml(t('assistant.pickSearchPlaceholder'))}" style="margin-bottom:10px;" />
    <div id="picker-list" class="drug-list" style="max-height:50dvh;overflow-y:auto;"></div>
  `;
  openSheet(t('assistant.pickSheetTitle'), html, (panel, close) => {
    const listEl = panel.querySelector('#picker-list');
    const renderList = (q) => {
      const nq = normalizeSearch(q);
      const filtered = allItems.filter((it) =>
        !nq || normalizeSearch(it.brandName).includes(nq) || normalizeSearch(it.activeIngredient).includes(nq)
      ).slice(0, 30);
      if (!listEl) return;
      listEl.innerHTML = filtered.map((it) => `
        <div class="detail-row" style="cursor:pointer;" data-pick-id="${escapeHtml(it.id)}">
          <div>
            <bdi class="ltr" dir="ltr" style="font-weight:700;">${escapeHtml(it.brandName)}</bdi>
            <div class="text-subtle ltr" dir="ltr" style="font-size:12px;">${escapeHtml([it.strength, it.dosageForm].filter(Boolean).join(' · '))}</div>
          </div>
          <span class="btn btn-tonal btn-sm">${t('assistant.attachBtn')}</span>
        </div>
      `).join('') || `<p class="text-muted">${t('assistant.noResults')}</p>`;

      listEl.querySelectorAll('[data-pick-id]').forEach((row) => {
        row.addEventListener('click', () => {
          const found = allItems.find((x) => x.id === row.getAttribute('data-pick-id'));
          if (found && !aiState.attached.some((a) => a.id === found.id)) {
            aiState.attached.push(found);
          }
          close();
          onPicked();
        });
      });
    };
    renderList('');
    panel.querySelector('#picker-search')?.addEventListener('input', (e) => renderList(/** @type {HTMLInputElement} */ (e.target).value));
  });
}

function renderRoutineResultHtml(res, candidateCount) {
  if (!res) return '';
  return `
    <section class="card" id="routine-result-card">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <h3 class="section-title" style="margin:0;">${escapeHtml(res.title || t('assistant.routineTitle'))}</h3>
        ${candidateCount > 0 ? `<span class="chip chip-class">${escapeHtml(t('assistant.groundedBadge', { candidates: candidateCount }))}</span>` : ''}
      </div>
      ${res.summary ? `<p class="text-muted" style="margin:0 0 12px;font-size:14px;line-height:1.5;">${escapeHtml(res.summary)}</p>` : ''}

      <div class="routine-sections">
        ${(res.sections || []).map((sec) => `
          <div class="routine-section">
            <h4 class="routine-section-heading">${escapeHtml(sec.heading)}</h4>
            <div class="routine-items">
              ${(sec.items || []).map((item) => {
                const meta = [item.cosmeticBrand, item.subLine, item.dosageForm].filter(Boolean).join(' · ');
                return `
                  <article class="routine-item-card" data-routine-item-id="${escapeHtml(item.id)}">
                    <div class="routine-item-head">
                      <div style="min-width:0;flex:1;">
                        ${item.step ? `<span class="chip chip-class" style="margin-bottom:4px;">${escapeHtml(item.step)}</span>` : ''}
                        <div class="ltr" dir="ltr" style="font-weight:700;font-size:15px;">${escapeHtml(item.brandName)}</div>
                        ${meta ? `<div class="text-subtle ltr" dir="ltr" style="font-size:12px;">${escapeHtml(meta)}</div>` : ''}
                      </div>
                      <button type="button" class="btn btn-tonal btn-sm" data-open-lib-item="${escapeHtml(item.id)}">${escapeHtml(t('assistant.openInLibraryBtn'))}</button>
                    </div>
                    ${item.why ? `<div class="routine-item-line"><strong>${escapeHtml(t('assistant.whyLabel'))}</strong> ${escapeHtml(item.why)}</div>` : ''}
                    ${item.tip ? `<div class="routine-item-tip"><strong>${escapeHtml(t('assistant.tipLabel'))}</strong> ${escapeHtml(item.tip)}</div>` : ''}
                  </article>
                `;
              }).join('')}
            </div>
          </div>
        `).join('')}
      </div>

      ${res.generalNote ? `
        <div class="banner banner-info" style="margin-top:12px;font-size:13px;flex-direction:column;align-items:flex-start;gap:4px;">
          <strong>${escapeHtml(t('assistant.generalNoteLabel'))}</strong>
          <span>${escapeHtml(res.generalNote)}</span>
        </div>
      ` : ''}
    </section>
  `;
}

export async function renderAssistantView(onRerender, onGoSettings) {
  consumeAssistantDeepLink();
  const lang = getLang();
  const cfg = await getAiConfig();
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;

  if (!cfg.enabled) {
    return {
      html: `
        <section class="card" style="text-align:center;padding:24px 16px;">
          <h2 class="section-title">${t('assistant.disabledTitle')}</h2>
          <p class="text-muted" style="margin:0 0 14px;font-size:14px;">${t('assistant.disabledDesc')}</p>
          <button class="btn btn-primary" id="btn-go-ai-settings" type="button">${t('assistant.openSettingsBtn')}</button>
        </section>
      `,
      bind: () => document.getElementById('btn-go-ai-settings')?.addEventListener('click', onGoSettings)
    };
  }

  if (!cfg.apiKey) {
    return {
      html: `
        <section class="card" style="text-align:center;padding:24px 16px;">
          <h2 class="section-title">${cfg.locked ? t('assistant.keyLockedTitle') : t('assistant.keyRequiredTitle')}</h2>
          <p class="text-muted" style="margin:0 0 14px;font-size:14px;">${cfg.locked ? t('assistant.keyLockedDesc') : t('assistant.keyRequiredDesc')}</p>
          <button class="btn btn-primary" id="btn-go-ai-settings" type="button">${cfg.locked ? t('assistant.unlockBtn') : t('assistant.setupKeyBtn')}</button>
        </section>
      `,
      bind: () => document.getElementById('btn-go-ai-settings')?.addEventListener('click', onGoSettings)
    };
  }

  const { items } = await getEnrichedLibrary();
  const cosmeticItems = items.filter((it) => (it.category || 'drug') === 'cosmetic');
  const cosmeticBrands = getCosmeticBrandCounts(cosmeticItems);
  if (aiState.routine.cosmeticBrand && !cosmeticBrands.some((b) => b.brand === aiState.routine.cosmeticBrand)) {
    aiState.routine.cosmeticBrand = '';
  }

  const subTabsHtml = `
    <div class="seg-tabs" style="margin-bottom:10px;">
      <button class="seg-btn ${aiState.subTab === 'chat' ? 'active' : ''}" data-ai-subtab="chat" type="button">${escapeHtml(t('assistant.tabChat'))}</button>
      <button class="seg-btn ${aiState.subTab === 'routine' ? 'active' : ''}" data-ai-subtab="routine" type="button">${escapeHtml(t('assistant.tabRoutine'))}</button>
    </div>
  `;

  if (aiState.subTab === 'routine') {
    const r = aiState.routine;
    const html = `
      ${subTabsHtml}
      <div class="banner banner-info" style="font-size:12px;">${getStudyDisclaimer(lang)}</div>
      ${offline ? `<div class="banner banner-warn">${t('assistant.offlineWarn')}</div>` : ''}
      ${cosmeticItems.length === 0 ? `<div class="banner banner-warn">${escapeHtml(t('assistant.noCosmeticsWarn'))}</div>` : ''}

      <section class="card">
        <h2 class="section-title" style="margin-bottom:6px;">${escapeHtml(t('assistant.routineTitle'))}</h2>
        <p class="text-muted" style="margin:0 0 12px;font-size:13px;">${escapeHtml(t('assistant.routineDesc'))}</p>

        <form id="cosmetics-routine-form" class="form-stack">
          <label class="field">
            <span>${escapeHtml(t('assistant.profileLabel'))}</span>
            <select class="input" id="routine-profile">
              ${ROUTINE_PROFILES.map((p) => `<option value="${escapeHtml(p.id)}" ${r.profile === p.id ? 'selected' : ''}>${escapeHtml(lang === 'en' ? p.en : p.ar)}</option>`).join('')}
            </select>
          </label>

          <label class="field">
            <span>${escapeHtml(t('assistant.scopeLabel'))}</span>
            <select class="input" id="routine-scope">
              ${ROUTINE_SCOPES.map((s) => `<option value="${escapeHtml(s.id)}" ${r.scope === s.id ? 'selected' : ''}>${escapeHtml(lang === 'en' ? s.en : s.ar)}</option>`).join('')}
            </select>
          </label>

          <label class="field">
            <span>${escapeHtml(t('assistant.brandLabel'))}</span>
            <select class="input ltr" dir="ltr" id="routine-brand">
              <option value="">${escapeHtml(t('assistant.allBrandsOpt', { count: cosmeticItems.length }))}</option>
              ${cosmeticBrands.map((b) => `<option value="${escapeHtml(b.brand)}" ${r.cosmeticBrand === b.brand ? 'selected' : ''}>${escapeHtml(b.brand)} (${b.count})</option>`).join('')}
            </select>
          </label>

          <label class="field">
            <span>${escapeHtml(t('assistant.notesLabel'))}</span>
            <input class="input" id="routine-notes" type="text" value="${escapeHtml(r.notes)}" placeholder="${escapeHtml(t('assistant.notesPlaceholder'))}" maxlength="240" />
          </label>

          <button class="btn btn-primary btn-block" id="btn-generate-routine" type="submit" ${offline || r.loading || cosmeticItems.length === 0 ? 'disabled' : ''}>
            ${escapeHtml(r.loading ? t('assistant.generatingBtn') : t('assistant.generateBtn'))}
          </button>
        </form>
      </section>

      ${r.loading ? `<section class="card text-muted" style="text-align:center;">${escapeHtml(t('assistant.generatingBtn'))}</section>` : ''}
      ${r.error ? `<div class="banner banner-warn" id="routine-error-banner">${escapeHtml(r.error)}</div>` : ''}
      ${renderRoutineResultHtml(r.result, r.candidateCount)}
    `;

    return {
      html,
      bind: () => {
        document.querySelectorAll('[data-ai-subtab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            aiState.subTab = btn.getAttribute('data-ai-subtab') === 'routine' ? 'routine' : 'chat';
            onRerender();
          });
        });

        document.getElementById('routine-profile')?.addEventListener('change', (e) => {
          aiState.routine.profile = /** @type {HTMLSelectElement} */ (e.target).value;
        });
        document.getElementById('routine-scope')?.addEventListener('change', (e) => {
          aiState.routine.scope = /** @type {HTMLSelectElement} */ (e.target).value;
        });
        document.getElementById('routine-brand')?.addEventListener('change', (e) => {
          aiState.routine.cosmeticBrand = /** @type {HTMLSelectElement} */ (e.target).value;
        });
        document.getElementById('routine-notes')?.addEventListener('input', (e) => {
          aiState.routine.notes = /** @type {HTMLInputElement} */ (e.target).value;
        });

        document.getElementById('cosmetics-routine-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (aiState.routine.loading || offline || cosmeticItems.length === 0) return;
          aiState.routine.loading = true;
          aiState.routine.error = '';
          onRerender();

          const res = await generateCosmeticsRoutine({
            profile: aiState.routine.profile,
            scope: aiState.routine.scope,
            cosmeticBrand: aiState.routine.cosmeticBrand,
            notes: aiState.routine.notes,
            lang: getLang()
          });
          aiState.routine.loading = false;
          if (!res.ok) {
            aiState.routine.error = res.error;
          } else {
            aiState.routine.result = res.routine;
            aiState.routine.candidateCount = res.candidateCount || 0;
          }
          onRerender();
        });

        document.querySelectorAll('[data-open-lib-item]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-open-lib-item') || '';
            if (id) navigateToLibraryItem(id);
          });
        });
      }
    };
  }

  const sendPrompt = async (text) => {
    const clean = text.trim();
    if (!clean || aiState.loading || offline) return;
    aiState.messages.push({ role: 'user', text: clean });
    aiState.loading = true;
    aiState.error = '';
    onRerender();

    const res = await askGroundedAssistant(aiState.messages, aiState.attached, getLang());
    aiState.loading = false;
    if (!res.ok) aiState.error = res.error;
    else aiState.messages.push({ role: 'model', text: res.text });
    onRerender();
  };

  const html = `
    ${subTabsHtml}
    <div class="banner banner-info" style="font-size:12px;">${getStudyDisclaimer(lang)}</div>
    ${offline ? `<div class="banner banner-warn">${t('assistant.offlineWarn')}</div>` : ''}

    <section class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h2 class="section-title" style="margin:0;">${t('assistant.attachedTitle', { count: aiState.attached.length })}</h2>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-tonal btn-sm" id="btn-pick-drug" type="button">${t('assistant.attachDrugBtn')}</button>
          ${aiState.messages.length > 0 ? `<button class="btn btn-ghost btn-sm" id="btn-clear-chat" type="button">${t('assistant.newChatBtn')}</button>` : ''}
        </div>
      </div>

      ${aiState.attached.length > 0 ? `
        <div class="chips" style="margin-bottom:10px;">
          ${aiState.attached.map((a, idx) => `<span class="chip chip-class ltr" dir="ltr">${escapeHtml(a.brandName)} <button type="button" data-rm-att="${idx}" style="border:0;background:none;cursor:pointer;color:inherit;">×</button></span>`).join('')}
        </div>
      ` : `<p class="text-subtle" style="margin:0 0 10px;font-size:13px;">${t('assistant.attachHint')}</p>`}

      <div class="filter-row">
        <button class="filter-chip" data-qa="explain" type="button">${t('assistant.qaExplain')}</button>
        <button class="filter-chip" data-qa="class" type="button">${t('assistant.qaClass')}</button>
        <button class="filter-chip" data-qa="compare" type="button">${t('assistant.qaCompare')}</button>
        <button class="filter-chip" data-qa="lookalike" type="button">${t('assistant.qaLookalike')}</button>
      </div>
    </section>

    <section class="chat-box">
      ${aiState.messages.length === 0 ? `<div class="card text-muted" style="text-align:center;font-size:14px;">${t('assistant.emptyChat')}</div>` : aiState.messages.map((m) => `
        <div class="chat-bubble ${m.role === 'user' ? 'chat-user' : 'chat-ai'}">
          ${m.role === 'user' ? escapeHtml(m.text) : renderSafeMarkdown(m.text)}
        </div>
      `).join('')}
      ${aiState.loading ? `<div class="chat-bubble chat-ai text-muted">${t('assistant.thinking')}</div>` : ''}
      ${aiState.error ? `<div class="banner banner-warn">${escapeHtml(aiState.error)}</div>` : ''}
    </section>

    <form id="ai-chat-form" class="search-bar">
      <input class="input" id="ai-chat-input" placeholder="${escapeHtml(t('assistant.inputPlaceholder'))}" ${offline || aiState.loading ? 'disabled' : ''} />
      <button class="btn btn-primary" type="submit" ${offline || aiState.loading ? 'disabled' : ''}>${t('assistant.sendBtn')}</button>
    </form>
  `;

  return {
    html,
    bind: () => {
      document.querySelectorAll('[data-ai-subtab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          aiState.subTab = btn.getAttribute('data-ai-subtab') === 'routine' ? 'routine' : 'chat';
          onRerender();
        });
      });
      document.getElementById('btn-pick-drug')?.addEventListener('click', () => openDrugPicker(items, onRerender));
      document.getElementById('btn-clear-chat')?.addEventListener('click', () => {
        aiState.messages = []; aiState.error = ''; onRerender();
      });
      document.querySelectorAll('[data-rm-att]').forEach((b) => {
        b.addEventListener('click', () => {
          aiState.attached.splice(Number(b.getAttribute('data-rm-att')), 1);
          onRerender();
        });
      });
      document.querySelectorAll('[data-qa]').forEach((b) => {
        b.addEventListener('click', () => {
          const action = b.getAttribute('data-qa');
          const names = aiState.attached.map((a) => a.brandName).join(t('assistant.andJoin'));
          if (action === 'explain') sendPrompt(names ? t('assistant.qaExplainPrompt', { names }) : t('assistant.qaExplainDefault'));
          if (action === 'class') sendPrompt(names ? t('assistant.qaClassPrompt', { names }) : t('assistant.qaClassDefault'));
          if (action === 'compare') sendPrompt(names ? t('assistant.qaComparePrompt', { names }) : t('assistant.qaCompareDefault'));
          if (action === 'lookalike') sendPrompt(names ? t('assistant.qaLookalikePrompt', { names }) : t('assistant.qaLookalikeDefault'));
        });
      });
      document.getElementById('ai-chat-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const inp = /** @type {HTMLInputElement} */ (document.getElementById('ai-chat-input'));
        const val = inp?.value || '';
        if (inp) inp.value = '';
        sendPrompt(val);
      });
    }
  };
}
