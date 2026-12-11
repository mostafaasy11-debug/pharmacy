// @ts-check
import { filterLibraryItems, findGenericAlternatives, getCosmeticBrandCounts, getCosmeticCategoryCounts, hasDisplayableImage, needsImageFix } from '../../domain/search.js';
import { BROAD_CATEGORIES, COSMETIC_CATEGORIES } from '../../domain/categories.js';
import { isBlobUrl } from '../../domain/imageAudit.js';
import { getSetting } from '../../data/repositories.js';
import { getEnrichedLibrary, saveVariant, softDeleteVariant, restoreVariant, toggleVariantBookmark, saveVariantNote } from '../../services/databaseService.js';
import { getImageObjectUrl, revokeBlobUrl } from '../../services/trainingService.js';
import { auditSingleImageWithAi } from '../../services/ai/imageAuditorService.js';
import { ICONS } from '../components/icons.js';
import { openSheet } from '../components/sheet.js';
import { showToast } from '../components/shell.js';
import { openImageFlagSheet } from '../components/imageFlagSheet.js';
import { esc as escapeHtml } from '../utils/html.js';
import { t } from '../i18n/i18n.js';

const PAGE_SIZE = 40;
const SEARCH_DEBOUNCE_MS = 250;

const libState = {
  query: '',
  filter: 'all',
  category: 'drug',
  cosmeticBrand: '',
  broadCategory: '',
  missingField: '',
  /** @type {string} */
  pendingOpenTarget: ''
};

/** Track every active blob: URL created in the Library screen for guaranteed revocation. */
const activeThumbUrls = new Set();
/** @type {IntersectionObserver | null} */
let thumbObserver = null;
/** @type {IntersectionObserver | null} */
let scrollObserver = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let searchTimer = null;

function revokeThumbObserverAndUrls() {
  if (thumbObserver) {
    thumbObserver.disconnect();
    thumbObserver = null;
  }
  for (const url of activeThumbUrls) {
    revokeBlobUrl(url);
  }
  activeThumbUrls.clear();
}

export function cleanupLibraryResources() {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  if (scrollObserver) {
    scrollObserver.disconnect();
    scrollObserver = null;
  }
  revokeThumbObserverAndUrls();
}

/**
 * Jump directly to Library filtered to Images to Fix (flagged / suspect).
 */
export function navigateToImagesToFix() {
  libState.filter = 'images_to_fix';
  libState.query = '';
  libState.cosmeticBrand = '';
  libState.broadCategory = '';
  libState.missingField = '';
  if (location.hash === '#library') {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = '#library';
  }
}

/**
 * Deep-link helper: navigate to Library and immediately open a specific drug's detail sheet.
 * @param {string} idOrCode - variantId, brandId, or brandCode
 */
export function navigateToLibraryItem(idOrCode) {
  if (!idOrCode) {
    location.hash = '#library';
    return;
  }
  libState.pendingOpenTarget = idOrCode;
  const targetHash = `#library?item=${encodeURIComponent(idOrCode)}`;
  if (location.hash === targetHash) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = targetHash;
  }
}

