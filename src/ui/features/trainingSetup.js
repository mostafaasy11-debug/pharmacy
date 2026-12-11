// @ts-check
import { MODES, checkEligibility, getModeLabel } from '../../domain/quiz.js';
import { BROAD_CATEGORIES } from '../../domain/categories.js';
import { getCosmeticBrandCounts, getCosmeticCategoryCounts } from '../../domain/search.js';
import { startTrainingBatch, abandonSession } from '../../services/trainingService.js';
import { t, getLang } from '../i18n/i18n.js';
import { showToast } from '../components/shell.js';
import { esc as escapeHtml } from '../utils/html.js';
import { trState, cleanupTrainingObjectUrls } from './trainingState.js';

/**
 * Launch a focused training / Flashcards / Mistakes Review batch immediately from Home or Stats.
 * @param {{ mode?: string, category?: string, classFilter?: string, cosmeticBrand?: string, bookmarksOnly?: boolean, examMode?: boolean, batchSize?: number }} [opts]
 * @param {() => void} [onDone]
 */
export async function launchQuickTraining(opts = {}, onDone) {
  trState.category = opts.category || 'drug';
  trState.mode = opts.mode || 'mixed';
  trState.classFilter = opts.classFilter ?? '';
  trState.cosmeticBrandFilter = opts.cosmeticBrand ?? '';
  trState.bookmarksOnly = Boolean(opts.bookmarksOnly);
  trState.examMode = Boolean(opts.examMode);
  trState.lastSummary = null;
  trState.feedback = null;
  trState.flashFlipped = false;
  trState.chips = [];
  trState.aiCheck = null;
  cleanupTrainingObjectUrls();

  if (trState.activeSession) {
    await abandonSession(trState.activeSession);
    trState.activeSession = null;
  }

  const res = await startTrainingBatch({
    mode: trState.mode,
    category: trState.category,
    batchSize: opts.batchSize || trState.batchSize,
    classFilter: trState.classFilter,
    cosmeticBrand: trState.cosmeticBrandFilter,
    hardMode: trState.hardMode,
    examMode: trState.examMode,
    bookmarksOnly: trState.bookmarksOnly,
    lang: getLang()
  });

  if (!res.ok) {
    showToast(
      trState.mode === 'mistakes'
        ? t('training.emptyMistakes')
        : trState.mode === 'lasa'
          ? t('training.notEnoughLasaToast')
          : t('training.notEnoughToast')
    );
  } else {
    trState.activeSession = res.session;
    trState.questionStartedAt = Date.now();
  }

  const curRoute = (location.hash || '#home').replace(/^#/, '').split('?')[0].split('/')[0];
  if (curRoute !== 'training') {
    location.hash = '#training';
  } else if (onDone) {
    onDone();
  }
}

const DRUG_ONLY_MODES = new Set(['generic_equivalents', 'therapeutic_alternatives']);

/** Mode / exam-vs-practice / size / Category / Cosmetic Brand selection before a round starts. */
export function renderSetupView(items, classes, onRerender, lasaIndex, hideSuspectImages = true, mistakes = []) {
  const lang = getLang();
  const isCosmetic = trState.category === 'cosmetic';
  // Reset stale sub-class filter if switching to drug broad categories
  if (!isCosmetic && trState.classFilter && !BROAD_CATEGORIES.includes(trState.classFilter)) {
    trState.classFilter = '';
  }
  if (!isCosmetic && trState.cosmeticBrandFilter) {
    trState.cosmeticBrandFilter = '';
  }

  const catItems = items.filter((i) => (i.category || 'drug') === trState.category);
  const cosmeticBrands = isCosmetic ? getCosmeticBrandCounts(catItems) : [];
  if (isCosmetic && trState.cosmeticBrandFilter && !cosmeticBrands.some((b) => b.brand === trState.cosmeticBrandFilter)) {
    trState.cosmeticBrandFilter = '';
  }
  const cosmeticCategories = isCosmetic ? getCosmeticCategoryCounts(catItems, trState.cosmeticBrandFilter) : [];

  const catIds = new Set(catItems.map((i) => i.id));
  const activeMistakesCount = (mistakes || []).filter((m) => catIds.has(m.variantId || m.id)).length;
  const bookmarkedCount = catItems.filter((i) => i.bookmarked).length;

  const elig = checkEligibility(items, trState.mode, {
    category: trState.category,
    classFilter: trState.classFilter,
    cosmeticBrand: trState.cosmeticBrandFilter,
    bookmarksOnly: trState.bookmarksOnly,
    mistakes,
    lasaIndex,
    hideSuspectImages
  });

  const filterOptionsHtml = !isCosmetic
    ? BROAD_CATEGORIES.map((bc) => {
        const cnt = catItems.filter((i) => i.broadCategory === bc).length;
        return `<option value="${escapeHtml(bc)}" ${trState.classFilter === bc ? 'selected' : ''}>${escapeHtml(bc)} (${cnt})</option>`;
      }).join('')
    : cosmeticCategories.map((cc) => `<option value="${escapeHtml(cc.category)}" ${trState.classFilter === cc.category ? 'selected' : ''}>${escapeHtml(cc.category)} (${cc.count})</option>`).join('');

  const emptyMessage = isCosmetic && DRUG_ONLY_MODES.has(trState.mode)
    ? t('training.drugOnlyModeHint')
    : trState.mode === 'mistakes'
      ? t('training.emptyMistakes')
      : trState.bookmarksOnly
        ? t('training.emptyBookmarks')
        : trState.mode === 'lasa'
          ? t('training.emptyLasa')
          : trState.mode === 'generic_equivalents'
            ? t('training.emptyEquivalents')
            : trState.mode === 'therapeutic_alternatives'
              ? t('training.emptyAlternatives')
              : t('training.emptyGeneral');

  const roundCount = Math.min(trState.batchSize, elig.eligible.length);

  const html = `
    <section class="card">
      <h2 class="section-title">${t('training.setupTitle')}</h2>
      <div class="btn-row" style="margin-bottom:12px;">
        <button class="btn btn-tonal btn-sm" style="flex:1;" id="btn-setup-flashcards" type="button">${t('training.flashcardsQuickBtn')}</button>
        ${activeMistakesCount > 0 ? `<button class="btn btn-primary btn-sm" style="flex:1;" id="btn-setup-mistakes" type="button">${t('training.mistakesQuickBtn', { count: activeMistakesCount })}</button>` : ''}
      </div>

      <div class="seg-tabs" style="margin-bottom:10px;">
        <button class="seg-btn ${trState.category === 'drug' ? 'active' : ''}" data-tr-cat="drug" type="button">${t('training.drugsTab')}</button>
        <button class="seg-btn ${trState.category === 'cosmetic' ? 'active' : ''}" data-tr-cat="cosmetic" type="button">${t('training.cosmeticsTab')}</button>
      </div>

      ${trState.mode !== 'flashcards' ? `
        <div class="seg-tabs" style="margin-bottom:14px;">
          <button class="seg-btn ${!trState.examMode ? 'active' : ''}" data-tr-exam="0" type="button">${t('training.instantPractice')}</button>
          <button class="seg-btn ${trState.examMode ? 'active' : ''}" data-tr-exam="1" type="button">${t('training.examMode')}</button>
        </div>
      ` : ''}

      <label class="field" style="margin-bottom:12px;">
        <span>${t('training.modeLabel')}</span>
        <select class="input" id="tr-mode">
          ${MODES.map((m) => {
            const drugOnlyDisabled = isCosmetic && DRUG_ONLY_MODES.has(m.id);
            const label = drugOnlyDisabled
              ? `${getModeLabel(m.id, lang)} ${t('training.drugOnlyModeTag')}`
              : getModeLabel(m.id, lang);
            return `<option value="${m.id}" ${trState.mode === m.id ? 'selected' : ''} ${drugOnlyDisabled ? 'disabled' : ''}>${escapeHtml(label)}</option>`;
          }).join('')}
        </select>
        ${isCosmetic ? `<small class="text-subtle" id="tr-drug-only-hint">${escapeHtml(t('training.drugOnlyModeHint'))}</small>` : ''}
      </label>

      ${isCosmetic ? `
        <label class="field" style="margin-bottom:12px;">
          <span>${t('training.cosmeticBrandFilter')}</span>
          <select class="input ltr" dir="ltr" id="tr-cosmetic-brand">
            <option value="">${escapeHtml(t('training.allCosmeticBrands', { count: catItems.length }))}</option>
            ${cosmeticBrands.map((b) => `<option value="${escapeHtml(b.brand)}" ${trState.cosmeticBrandFilter === b.brand ? 'selected' : ''}>${escapeHtml(b.brand)} (${b.count})</option>`).join('')}
          </select>
        </label>
      ` : ''}

      <div class="field-row" style="margin-bottom:12px;">
        <label class="field">
          <span>${t('training.questionCount')}</span>
          <select class="input" id="tr-size">
            <option value="10" ${trState.batchSize === 10 ? 'selected' : ''}>${t('training.q10')}</option>
            <option value="20" ${trState.batchSize === 20 ? 'selected' : ''}>${t('training.q20')}</option>
            <option value="30" ${trState.batchSize === 30 ? 'selected' : ''}>${t('training.q30')}</option>
            <option value="9999" ${trState.batchSize >= 9999 ? 'selected' : ''}>${escapeHtml(t('training.qAll', { count: elig.eligible.length }))}</option>
          </select>
        </label>
        <label class="field">
          <span>${t('training.categoryFilter')}</span>
          <select class="input ltr" dir="ltr" id="tr-class">
            <option value="">${escapeHtml(isCosmetic ? t('training.allCosmeticCategories', { count: elig.brandPool?.length ?? catItems.length }) : t('training.allCategories', { count: catItems.length }))}</option>
            ${filterOptionsHtml}
          </select>
        </label>
      </div>

      <label class="toggle-row" style="margin-bottom:10px;">
        <input type="checkbox" id="tr-bookmarks-only" ${trState.bookmarksOnly ? 'checked' : ''} />
        <span>${t('training.bookmarksOnlyToggle', { count: bookmarkedCount })}</span>
      </label>

      ${trState.mode === 'indication_to_brand' ? `
        <label class="toggle-row" style="margin-bottom:10px;">
          <input type="checkbox" id="tr-hard" ${trState.hardMode ? 'checked' : ''} />
          <span>${t('training.hardModeToggle')}</span>
        </label>
      ` : ''}

      ${elig.excludedCount > 0 && elig.eligible.length > 0 ? `
        <div class="banner banner-info" style="margin-bottom:12px;font-size:13px;">
          <span>${t('training.excludedBanner', { count: elig.excludedCount })}</span>
          <button class="btn btn-ghost btn-sm" data-nav="more" type="button">${t('training.completeBtn')}</button>
        </div>
      ` : ''}

      ${elig.eligible.length === 0 ? `
        <div class="banner banner-warn">${emptyMessage}</div>
      ` : `
        <button class="btn btn-primary btn-block" id="btn-start-quiz" type="button">
          ${trState.examMode && trState.mode !== 'flashcards' ? t('training.startExamBtn', { count: roundCount }) : t('training.startPracticeBtn', { count: roundCount })}
        </button>
      `}
    </section>
  `;

  return {
    html,
    bind: () => {
      document.getElementById('btn-setup-flashcards')?.addEventListener('click', () => {
        launchQuickTraining({ mode: 'flashcards', category: trState.category, classFilter: trState.classFilter, cosmeticBrand: trState.cosmeticBrandFilter, bookmarksOnly: trState.bookmarksOnly }, onRerender);
      });
      document.getElementById('btn-setup-mistakes')?.addEventListener('click', () => {
        launchQuickTraining({ mode: 'mistakes', category: trState.category, classFilter: trState.classFilter, cosmeticBrand: trState.cosmeticBrandFilter, bookmarksOnly: trState.bookmarksOnly }, onRerender);
      });
      document.querySelectorAll('[data-tr-cat]').forEach((b) => {
        b.addEventListener('click', () => {
          trState.category = b.getAttribute('data-tr-cat') || 'drug';
          trState.classFilter = '';
          trState.cosmeticBrandFilter = '';
          if (trState.category === 'cosmetic' && DRUG_ONLY_MODES.has(trState.mode)) {
            trState.mode = 'active_ingredient';
          }
          onRerender();
        });
      });
      document.querySelectorAll('[data-tr-exam]').forEach((b) => {
        b.addEventListener('click', () => {
          trState.examMode = b.getAttribute('data-tr-exam') === '1';
          onRerender();
        });
      });
      document.getElementById('tr-mode')?.addEventListener('change', (e) => {
        trState.mode = /** @type {HTMLSelectElement} */ (e.target).value; onRerender();
      });
      document.getElementById('tr-cosmetic-brand')?.addEventListener('change', (e) => {
        trState.cosmeticBrandFilter = /** @type {HTMLSelectElement} */ (e.target).value;
        trState.classFilter = '';
        onRerender();
      });
      document.getElementById('tr-size')?.addEventListener('change', (e) => {
        trState.batchSize = Number(/** @type {HTMLSelectElement} */ (e.target).value); onRerender();
      });
      document.getElementById('tr-class')?.addEventListener('change', (e) => {
        trState.classFilter = /** @type {HTMLSelectElement} */ (e.target).value; onRerender();
      });
      document.getElementById('tr-bookmarks-only')?.addEventListener('change', (e) => {
        trState.bookmarksOnly = /** @type {HTMLInputElement} */ (e.target).checked;
        onRerender();
      });
      document.getElementById('tr-hard')?.addEventListener('change', (e) => {
        trState.hardMode = /** @type {HTMLInputElement} */ (e.target).checked;
      });
      document.getElementById('btn-start-quiz')?.addEventListener('click', async () => {
        const isFlash = trState.mode === 'flashcards';
        const res = await startTrainingBatch({
          mode: trState.mode,
          category: trState.category,
          batchSize: trState.batchSize,
          classFilter: trState.classFilter,
          cosmeticBrand: trState.cosmeticBrandFilter,
          bookmarksOnly: trState.bookmarksOnly,
          hardMode: trState.hardMode,
          examMode: isFlash ? false : trState.examMode,
          lang: getLang()
        });
        if (!res.ok) {
          showToast(
            trState.mode === 'mistakes'
              ? t('training.emptyMistakes')
              : trState.mode === 'lasa'
                ? t('training.notEnoughLasaToast')
                : t('training.notEnoughToast')
          );
          return;
        }
        trState.activeSession = res.session;
        trState.questionStartedAt = Date.now();
        trState.feedback = null;
        trState.flashFlipped = false;
        trState.chips = [];
        onRerender();
      });
    }
  };
}
