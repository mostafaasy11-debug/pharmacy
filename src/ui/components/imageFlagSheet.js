// @ts-check
import { t, getLang } from '../i18n/i18n.js';
import { openSheet, closeSheet } from './sheet.js';
import { showToast } from './shell.js';
import { esc } from '../utils/html.js';
import { buildGoogleImagesUrl } from '../../domain/imageAudit.js';
import {
  flagVariantImage,
  verifyVariantImage,
  replaceVariantImage
} from '../../services/databaseService.js';
import { auditSingleImageWithAi } from '../../services/ai/imageAuditorService.js';

/**
 * Open the quick offline Flag & Instant Replace sheet for any drug card or quiz question.
 * Works 100% offline (except Google Images link & On-Demand Gemini Vision check).
 * @param {Record<string, any>} item
 * @param {{ onUpdated?: (info: any) => void | Promise<void> }} [opts]
 */
export function openImageFlagSheet(item, { onUpdated } = {}) {
  const variantId = item.variantId || item.id;
  const sub = [item.strength, item.dosageForm].filter(Boolean).join(' · ');
  const isFlagged = item.imageStatus === 'flagged';
  const isSuspect = item.aiImageStatus === 'suspect';
  const isVerified = item.imageStatus === 'verified' || item.aiImageStatus === 'verified';
  const isEn = getLang() === 'en';

  let statusHtml = '';
  if (isFlagged) {
    statusHtml = `<div class="banner err mt-2"><div><strong>${esc(t('imageQuality.flaggedBannerTitle'))}</strong>${item.flagReason ? `<div class="text-xs">${esc(item.flagReason)}</div>` : ''}</div></div>`;
  } else if (isSuspect) {
    statusHtml = `<div class="banner warn mt-2"><div><strong>${esc(t('imageQuality.suspectBannerTitle'))}</strong>${item.aiReason ? `<div class="text-xs">${esc(item.aiReason)}</div>` : ''}</div></div>`;
  } else if (isVerified) {
    statusHtml = `<div class="mt-2"><span class="img-status-badge img-status-badge--verified">${esc(t('imageQuality.verifiedBadge'))}</span></div>`;
  }

  const googleUrl = buildGoogleImagesUrl(item);

  const html = `
    <div>
      <div class="drug-title" dir="ltr">${esc(item.brandName || 'Unknown')}</div>
      ${sub ? `<div class="text-muted text-sm" dir="ltr">${esc(sub)}</div>` : ''}
      ${item.activeIngredient ? `<div class="text-muted text-xs" dir="ltr">${esc(item.activeIngredient)}</div>` : ''}
      ${statusHtml}
    </div>

    <div class="card mt-3" style="padding:12px;">
      <div class="section-title mb-2">${esc(t('imageQuality.sec1Title'))}</div>
      <div class="field mb-2">
        <label class="text-xs text-muted" for="inp-flag-reason">${esc(t('imageQuality.reasonLabel'))}</label>
        <input id="inp-flag-reason" class="input" dir="${isEn ? 'ltr' : 'rtl'}" value="${esc(item.flagReason || '')}" placeholder="${esc(t('imageQuality.reasonPlaceholder'))}" />
      </div>
      <div class="stack gap-2">
        <button id="btn-flag-wrong-img" type="button" class="btn btn-danger">${esc(t('imageQuality.flagAndHideBtn'))}</button>
        ${(isFlagged || isSuspect) ? `<button id="btn-mark-img-verified" type="button" class="btn btn-outline">${esc(t('imageQuality.markVerifiedBtn'))}</button>` : ''}
      </div>
    </div>

    <div class="card mt-3" style="padding:12px;">
      <div class="section-title mb-2">${esc(t('imageQuality.sec2Title'))}</div>
      <input id="inp-replace-camera" type="file" accept="image/*" capture="environment" class="sr-only" />
      <input id="inp-replace-gallery" type="file" accept="image/*" class="sr-only" />
      <div class="row gap-2" style="flex-wrap:wrap;">
        <button id="btn-replace-camera" type="button" class="btn btn-primary" style="flex:1;">${esc(t('imageQuality.cameraBtn'))}</button>
        <button id="btn-replace-gallery" type="button" class="btn btn-secondary" style="flex:1;">${esc(t('imageQuality.galleryBtn'))}</button>
      </div>
    </div>

    <div class="card mt-3" style="padding:12px;">
      <div class="section-title mb-2">${esc(t('imageQuality.sec3Title'))}</div>
      <div class="stack gap-2">
        <a id="btn-google-img-search" class="btn btn-outline" href="${esc(googleUrl)}" target="_blank" rel="noopener noreferrer">${esc(t('imageQuality.googleSearchBtn'))}</a>
        <button id="btn-ai-audit-single" type="button" class="btn btn-secondary">${esc(t('imageQuality.aiSingleBtn'))}</button>
        <div id="single-audit-result" class="text-sm"></div>
      </div>
    </div>
  `;

  openSheet(t('imageQuality.sheetTitle'), html, (body) => {
    const reasonEl = /** @type {HTMLInputElement} */ (body.querySelector('#inp-flag-reason'));
    const flagBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-flag-wrong-img'));
    const verifyBtn = /** @type {HTMLButtonElement | null} */ (body.querySelector('#btn-mark-img-verified'));
    const camBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-replace-camera'));
    const galBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-replace-gallery'));
    const camInp = /** @type {HTMLInputElement} */ (body.querySelector('#inp-replace-camera'));
    const galInp = /** @type {HTMLInputElement} */ (body.querySelector('#inp-replace-gallery'));
    const aiBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-ai-audit-single'));
    const aiResEl = /** @type {HTMLElement} */ (body.querySelector('#single-audit-result'));

    flagBtn.addEventListener('click', async () => {
      flagBtn.disabled = true;
      const reason = reasonEl.value.trim();
      const res = await flagVariantImage(variantId, reason);
      flagBtn.disabled = false;
      if (!res.ok) {
        showToast(res.error || t('imageQuality.flagErrorToast'), { type: 'err' });
        return;
      }
      showToast(t('imageQuality.flaggedToast'), { type: 'warn' });
      await onUpdated?.({ action: 'flagged', variantId, reason });
      closeSheet();
    });

    if (verifyBtn) {
      verifyBtn.addEventListener('click', async () => {
        verifyBtn.disabled = true;
        const res = await verifyVariantImage(variantId);
        verifyBtn.disabled = false;
        if (!res.ok) {
          showToast(res.error || t('imageQuality.verifyErrorToast'), { type: 'err' });
          return;
        }
        showToast(t('imageQuality.verifiedToast'), { type: 'ok' });
        await onUpdated?.({ action: 'verified', variantId });
        closeSheet();
      });
    }

    const handleReplace = async (file) => {
      if (!file) return;
      camBtn.disabled = true;
      galBtn.disabled = true;
      showToast(t('imageQuality.compressingToast'), { type: 'info' });
      const res = await replaceVariantImage(variantId, file, file.name || 'replacement.webp');
      camBtn.disabled = false;
      galBtn.disabled = false;
      if (!res.ok) {
        showToast(res.error || t('imageQuality.replaceErrorToast'), { type: 'err' });
        return;
      }
      showToast(t('imageQuality.replacedToast', { width: res.width, height: res.height }), { type: 'ok' });
      await onUpdated?.({ action: 'replaced', variantId, imageId: res.imageId });
      closeSheet();
    };

    camBtn.addEventListener('click', () => camInp.click());
    galBtn.addEventListener('click', () => galInp.click());
    camInp.addEventListener('change', () => handleReplace(camInp.files?.[0]));
    galInp.addEventListener('change', () => handleReplace(galInp.files?.[0]));

    aiBtn.addEventListener('click', async () => {
      aiBtn.disabled = true;
      aiResEl.innerHTML = `<div class="text-muted">${esc(t('imageQuality.checkingVision'))}</div>`;
      const res = await auditSingleImageWithAi(variantId, { force: true });
      aiBtn.disabled = false;
      if (!res.ok) {
        aiResEl.innerHTML = `<div class="banner err"><span>✕</span><div>${esc(res.error || t('imageQuality.aiSingleFail'))}</div></div>`;
        return;
      }
      const badgeCls = res.aiImageStatus === 'verified' ? 'ok' : 'warn';
      const title = res.aiImageStatus === 'verified' ? t('imageQuality.visionMatchTitle') : t('imageQuality.visionSuspectTitle');
      aiResEl.innerHTML = `
        <div class="banner ${badgeCls}">
          <div>
            <strong>${esc(title)}</strong>
            <div class="text-xs mt-1">${esc(t('imageQuality.confidenceLabel'))} ${Math.round((res.confidence || 0) * 100)}%${res.detectedText ? ` · ${esc(t('imageQuality.detectedTextLabel'))} <span dir="ltr">${esc(res.detectedText)}</span>` : ''}</div>
            ${res.reason ? `<div class="text-xs mt-1">${esc(res.reason)}</div>` : ''}
          </div>
        </div>
      `;
      await onUpdated?.({ action: 'audited', variantId, result: res });
    });
  });
}