function consumeDeepLinkTarget() {
  if (libState.pendingOpenTarget) {
    const target = libState.pendingOpenTarget;
    libState.pendingOpenTarget = '';
    return target;
  }
  const raw = (location.hash || '').replace(/^#/, '');
  const qIdx = raw.indexOf('?');
  if (qIdx === -1) return '';
  const params = new URLSearchParams(raw.slice(qIdx + 1));
  return params.get('item') || params.get('code') || '';
}

export function openVariantForm(variant, classes, indications, onSaved) {
  const isEdit = Boolean(variant && variant.id);
  const initCat = variant?.category === 'cosmetic' ? 'cosmetic' : 'drug';
  const title = isEdit ? t('library.form.editTitle') : t('library.form.addTitle');
  const html = `
    <form id="variant-form" class="form-stack">
      <label class="field">
        <span>${escapeHtml(t('library.form.category'))}</span>
        <select class="input" name="category" id="vf-category">
          <option value="drug" ${initCat === 'drug' ? 'selected' : ''}>${escapeHtml(t('library.form.drugOption'))}</option>
          <option value="cosmetic" ${initCat === 'cosmetic' ? 'selected' : ''}>${escapeHtml(t('library.form.cosmeticOption'))}</option>
        </select>
      </label>
      <label class="field">
        <span>${escapeHtml(t('library.form.brandNameReq'))}</span>
        <input class="input ltr" dir="ltr" name="brandName" required value="${escapeHtml(variant?.brandName || '')}" placeholder="${escapeHtml(t('library.form.brandPlaceholder'))}" />
      </label>
      <div id="vf-cosmetic-fields" class="form-stack" style="display:${initCat === 'cosmetic' ? 'flex' : 'none'};">
        <div class="field-row">
          <label class="field">
            <span>${escapeHtml(t('library.form.cosmeticBrand'))}</span>
            <input class="input ltr" dir="ltr" name="cosmeticBrand" value="${escapeHtml(variant?.cosmeticBrand || '')}" placeholder="${escapeHtml(t('library.form.cosmeticBrandPlaceholder'))}" />
          </label>
          <label class="field">
            <span>${escapeHtml(t('library.form.subLine'))}</span>
            <input class="input ltr" dir="ltr" name="subLine" value="${escapeHtml(variant?.subLine || '')}" placeholder="${escapeHtml(t('library.form.subLinePlaceholder'))}" />
          </label>
        </div>
      </div>
      <div class="field-row">
        <label class="field">
          <span>${escapeHtml(t('library.form.brandCode'))}</span>
          <input class="input ltr" dir="ltr" name="brandCode" value="${escapeHtml(variant?.brandCode || '')}" placeholder="${escapeHtml(t('library.form.brandCodePlaceholder'))}" />
        </label>
        <label class="field">
          <span>${escapeHtml(t('library.form.strength'))}</span>
          <input class="input ltr" dir="ltr" name="strength" value="${escapeHtml(variant?.strength || '')}" placeholder="${escapeHtml(t('library.form.strengthPlaceholder'))}" />
        </label>
      </div>
      <div class="field-row">
        <label class="field">
          <span>${escapeHtml(t('library.form.dosageForm'))}</span>
          <input class="input ltr" dir="ltr" name="dosageForm" value="${escapeHtml(variant?.dosageForm || '')}" placeholder="${escapeHtml(t('library.form.dosageFormPlaceholder'))}" />
        </label>
        <label class="field">
          <span>${escapeHtml(t('library.form.activeIngredient'))}</span>
          <input class="input ltr" dir="ltr" name="activeIngredient" value="${escapeHtml(variant?.activeIngredient || '')}" placeholder="${escapeHtml(t('library.form.activeIngredientPlaceholder'))}" />
        </label>
      </div>
      <label class="field">
        <span>${escapeHtml(t('library.form.broadCategory'))}</span>
        <select class="input ltr" dir="ltr" name="broadCategory">
          <option value="">${escapeHtml(t('library.form.autoBroadCategory'))}</option>
          <optgroup label="${escapeHtml(t('library.form.drugOption'))}">
            ${BROAD_CATEGORIES.map((bc) => `<option value="${escapeHtml(bc)}" ${variant?.broadCategory === bc ? 'selected' : ''}>${escapeHtml(bc)}</option>`).join('')}
          </optgroup>
          <optgroup label="${escapeHtml(t('library.form.cosmeticOption'))}">
            ${COSMETIC_CATEGORIES.map((cc) => `<option value="${escapeHtml(cc)}" ${variant?.broadCategory === cc ? 'selected' : ''}>${escapeHtml(cc)}</option>`).join('')}
          </optgroup>
        </select>
      </label>
      <label class="field">
        <span id="vf-class-label">${escapeHtml(initCat === 'cosmetic' ? t('library.form.targetType') : t('library.form.drugClass'))}</span>
        <input class="input ltr" dir="ltr" name="drugClassLabel" list="dl-classes" value="${escapeHtml(variant?.targetType || variant?.drugClassLabel || '')}" placeholder="${escapeHtml(initCat === 'cosmetic' ? t('library.form.targetTypePlaceholder') : t('library.form.drugClassPlaceholder'))}" />
        <datalist id="dl-classes">${classes.map((c) => `<option value="${escapeHtml(c.label)}"></option>`).join('')}</datalist>
      </label>
      <label class="field">
        <span>${escapeHtml(t('library.form.indication'))}</span>
        <input class="input ltr" dir="ltr" name="indicationLabel" list="dl-inds" value="${escapeHtml(variant?.indicationLabel || '')}" placeholder="${escapeHtml(t('library.form.indicationPlaceholder'))}" />
        <datalist id="dl-inds">${indications.map((i) => `<option value="${escapeHtml(i.label)}"></option>`).join('')}</datalist>
      </label>
      <div id="vf-cosmetic-extra" class="form-stack" style="display:${initCat === 'cosmetic' ? 'flex' : 'none'};">
        <label class="field">
          <span>${escapeHtml(t('library.form.counselingTip'))}</span>
          <textarea class="input" name="counselingTip" rows="2" dir="auto" placeholder="${escapeHtml(t('library.form.counselingTipPlaceholder'))}">${escapeHtml(variant?.counselingTip || '')}</textarea>
        </label>
        <div class="field-row">
          <label class="field">
            <span>${escapeHtml(t('library.form.manufacturer'))}</span>
            <input class="input ltr" dir="ltr" name="manufacturer" value="${escapeHtml(variant?.manufacturer || '')}" placeholder="${escapeHtml(t('library.form.manufacturerPlaceholder'))}" />
          </label>
          <label class="field">
            <span>${escapeHtml(t('library.form.batch'))}</span>
            <input class="input ltr" dir="ltr" name="batch" value="${escapeHtml(variant?.batch || '')}" placeholder="${escapeHtml(t('library.form.batchPlaceholder'))}" />
          </label>
        </div>
      </div>
      <label class="field">
        <span>${escapeHtml(t('library.form.notes'))}</span>
        <textarea class="input" name="notes" rows="2" placeholder="${escapeHtml(t('library.form.notesPlaceholder'))}">${escapeHtml(variant?.notes || '')}</textarea>
      </label>
      <label class="toggle-row">
        <input type="checkbox" name="refrigerated" ${variant?.refrigerated ? 'checked' : ''} />
        <span>${escapeHtml(t('library.form.refrigeratedToggle'))}</span>
      </label>
      <label class="toggle-row">
        <input type="checkbox" name="forceComplete" ${variant?.forceComplete ? 'checked' : ''} />
        <span>${escapeHtml(t('library.form.forceCompleteToggle'))}</span>
      </label>
      <label class="field">
        <span>${escapeHtml(t('library.form.packageImageLabel'))}</span>
        <input class="input" type="file" name="image" accept="image/*" style="padding-top:12px;" />
        ${variant?.imageId || variant?.imageFilename ? `<small class="text-subtle">${escapeHtml(t('library.form.existingImageHint'))}</small>` : ''}
      </label>
      <div id="form-error" class="form-error"></div>
      <button class="btn btn-primary btn-block" type="submit">${escapeHtml(isEdit ? t('library.form.saveChanges') : t('library.form.addToLibrary'))}</button>
    </form>
  `;

  openSheet(title, html, (panel, close) => {
    const form = panel.querySelector('#variant-form');
    const errEl = panel.querySelector('#form-error');
    const catSel = /** @type {HTMLSelectElement | null} */ (panel.querySelector('#vf-category'));
    const cosBlock1 = /** @type {HTMLElement | null} */ (panel.querySelector('#vf-cosmetic-fields'));
    const cosBlock2 = /** @type {HTMLElement | null} */ (panel.querySelector('#vf-cosmetic-extra'));
    const clsLbl = panel.querySelector('#vf-class-label');
    const clsInput = /** @type {HTMLInputElement | null} */ (panel.querySelector('input[name="drugClassLabel"]'));

    catSel?.addEventListener('change', () => {
      const isCos = catSel.value === 'cosmetic';
      if (cosBlock1) cosBlock1.style.display = isCos ? 'flex' : 'none';
      if (cosBlock2) cosBlock2.style.display = isCos ? 'flex' : 'none';
      if (clsLbl) clsLbl.textContent = isCos ? t('library.form.targetType') : t('library.form.drugClass');
      if (clsInput) clsInput.placeholder = isCos ? t('library.form.targetTypePlaceholder') : t('library.form.drugClassPlaceholder');
    });

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(/** @type {HTMLFormElement} */ (form));
      const catVal = String(fd.get('category') || 'drug');
      const clsOrTarget = String(fd.get('drugClassLabel') || '');
      const res = await saveVariant({
        id: variant?.id,
        brandName: String(fd.get('brandName') || ''),
        brandCode: String(fd.get('brandCode') || ''),
        cosmeticBrand: String(fd.get('cosmeticBrand') || ''),
        subLine: String(fd.get('subLine') || ''),
        strength: String(fd.get('strength') || ''),
        dosageForm: String(fd.get('dosageForm') || ''),
        activeIngredient: String(fd.get('activeIngredient') || ''),
        broadCategory: String(fd.get('broadCategory') || ''),
        drugClassLabel: clsOrTarget,
        targetType: catVal === 'cosmetic' ? clsOrTarget : '',
        indicationLabel: String(fd.get('indicationLabel') || ''),
        counselingTip: String(fd.get('counselingTip') || ''),
        manufacturer: String(fd.get('manufacturer') || ''),
        batch: String(fd.get('batch') || ''),
        category: catVal,
        notes: String(fd.get('notes') || ''),
        refrigerated: fd.get('refrigerated') === 'on',
        forceComplete: fd.get('forceComplete') === 'on',
        imageFile: fd.get('image')
      });
      if (!res.ok) {
        if (errEl) errEl.textContent = res.error;
        return;
      }
      close();
      showToast(isEdit ? t('library.form.savedToast') : t('library.form.addedToast'));
      onSaved();
    });
  });
}

export function openDetailSheet(item, classes, indications, onChanged, { hideSuspectImages = true, allItems = [] } = {}) {
  const row = (lbl, val, isAutoDir = false) => `
    <div class="detail-row">
      <span class="text-muted">${escapeHtml(lbl)}</span>
      <span class="${val ? (isAutoDir ? '' : 'ltr') : 'text-subtle'}" ${val ? (isAutoDir ? 'dir="auto"' : 'dir="ltr"') : ''}>${val ? escapeHtml(val) : escapeHtml(t('common.notEntered'))}</span>
    </div>
  `;
  const isCos = (item.category || 'drug') === 'cosmetic';
  const hasRawImg = Boolean(item.imageId || item.imageFilename);
  const showImg = hasDisplayableImage(item, { hideSuspectImages });
  const isFlagged = item.imageStatus === 'flagged';
  const isSuspect = item.aiImageStatus === 'suspect';
  const flagCls = isFlagged ? 'is-flagged' : isSuspect ? 'is-suspect' : '';
  const alternatives = item.activeIngredient ? findGenericAlternatives(item, allItems) : [];

  let mediaHtml = '';
  if (showImg) {
    mediaHtml = `
      <div class="quiz-img-wrap" style="margin:4px 0;">
        <div class="img-corner-wrap">
          <div id="detail-img-slot"><span class="text-muted" style="font-size:13px;">${escapeHtml(t('library.loadingImage'))}</span></div>
          <button type="button" class="img-flag-btn ${flagCls}" id="btn-detail-flag-img" aria-label="${escapeHtml(t('library.flagBtnAria'))}">${ICONS.flag}</button>
        </div>
      </div>
    `;
  } else if (hasRawImg || isFlagged || isSuspect) {
    mediaHtml = `
      <div class="quiz-img-wrap" style="margin:4px 0;">
        <div class="img-corner-wrap img-corner-wrap--block">
          <div class="img-placeholder-box">
            <span>${escapeHtml(isFlagged ? t('library.hiddenFlaggedImg') : t('library.hiddenSuspectImg'))}</span>
            ${item.aiReason ? `<span class="text-xs text-muted">${escapeHtml(item.aiReason)}</span>` : ''}
          </div>
          <button type="button" class="img-flag-btn is-flagged" id="btn-detail-flag-img" aria-label="${escapeHtml(t('library.fixImgBtnAria'))}">${ICONS.flag}</button>
        </div>
      </div>
    `;
  }

  const html = `
    <div class="detail-stack">
      <div class="chips" style="margin-top:0;align-items:center;">
        <button type="button" class="btn btn-sm ${item.bookmarked ? 'btn-tonal' : 'btn-ghost'}" id="btn-detail-bookmark">${escapeHtml(item.bookmarked ? t('library.bookmarkActiveBtn') : t('library.bookmarkAddBtn'))}</button>
        ${item.refrigerated ? `<span class="chip chip-ice">${ICONS.snowflake} ${escapeHtml(t('common.refrigeratedBadge'))}</span>` : ''}
        ${item.forceComplete ? `<span class="chip" style="background:var(--success-soft);color:var(--success);">${escapeHtml(t('common.verifiedCompleteBadge'))}</span>` : ''}
        ${isFlagged ? `<span class="img-status-badge img-status-badge--flagged">${escapeHtml(t('library.flaggedBadge'))}</span>` : ''}
        ${!isFlagged && isSuspect ? `<span class="img-status-badge img-status-badge--suspect">${escapeHtml(t('library.suspectBadge'))}</span>` : ''}
        ${!isFlagged && !isSuspect && (item.imageStatus === 'verified' || item.aiImageStatus === 'verified') ? `<span class="img-status-badge img-status-badge--verified">${escapeHtml(t('library.verifiedImgBadge'))}</span>` : ''}
      </div>
      ${isFlagged && item.flagReason ? `<div class="banner err" style="font-size:12px;">${escapeHtml(t('library.flagReasonPrefix', { reason: item.flagReason }))}</div>` : ''}
      ${!isFlagged && item.aiReason ? `<div class="banner ${isSuspect ? 'warn' : 'ok'}" style="font-size:12px;">${escapeHtml(t('library.aiEvalPrefix', { reason: item.aiReason }))}</div>` : ''}
      ${mediaHtml}
      ${row(t('library.detail.code'), item.brandCode)}
      ${(isCos || item.cosmeticBrand) ? row(t('library.detail.cosmeticBrand'), item.cosmeticBrand) : ''}
      ${(isCos || item.subLine) ? row(t('library.detail.subLine'), item.subLine) : ''}
      ${row(isCos ? t('library.detail.sizePack') : t('library.detail.strength'), item.strength)}
      ${row(t('library.detail.dosageForm'), item.dosageForm)}
      ${row(t('library.detail.activeIngredient'), item.activeIngredient)}
      ${row(t('library.detail.broadCategory'), item.broadCategory)}
      ${row(isCos ? t('library.detail.targetType') : t('library.detail.drugClass'), isCos ? (item.targetType || item.drugClassLabel) : item.drugClassLabel)}
      ${row(t('library.detail.indication'), item.indicationLabel)}
      ${item.counselingTip ? `<div class="banner banner-info" style="font-size:13px;" dir="auto"><b>${escapeHtml(t('library.detail.counselingTip'))}:</b> ${escapeHtml(item.counselingTip)}</div>` : ''}
      ${item.manufacturer ? row(t('library.detail.manufacturer'), item.manufacturer) : ''}
      ${item.batch ? row(t('library.detail.batch'), item.batch) : ''}

      ${item.activeIngredient ? `
        <div id="detail-alternatives-section" style="margin-top:8px;padding-top:10px;border-top:1px solid var(--border);">
          <div style="font-weight:700;font-size:13px;margin-bottom:6px;">${escapeHtml(t('library.alternativesTitle'))}</div>
          ${alternatives.length === 0
            ? `<div class="text-subtle" style="font-size:12px;">${escapeHtml(t('library.noAlternatives'))}</div>`
            : `<div class="alt-list">
                ${alternatives.map((alt) => `
                  <button type="button" class="alt-item-btn" data-alt-id="${escapeHtml(alt.id)}">
                    <div style="min-width:0;">
                      <bdi class="ltr" dir="ltr" style="font-weight:700;">${escapeHtml(alt.brandName)}</bdi>
                      ${alt.cosmeticBrand || alt.strength || alt.dosageForm ? `<div class="text-subtle ltr" dir="ltr" style="font-size:12px;">${escapeHtml([alt.cosmeticBrand, alt.strength, alt.dosageForm].filter(Boolean).join(' · '))}</div>` : ''}
                    </div>
                    <span class="text-muted" style="font-size:12px;">→</span>
                  </button>
                `).join('')}
              </div>`}
        </div>
      ` : ''}

      <div id="detail-notes-section" style="margin-top:8px;padding-top:10px;border-top:1px solid var(--border);">
        <div style="font-weight:700;font-size:13px;margin-bottom:6px;">${escapeHtml(t('library.notesTitle'))}</div>
        <textarea class="input" id="detail-notes-input" rows="2" placeholder="${escapeHtml(t('library.notesPlaceholder'))}">${escapeHtml(item.notes || '')}</textarea>
        <button class="btn btn-tonal btn-sm" id="btn-save-note" type="button" style="margin-top:6px;">${escapeHtml(t('library.saveNoteBtn'))}</button>
      </div>

      <div class="btn-row" style="margin-top:8px;">
        <button class="btn btn-tonal btn-sm" style="flex:1;" id="btn-detail-flag-action" type="button">${escapeHtml(t('library.flagOrReplaceBtn'))}</button>
        <button class="btn btn-secondary btn-sm" style="flex:1;" id="btn-detail-ai-audit" type="button">${escapeHtml(t('library.aiVerifyBtn'))}</button>
      </div>
      <div id="detail-audit-result" class="text-xs"></div>
      <div class="btn-row" style="margin-top:12px;">
        <button class="btn btn-primary" style="flex:1;" id="btn-detail-edit" type="button">${ICONS.edit} ${escapeHtml(t('common.edit'))}</button>
        <button class="btn btn-ghost" id="btn-detail-del" type="button" style="color:var(--error);">${ICONS.trash} ${escapeHtml(t('common.delete'))}</button>
      </div>
    </div>
  `;

  /** @type {string | null} */
  let detailObjUrl = null;
  openSheet(item.brandName, html, (panel, close) => {
    /** @type {MutationObserver | null} */
    let sheetObserver = null;
    const revokeDetailUrl = () => {
      if (detailObjUrl) {
        revokeBlobUrl(detailObjUrl);
        activeThumbUrls.delete(detailObjUrl);
        detailObjUrl = null;
      }
      if (sheetObserver) {
        sheetObserver.disconnect();
        sheetObserver = null;
      }
    };
    const cleanupAndClose = () => {
      revokeDetailUrl();
      close();
    };

    const backdrop = panel.closest('#sheet-backdrop');
    if (backdrop && typeof MutationObserver !== 'undefined') {
      sheetObserver = new MutationObserver(() => {
        if (!backdrop.isConnected) revokeDetailUrl();
      });
      sheetObserver.observe(document.body, { childList: true });
    }

    if (showImg) {
      getImageObjectUrl(item.imageId, item.imageFilename, item.category || 'drug').then((url) => {
        if (!url) return;
        const slot = panel.querySelector('#detail-img-slot');
        if (!slot || !slot.isConnected) {
          revokeBlobUrl(url);
          return;
        }
        detailObjUrl = url;
        if (isBlobUrl(url)) activeThumbUrls.add(url);
        const img = document.createElement('img');
        img.src = url;
        img.alt = `${t('library.imgAltPrefix')} ${item.brandName}`;
        img.className = 'quiz-img';
        img.addEventListener('error', () => {
          const wrap = slot.closest('.quiz-img-wrap');
          if (wrap instanceof HTMLElement) wrap.style.display = 'none';
          else if (slot instanceof HTMLElement) slot.style.display = 'none';
        }, { once: true });
        slot.replaceChildren(img);
      }).catch(() => {});
    }

    panel.querySelector('#btn-detail-bookmark')?.addEventListener('click', async (ev) => {
      const btn = /** @type {HTMLButtonElement} */ (ev.currentTarget);
      const res = await toggleVariantBookmark(item.id);
      if (!res.ok) return;
      item.bookmarked = res.bookmarked;
      btn.textContent = res.bookmarked ? t('library.bookmarkActiveBtn') : t('library.bookmarkAddBtn');
      btn.className = `btn btn-sm ${res.bookmarked ? 'btn-tonal' : 'btn-ghost'}`;
      showToast(res.bookmarked ? t('library.bookmarkedToast') : t('library.unbookmarkedToast'));
      onChanged();
    });

    panel.querySelector('#btn-save-note')?.addEventListener('click', async () => {
      const noteVal = /** @type {HTMLTextAreaElement | null} */ (panel.querySelector('#detail-notes-input'))?.value || '';
      const res = await saveVariantNote(item.id, noteVal);
      if (res.ok) {
        item.notes = res.notes;
        showToast(t('library.noteSavedToast'));
        onChanged();
      }
    });

    panel.querySelectorAll('[data-alt-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const altId = btn.getAttribute('data-alt-id') || '';
        const targetAlt = alternatives.find((a) => a.id === altId);
        if (!targetAlt) return;
        cleanupAndClose();
        openDetailSheet(targetAlt, classes, indications, onChanged, { hideSuspectImages, allItems });
      });
    });

    const triggerFlagSheet = () => {
      cleanupAndClose();
      openImageFlagSheet(item, { onUpdated: () => onChanged() });
    };
    panel.querySelector('#btn-detail-flag-img')?.addEventListener('click', triggerFlagSheet);
    panel.querySelector('#btn-detail-flag-action')?.addEventListener('click', triggerFlagSheet);

    panel.querySelector('#btn-detail-ai-audit')?.addEventListener('click', async (ev) => {
      const btn = /** @type {HTMLButtonElement} */ (ev.currentTarget);
      const resEl = panel.querySelector('#detail-audit-result');
      btn.disabled = true;
      if (resEl) resEl.innerHTML = `<div class="text-muted">${escapeHtml(t('library.checkingAi'))}</div>`;
      const res = await auditSingleImageWithAi(item.id, { force: true });
      btn.disabled = false;
      if (!res.ok) {
        if (resEl) resEl.innerHTML = `<div class="banner err">${escapeHtml(res.error || t('library.aiFail'))}</div>`;
        return;
      }
      const cls = res.aiImageStatus === 'verified' ? 'ok' : 'warn';
      if (resEl) {
        resEl.innerHTML = `<div class="banner ${cls}"><strong>${escapeHtml(res.aiImageStatus === 'verified' ? t('library.aiMatched') : t('library.aiSuspect'))}</strong> — ${escapeHtml(res.reason || '')}</div>`;
      }
      onChanged();
    });

    panel.querySelector('#btn-detail-edit')?.addEventListener('click', () => {
      cleanupAndClose();
      openVariantForm(item, classes, indications, onChanged);
    });
    panel.querySelector('#btn-detail-del')?.addEventListener('click', async () => {
      const res = await softDeleteVariant(item.id);
      if (res.ok) {
        cleanupAndClose();
        showToast(t('library.movedToTrash'), {
          actionLabel: t('common.undo'),
          onAction: async () => {
            await restoreVariant(item.id);
            onChanged();
          }
        });
        onChanged();
      }
    });
  }, { ltrTitle: true });
}

function renderDrugListCards(slice, hideSuspectImages = true) {
  return slice.map((item) => {
    const isCos = (item.category || 'drug') === 'cosmetic';
    const subText = [item.strength, item.dosageForm].filter(Boolean).join(' · ')
      || item.broadCategory
      || (item.forceComplete ? t('library.compoundComplete') : '');
    const brandLine = [item.cosmeticBrand, item.subLine].filter(Boolean).join(' · ');
    const classBadge = item.drugClassLabel || item.broadCategory;
    const targetBadge = item.targetType || item.drugClassLabel || '';
    const hasRawImg = Boolean(item.imageId || item.imageFilename);
    const showImg = hasDisplayableImage(item, { hideSuspectImages });
    const isFlagged = item.imageStatus === 'flagged';
    const isSuspect = item.aiImageStatus === 'suspect';
    const flagCls = isFlagged ? 'is-flagged' : isSuspect ? 'is-suspect' : '';

    return `
    <article class="drug-row" data-item-id="${escapeHtml(item.id)}" tabindex="0">
      <div class="img-corner-wrap">
        <div class="thumb"${showImg ? ` data-lazy-img="${escapeHtml(item.imageId || '')}" data-lazy-fname="${escapeHtml(item.imageFilename || '')}" data-lazy-cat="${escapeHtml(item.category || 'drug')}"` : ''}>${isFlagged ? ICONS.flag : (isSuspect && hideSuspectImages ? '!' : escapeHtml(item.brandName.charAt(0).toUpperCase()))}</div>
        ${hasRawImg || isFlagged || isSuspect ? `<button type="button" class="img-flag-btn img-flag-btn--sm ${flagCls}" data-flag-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(t('library.flagBtnAria'))}" title="${escapeHtml(t('library.flagBtnAria'))}">${ICONS.flag}</button>` : ''}
      </div>
      <div class="drug-info">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <bdi class="drug-name ltr" dir="ltr">${escapeHtml(item.brandName)}</bdi>
          ${item.brandCode ? `<span class="text-subtle ltr" dir="ltr" style="font-size:12px;">${escapeHtml(item.brandCode)}</span>` : ''}
          <button type="button" class="bookmark-btn ${item.bookmarked ? 'is-active' : ''}" data-bookmark-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(t('library.bookmarkAria'))}" title="${escapeHtml(t('library.bookmarkAria'))}" style="margin-inline-start:auto;">${ICONS.star}</button>
        </div>
        ${brandLine ? `<div class="text-muted ltr" dir="ltr" style="font-size:12px;font-weight:600;margin-top:1px;">${escapeHtml(brandLine)}</div>` : ''}
        ${subText ? `<div class="drug-sub ltr" dir="ltr">${escapeHtml(subText)}</div>` : ''}
        ${item.activeIngredient ? `<div class="text-subtle ltr" dir="ltr" style="font-size:12px;margin-top:2px;">${escapeHtml(item.activeIngredient)}</div>` : ''}
        ${item.counselingTip ? `<div class="text-muted" dir="auto" style="font-size:12px;margin-top:4px;line-height:1.45;"><b>${escapeHtml(t('library.counselingTipPrefix'))}</b> ${escapeHtml(item.counselingTip)}</div>` : ''}
        <div class="chips">
          ${isCos
            ? `
              ${item.broadCategory ? `<span class="chip chip-class ltr" dir="ltr">${escapeHtml(item.broadCategory)}</span>` : (!item.forceComplete ? `<span class="chip chip-missing">${escapeHtml(t('library.missingBroad'))}</span>` : '')}
              ${targetBadge ? `<span class="chip ltr" dir="ltr">${escapeHtml(targetBadge)}</span>` : ''}
            `
            : `${classBadge ? `<span class="chip chip-class ltr" dir="ltr">${escapeHtml(classBadge)}</span>` : (!item.forceComplete ? `<span class="chip chip-missing">${escapeHtml(t('library.missingBroad'))}</span>` : '')}`}
          ${item.refrigerated ? `<span class="chip chip-ice">${ICONS.snowflake} ${escapeHtml(t('common.refrigeratedBadge'))}</span>` : ''}
          ${item.notes ? `<span class="chip">${escapeHtml(t('library.hasNoteBadge'))}</span>` : ''}
          ${isFlagged ? `<span class="img-status-badge img-status-badge--flagged">${escapeHtml(t('library.flaggedBadge'))}</span>` : ''}
          ${!isFlagged && isSuspect ? `<span class="img-status-badge img-status-badge--suspect">${escapeHtml(t('library.suspectBadge'))}</span>` : ''}
          ${!item.activeIngredient && !item.forceComplete ? `<span class="chip chip-missing">${escapeHtml(t('library.missingIngredient'))}</span>` : ''}
        </div>
      </div>
    </article>
  `;
  }).join('');
}

function loadThumbElement(el) {
  if (el.dataset.thumbLoaded) return;
  el.dataset.thumbLoaded = '1';
  const imgId = el.getAttribute('data-lazy-img') || '';
  const fname = el.getAttribute('data-lazy-fname') || '';
  const cat = el.getAttribute('data-lazy-cat') || 'drug';
  if (!imgId && !fname) return;
  getImageObjectUrl(imgId, fname, cat).then((url) => {
    if (!url) return;
    if (!el.isConnected) {
      revokeBlobUrl(url);
      return;
    }
    const probe = new Image();
    probe.alt = '';
    probe.className = 'thumb-img';
    probe.decoding = 'async';
    probe.addEventListener('load', () => {
      if (!el.isConnected) {
        revokeBlobUrl(url);
        return;
      }
      if (isBlobUrl(url)) activeThumbUrls.add(url);
      el.replaceChildren(probe);
    }, { once: true });
    probe.addEventListener('error', () => {
      revokeBlobUrl(url);
    }, { once: true });
    probe.src = url;
  }).catch(() => {});
}

function observeThumbnails(container) {
  const targets = container.querySelectorAll('.thumb[data-lazy-img]:not([data-thumb-observed]), .thumb[data-lazy-fname]:not([data-thumb-observed])');
  if (targets.length === 0) return;
  if (typeof IntersectionObserver !== 'function') {
    targets.forEach((el) => {
      /** @type {HTMLElement} */ (el).dataset.thumbObserved = '1';
      loadThumbElement(/** @type {HTMLElement} */ (el));
    });
    return;
  }
  if (!thumbObserver) {
    thumbObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = /** @type {HTMLElement} */ (entry.target);
        thumbObserver?.unobserve(el);
        loadThumbElement(el);
      }
    }, { rootMargin: '120px 0px' });
  }
  targets.forEach((el) => {
    /** @type {HTMLElement} */ (el).dataset.thumbObserved = '1';
    thumbObserver?.observe(el);
  });
}

export async function renderLibraryView(onRerender) {
  cleanupLibraryResources();
  const [{ items, classes, indications }, hideSuspectImages] = await Promise.all([
    getEnrichedLibrary(),
    getSetting('hideSuspectImages', true)
  ]);
  const itemById = new Map(items.map((x) => [x.id, x]));

  // Check if navigated via Deep Link (#library?item=<variantId|brandId|brandCode>)
  const deepTarget = consumeDeepLinkTarget();
  let autoOpenItem = null;
  if (deepTarget) {
    autoOpenItem = items.find((x) => x.id === deepTarget || x.brandId === deepTarget || x.brandCode === deepTarget) || null;
    if (autoOpenItem) {
      libState.category = autoOpenItem.category || 'drug';
      libState.filter = 'all';
      libState.cosmeticBrand = '';
      libState.broadCategory = '';
    }
    if (location.hash.includes('?')) {
      history.replaceState(null, '', '#library');
    }
  }

  const isCosmetic = libState.category === 'cosmetic';
  if (!isCosmetic && libState.cosmeticBrand) {
    libState.cosmeticBrand = '';
  }

  let drugTotal = 0;
  let cosmeticTotal = 0;
  const scopedItems = [];
  const broadCatCounts = new Map();
  let bookmarkedCount = 0;
  let fridgeCount = 0;
  let incompleteCount = 0;
  let fixCount = 0;
  for (const item of items) {
    const cat = item.category || 'drug';
    if (cat === 'cosmetic') cosmeticTotal++;
    else drugTotal++;
    if (cat !== libState.category) continue;
    scopedItems.push(item);
    if (item.broadCategory) broadCatCounts.set(item.broadCategory, (broadCatCounts.get(item.broadCategory) || 0) + 1);
    if (item.bookmarked) bookmarkedCount++;
    if (item.refrigerated) fridgeCount++;
    if (item.missing.length > 0) incompleteCount++;
    if (needsImageFix(item)) fixCount++;
  }

  const cosmeticBrands = isCosmetic ? getCosmeticBrandCounts(scopedItems) : [];
  if (isCosmetic && libState.cosmeticBrand && !cosmeticBrands.some((b) => b.brand === libState.cosmeticBrand)) {
    libState.cosmeticBrand = '';
  }
  const cosmeticCategories = isCosmetic ? getCosmeticCategoryCounts(scopedItems, libState.cosmeticBrand) : [];

  let currentList = filterLibraryItems(items, libState);
  let renderedCount = Math.min(PAGE_SIZE, currentList.length);

  const emptyListHtml = `<section class="card text-muted" style="text-align:center;">${escapeHtml(t('library.emptyMatch'))}</section>`;
  const initialCardsHtml = currentList.length === 0 ? emptyListHtml : renderDrugListCards(currentList.slice(0, renderedCount), hideSuspectImages);

  const html = `
    <div class="seg-tabs">
      <button class="seg-btn ${libState.category === 'drug' ? 'active' : ''}" data-cat="drug" type="button">${escapeHtml(t('library.drugsTab', { count: drugTotal }))}</button>
      <button class="seg-btn ${libState.category === 'cosmetic' ? 'active' : ''}" data-cat="cosmetic" type="button">${escapeHtml(t('library.cosmeticsTab', { count: cosmeticTotal }))}</button>
    </div>
    <div class="search-bar">
      <input class="input" id="lib-search" type="search" autocomplete="off" value="${escapeHtml(libState.query)}" placeholder="${escapeHtml(t('library.searchPlaceholder'))}" />
      <button class="btn btn-primary" id="btn-add-drug" type="button" aria-label="${escapeHtml(t('library.addDrugAria'))}">${ICONS.plus}</button>
    </div>

    ${isCosmetic ? `
      <div class="field-row" style="margin-bottom:8px;">
        <select class="input ltr" dir="ltr" id="lib-cosmetic-brand" aria-label="${escapeHtml(t('library.cosmeticBrandAria'))}">
          <option value="">${escapeHtml(t('library.allCosmeticBrands', { count: scopedItems.length }))}</option>
          ${cosmeticBrands.map((b) => `<option value="${escapeHtml(b.brand)}" ${libState.cosmeticBrand === b.brand ? 'selected' : ''}>${escapeHtml(b.brand)} (${b.count})</option>`).join('')}
        </select>
        <select class="input ltr" dir="ltr" id="lib-broad-cat" aria-label="${escapeHtml(t('library.broadCatAria'))}">
          <option value="">${escapeHtml(t('library.allCosmeticCategories', { count: scopedItems.length }))}</option>
          ${cosmeticCategories.map((cc) => `<option value="${escapeHtml(cc.category)}" ${libState.broadCategory === cc.category ? 'selected' : ''}>${escapeHtml(cc.category)} (${cc.count})</option>`).join('')}
        </select>
      </div>
      <div style="margin-bottom:8px;">
        <button class="btn btn-tonal btn-sm btn-block" id="btn-lib-ai-routine" type="button">${escapeHtml(t('library.aiRoutineBtn'))}</button>
      </div>
    ` : `
      <select class="input" id="lib-broad-cat" aria-label="${escapeHtml(t('library.broadCatAria'))}">
        <option value="">${escapeHtml(t('library.allBroadCategories', { count: scopedItems.length }))}</option>
        ${BROAD_CATEGORIES.map((bc) => {
          const cnt = broadCatCounts.get(bc) || 0;
          return `<option value="${escapeHtml(bc)}" ${libState.broadCategory === bc ? 'selected' : ''}>${escapeHtml(bc)} (${cnt})</option>`;
        }).join('')}
      </select>
    `}

    <div class="filter-row">
      <button class="filter-chip ${libState.filter === 'all' ? 'active' : ''}" data-filter="all" type="button">${escapeHtml(t('library.filterAll', { count: scopedItems.length }))}</button>
      <button class="filter-chip ${libState.filter === 'bookmarked' ? 'active' : ''}" data-filter="bookmarked" type="button">${escapeHtml(t('library.filterBookmarked', { count: bookmarkedCount }))}</button>
      <button class="filter-chip ${libState.filter === 'fridge' ? 'active' : ''}" data-filter="fridge" type="button">${escapeHtml(t('library.filterFridge', { count: fridgeCount }))}</button>
      <button class="filter-chip ${libState.filter === 'incomplete' ? 'active' : ''}" data-filter="incomplete" type="button">${escapeHtml(t('library.filterIncomplete', { count: incompleteCount }))}</button>
      <button class="filter-chip ${libState.filter === 'images_to_fix' ? 'active' : ''}" data-filter="images_to_fix" type="button">${escapeHtml(t('library.filterImagesToFix', { count: fixCount }))}</button>
    </div>

    <div class="drug-list" id="lib-drug-list">
      ${initialCardsHtml}
    </div>
    <div id="lib-pagination-footer"></div>
  `;

  return {
    html,
    bind: () => {
      const listEl = document.getElementById('lib-drug-list');
      const footerEl = document.getElementById('lib-pagination-footer');

      const appendNextPage = () => {
        if (!listEl || renderedCount >= currentList.length) return;
        const nextSlice = currentList.slice(renderedCount, renderedCount + PAGE_SIZE);
        renderedCount += nextSlice.length;
        listEl.insertAdjacentHTML('beforeend', renderDrugListCards(nextSlice, hideSuspectImages));
        observeThumbnails(listEl);
        renderPaginationFooter();
      };

      const renderPaginationFooter = () => {
        if (scrollObserver) {
          scrollObserver.disconnect();
          scrollObserver = null;
        }
        if (!footerEl) return;
        if (renderedCount >= currentList.length) {
          footerEl.innerHTML = '';
          return;
        }
        footerEl.innerHTML = `
          <div id="lib-scroll-sentinel" class="scroll-sentinel" aria-hidden="true"></div>
          <button class="btn btn-ghost btn-sm btn-block" id="btn-lib-load-more" type="button" style="margin-top:8px;">
            ${escapeHtml(t('library.loadMore', { rendered: renderedCount, total: currentList.length }))}
          </button>
        `;
        document.getElementById('btn-lib-load-more')?.addEventListener('click', appendNextPage);
        const sentinel = document.getElementById('lib-scroll-sentinel');
        if (sentinel && typeof IntersectionObserver === 'function') {
          scrollObserver = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) appendNextPage();
          }, { rootMargin: '240px 0px' });
          scrollObserver.observe(sentinel);
        }
      };

      // Delegated row activation, bookmark toggle, & corner flag modal (works for initial 40 items + infinite scroll)
      listEl?.addEventListener('click', async (e) => {
        const target = /** @type {HTMLElement | null} */ (e.target);
        const bmBtn = target?.closest?.('[data-bookmark-id]');
        if (bmBtn) {
          e.stopPropagation();
          const bid = bmBtn.getAttribute('data-bookmark-id');
          if (!bid) return;
          const res = await toggleVariantBookmark(bid);
          if (res.ok) {
            showToast(res.bookmarked ? t('library.bookmarkedToast') : t('library.unbookmarkedToast'));
            onRerender();
          }
          return;
        }
        const flagBtn = target?.closest?.('[data-flag-id]');
        if (flagBtn) {
          e.stopPropagation();
          const fid = flagBtn.getAttribute('data-flag-id');
          const found = fid ? itemById.get(fid) : null;
          if (found) openImageFlagSheet(found, { onUpdated: () => onRerender() });
          return;
        }
        const row = target?.closest?.('[data-item-id]');
        const id = row?.getAttribute('data-item-id');
        const found = id ? itemById.get(id) : null;
        if (found) openDetailSheet(found, classes, indications, onRerender, { hideSuspectImages, allItems: items });
      });
      listEl?.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        const row = /** @type {HTMLElement | null} */ (ev.target)?.closest?.('[data-item-id]');
        if (!row) return;
        ev.preventDefault();
        const found = itemById.get(row.getAttribute('data-item-id') || '');
        if (found) openDetailSheet(found, classes, indications, onRerender, { hideSuspectImages, allItems: items });
      });

      if (listEl) observeThumbnails(listEl);
      renderPaginationFooter();

      // Debounced (250ms) in-place search so #lib-search never loses focus or closes mobile keyboard
      document.getElementById('lib-search')?.addEventListener('input', (e) => {
        libState.query = /** @type {HTMLInputElement} */ (e.target).value;
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          searchTimer = null;
          if (!listEl || !listEl.isConnected) return;
          revokeThumbObserverAndUrls();
          currentList = filterLibraryItems(items, libState);
          renderedCount = Math.min(PAGE_SIZE, currentList.length);
          listEl.innerHTML = currentList.length === 0
            ? emptyListHtml
            : renderDrugListCards(currentList.slice(0, renderedCount), hideSuspectImages);
          observeThumbnails(listEl);
          renderPaginationFooter();
        }, SEARCH_DEBOUNCE_MS);
      });

      document.getElementById('lib-cosmetic-brand')?.addEventListener('change', (e) => {
        libState.cosmeticBrand = /** @type {HTMLSelectElement} */ (e.target).value;
        libState.broadCategory = '';
        onRerender();
      });

      document.getElementById('lib-broad-cat')?.addEventListener('change', (e) => {
        libState.broadCategory = /** @type {HTMLSelectElement} */ (e.target).value;
        onRerender();
      });

      document.querySelectorAll('[data-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          libState.category = btn.getAttribute('data-cat') || 'drug';
          libState.cosmeticBrand = '';
          libState.broadCategory = '';
          onRerender();
        });
      });
      document.querySelectorAll('[data-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          libState.filter = btn.getAttribute('data-filter') || 'all';
          libState.missingField = '';
          onRerender();
        });
      });
      document.getElementById('btn-add-drug')?.addEventListener('click', () => {
        openVariantForm({ category: libState.category }, classes, indications, onRerender);
      });
      document.getElementById('btn-lib-ai-routine')?.addEventListener('click', () => {
        const q = libState.cosmeticBrand
          ? `?sub=routine&brand=${encodeURIComponent(libState.cosmeticBrand)}`
          : '?sub=routine';
        const targetHash = `#more/ai${q}`;
        if (location.hash === targetHash) {
          window.dispatchEvent(new HashChangeEvent('hashchange'));
        } else {
          location.hash = targetHash;
        }
      });

      if (autoOpenItem) {
        const targetCard = document.querySelector(`#lib-drug-list [data-item-id="${CSS.escape(autoOpenItem.id)}"]`);
        targetCard?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        openDetailSheet(autoOpenItem, classes, indications, onRerender, { hideSuspectImages, allItems: items });
      }
    }
  };
}
