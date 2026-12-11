// @ts-check
import { matchBrandAnswer, matchAnyBrandRecall } from '../../domain/matcher.js';
import { getQuestionPrompt, localizeQuizOption } from '../../domain/quiz.js';
import { abandonSession, saveActiveSession, recordAttempt, getImageObjectUrl, revokeBlobUrl } from '../../services/trainingService.js';
import { getAiConfig, checkTypedAnswerWithAi } from '../../services/ai/aiService.js';
import { getEnrichedLibrary, toggleVariantBookmark } from '../../services/databaseService.js';
import { t, getLang } from '../i18n/i18n.js';
import { navigateToLibraryItem } from './library.js';
import { ICONS } from '../components/icons.js';
import { showToast } from '../components/shell.js';
import { esc as escapeHtml } from '../utils/html.js';
import { renderSafeMarkdown } from '../../domain/grounding.js';
import { openImageFlagSheet } from '../components/imageFlagSheet.js';
import { trState, speakWord, cleanupTrainingObjectUrls } from './trainingState.js';

/** One question at a time: render, grade, record, and either show feedback (Practice), Flashcard flip, or auto-advance (Exam). */
export async function renderSessionView(onRerender, allBrandNames, allItems = []) {
  const lang = getLang();
  const sess = trState.activeSession;
  const q = sess.questions[sess.index];
  if (!q) {
    cleanupTrainingObjectUrls();
    trState.lastSummary = sess;
    trState.activeSession = null;
    trState.flashFlipped = false;
    onRerender();
    return { html: '', bind: () => {} };
  }
  if (!trState.questionStartedAt) trState.questionStartedAt = Date.now();

  const curImgKey = q.imagePlaceholder
    ? null
    : (q.imageId || (q.imageFilename ? `file:${q.category || 'drug'}:${q.imageFilename}` : null));
  if (curImgKey !== trState.imgForId) {
    if (trState.imgUrl) {
      revokeBlobUrl(trState.imgUrl);
      trState.imgUrl = null;
    }
    if (curImgKey && curImgKey === trState.preloadImgForId && trState.preloadImgUrl) {
      trState.imgUrl = trState.preloadImgUrl;
      trState.preloadImgUrl = null;
      trState.preloadImgForId = null;
    } else if (curImgKey) {
      const fetchedUrl = await getImageObjectUrl(q.imageId, q.imageFilename, q.category || 'drug');
      if (!trState.activeSession || trState.activeSession.id !== sess.id || trState.activeSession.index !== sess.index) {
        if (fetchedUrl) revokeBlobUrl(fetchedUrl);
        return { html: '', bind: () => {} };
      }
      trState.imgUrl = fetchedUrl;
    }
    trState.imgForId = curImgKey;
    trState.imgExpanded = false;
  }

  // Preload ONLY the next question's image in background
  const nextQ = sess.questions[sess.index + 1];
  const nextImgKey = nextQ?.imagePlaceholder
    ? null
    : (nextQ?.imageId || (nextQ?.imageFilename ? `file:${nextQ.category || 'drug'}:${nextQ.imageFilename}` : null));
  if (trState.preloadImgForId && trState.preloadImgForId !== nextImgKey) {
    if (trState.preloadImgUrl) {
      revokeBlobUrl(trState.preloadImgUrl);
      trState.preloadImgUrl = null;
    }
    trState.preloadImgForId = null;
  }
  if (nextImgKey && nextImgKey !== trState.preloadImgForId) {
    trState.preloadImgForId = nextImgKey;
    const expectedSessId = sess.id;
    getImageObjectUrl(nextQ.imageId, nextQ.imageFilename, nextQ.category || 'drug').then((url) => {
      if (!url) return;
      if (!trState.activeSession || trState.activeSession.id !== expectedSessId || trState.preloadImgForId !== nextImgKey) {
        revokeBlobUrl(url);
        return;
      }
      if (trState.preloadImgUrl) revokeBlobUrl(trState.preloadImgUrl);
      trState.preloadImgUrl = url;
    }).catch(() => {});
  }

  const total = sess.questions.length;
  const letters = ['A', 'B', 'C', 'D'];
  const isExam = Boolean(sess.examMode);
  const fb = isExam ? null : trState.feedback;
  const aiCfg = await getAiConfig();
  const aiCheckAvailable = !isExam && aiCfg.enabled && aiCfg.trainingCheckEnabled && Boolean(aiCfg.apiKey) && navigator.onLine;

  const liveItem = (allItems || []).find((it) => it.id === q.variantId);
  const isBookmarked = liveItem ? Boolean(liveItem.bookmarked) : Boolean(q.bookmarked);
  const liveNotes = liveItem ? (liveItem.notes || '') : (q.notes || '');
  const liveCosmeticBrand = liveItem ? (liveItem.cosmeticBrand || '') : (q.cosmeticBrand || '');
  const liveSubLine = liveItem ? (liveItem.subLine || '') : (q.subLine || '');
  const liveTargetType = liveItem ? (liveItem.targetType || '') : (q.targetType || '');
  const liveTip = liveItem ? (liveItem.counselingTip || '') : (q.counselingTip || '');
  const brandLineText = [liveCosmeticBrand, liveSubLine].filter(Boolean).join(' · ');

  // Show Refrigerated badge on drug cards whenever refrigeration is NOT the answer being tested
  const showFridgeBadge = Boolean(q.refrigerated && q.mode !== 'refrigerated' && !q.imageOnly && !q.subject);
  const fridgeBadgeHtml = showFridgeBadge
    ? `<div style="margin-top:6px;"><span class="chip chip-ice">${ICONS.snowflake} ${t('common.refrigeratedBadge')}</span></div>`
    : '';

  const flagCls = q.imageStatus === 'flagged' ? 'is-flagged' : q.aiImageStatus === 'suspect' ? 'is-suspect' : '';

  let bodyHtml = '';
  if (q.kind === 'flashcard') {
    let frontMediaHtml = '';
    if (q.imagePlaceholder) {
      frontMediaHtml = `
        <div class="img-corner-wrap img-corner-wrap--block">
          <div class="img-placeholder-box" style="min-height:110px;">
            <span>${q.imagePlaceholder === 'flagged' ? t('training.hiddenFlaggedBox') : t('training.hiddenSuspectBox')}</span>
          </div>
          <button type="button" class="img-flag-btn is-flagged" id="btn-quiz-flag-img" aria-label="${escapeHtml(t('training.flagImgAria'))}">${ICONS.flag}</button>
        </div>
      `;
    } else if ((q.imageId || q.imageFilename) && trState.imgUrl) {
      frontMediaHtml = `
        <div class="quiz-img-wrap" style="margin:0;">
          <div class="img-corner-wrap">
            <img src="${trState.imgUrl}" alt="${escapeHtml(t('training.boxOfAlt'))} ${escapeHtml(q.brandName)}" class="quiz-img" style="max-height:170px;" />
            <button type="button" class="img-flag-btn ${flagCls}" id="btn-quiz-flag-img" aria-label="${escapeHtml(t('training.flagImgAria'))}">${ICONS.flag}</button>
          </div>
        </div>
      `;
    } else {
      frontMediaHtml = `<div class="thumb" style="width:64px;height:64px;font-size:26px;">${escapeHtml((q.brandName || '?').charAt(0).toUpperCase())}</div>`;
    }

    const backRow = (lbl, val) => val ? `
      <div class="detail-row">
        <span class="text-muted">${escapeHtml(lbl)}</span>
        <span class="ltr" dir="ltr" style="font-weight:600;">${escapeHtml(val)}</span>
      </div>
    ` : '';

    bodyHtml = `
      <div id="flashcard-box" class="flashcard ${trState.flashFlipped ? 'is-flipped' : ''}" role="button" tabindex="0" aria-pressed="${trState.flashFlipped ? 'true' : 'false'}">
        <div class="flashcard-front">
          ${frontMediaHtml}
          ${brandLineText ? `<div class="text-subtle ltr" dir="ltr" style="font-size:12px;font-weight:600;margin-top:4px;">${escapeHtml(brandLineText)}</div>` : ''}
          <div class="quiz-brand-name ltr" dir="ltr" style="font-size:22px;margin-top:2px;">${escapeHtml(q.brandName)}</div>
          ${q.subtitle ? `<div class="text-muted ltr" dir="ltr" style="font-size:13px;">${escapeHtml(q.subtitle)}</div>` : ''}
          ${fridgeBadgeHtml}
          <div class="text-subtle" style="font-size:13px;margin-top:6px;">${t('training.flashTapToFlip')}</div>
        </div>
        <div class="flashcard-back">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span class="text-muted" style="font-size:12px;font-weight:700;">${q.category === 'cosmetic' ? t('training.flashCosmeticBackTitle') : t('training.flashBackTitle')}</span>
            ${q.refrigerated ? `<span class="chip chip-ice">${ICONS.snowflake} ${t('common.refrigeratedBadge')}</span>` : ''}
          </div>
          <div class="ltr" dir="ltr" style="font-weight:700;font-size:18px;">${escapeHtml(q.brandName)} ${q.subtitle ? `<span class="text-muted" style="font-size:13px;font-weight:400;">· ${escapeHtml(q.subtitle)}</span>` : ''}</div>
          ${backRow(t('library.detail.cosmeticBrand'), liveCosmeticBrand)}
          ${backRow(t('library.detail.subLine'), liveSubLine)}
          ${backRow(t('library.detail.activeIngredient'), q.activeIngredient)}
          ${backRow(t('library.detail.broadCategory'), q.broadCategory)}
          ${backRow(q.category === 'cosmetic' ? t('library.detail.targetType') : t('library.detail.drugClass'), liveTargetType || q.drugClassLabel)}
          ${backRow(t('library.detail.indication'), q.indicationLabel)}
          ${liveTip ? `<div class="banner banner-info" style="font-size:12px;margin-top:4px;" dir="auto"><b>${escapeHtml(t('training.counselingTipLabel'))}</b> ${escapeHtml(liveTip)}</div>` : ''}
          ${liveNotes ? `<div class="banner banner-info" style="font-size:12px;margin-top:4px;"><b>${t('library.hasNoteBadge')}:</b> ${escapeHtml(liveNotes)}</div>` : ''}
        </div>
      </div>
      <div class="text-subtle" style="text-align:center;font-size:12px;margin-top:10px;">${t('training.flashSwipeHint')}</div>
      <div class="btn-row" style="margin-top:10px;">
        <button class="btn btn-primary" style="flex:1;" id="btn-flash-got-it" type="button">${t('training.flashGotItBtn')}</button>
        <button class="btn btn-tonal" style="flex:1;" id="btn-flash-review" type="button">${t('training.flashNeedsReviewBtn')}</button>
      </div>
    `;
  } else if (q.kind === 'mcq') {
    let headerHtml = '';
    if (q.imageOnly) {
      if (q.imagePlaceholder) {
        headerHtml = `
          <div class="quiz-img-wrap">
            <div class="img-corner-wrap img-corner-wrap--block">
              <div class="img-placeholder-box">
                <span>${q.imagePlaceholder === 'flagged' ? t('training.hiddenFlaggedBox') : t('training.hiddenSuspectBox')}</span>
              </div>
              <button type="button" class="img-flag-btn is-flagged" id="btn-quiz-flag-img" aria-label="${escapeHtml(t('training.flagImgAria'))}">${ICONS.flag}</button>
            </div>
          </div>
          ${!fb ? `<button type="button" class="btn btn-tonal btn-block" id="btn-skip-flagged-q" style="margin-bottom:10px;">${t('training.skipQuestionBtn')}</button>` : ''}
        `;
      } else {
        headerHtml = `<div class="quiz-img-wrap">${trState.imgUrl
          ? `<div class="img-corner-wrap"><img src="${trState.imgUrl}" alt="${escapeHtml(t('training.boxAlt'))}" class="quiz-img" /><button type="button" class="img-flag-btn ${flagCls}" id="btn-quiz-flag-img" aria-label="${escapeHtml(t('training.flagImgAria'))}">${ICONS.flag}</button></div>`
          : `<div class="text-muted">${t('training.loadingImg')}</div>`}</div>`;
      }
    } else if (q.subject) {
      headerHtml = `<div class="quiz-subject ltr" dir="ltr" style="font-size:19px;">${escapeHtml(q.subject)}</div>`;
    } else if (q.imagePlaceholder) {
      headerHtml = `
        <div class="quiz-brand-media">
          <div class="img-corner-wrap">
            <div class="img-placeholder-box img-placeholder-box--sm" title="${escapeHtml(t('training.hiddenImgTitle'))}">${q.imagePlaceholder === 'flagged' ? ICONS.flag : '!'}</div>
            <button type="button" class="img-flag-btn img-flag-btn--sm is-flagged" id="btn-quiz-flag-img" aria-label="${escapeHtml(t('training.fixOrReplaceAria'))}">${ICONS.flag}</button>
          </div>
          <div class="quiz-brand-info">
            ${brandLineText ? `<div class="text-subtle ltr" dir="ltr" style="font-size:12px;font-weight:600;">${escapeHtml(brandLineText)}</div>` : ''}
            <div class="quiz-brand-name ltr" dir="ltr">${escapeHtml(q.brandName)}</div>
            ${q.subtitle ? `<div class="quiz-brand-sub text-muted ltr" dir="ltr">${escapeHtml(q.subtitle)}</div>` : ''}
            ${fridgeBadgeHtml}
          </div>
        </div>
      `;
    } else if ((q.imageId || q.imageFilename) && trState.imgUrl) {
      headerHtml = `
        <div class="quiz-brand-media ${trState.imgExpanded ? 'expanded' : ''}">
          <div class="img-corner-wrap">
            <button type="button" class="quiz-brand-thumb" id="btn-zoom-img" aria-label="${escapeHtml(t('training.zoomImgAria'))}" title="${escapeHtml(t('training.zoomImgTitle'))}">
              <img src="${trState.imgUrl}" alt="${escapeHtml(t('training.boxOfAlt'))} ${escapeHtml(q.brandName)}" />
            </button>
            <button type="button" class="img-flag-btn img-flag-btn--sm ${flagCls}" id="btn-quiz-flag-img" aria-label="${escapeHtml(t('training.flagImgAria'))}">${ICONS.flag}</button>
          </div>
          <div class="quiz-brand-info">
            ${brandLineText ? `<div class="text-subtle ltr" dir="ltr" style="font-size:12px;font-weight:600;">${escapeHtml(brandLineText)}</div>` : ''}
            <div class="quiz-brand-name ltr" dir="ltr">${escapeHtml(q.brandName)}</div>
            ${q.subtitle ? `<div class="quiz-brand-sub text-muted ltr" dir="ltr">${escapeHtml(q.subtitle)}</div>` : ''}
            ${fridgeBadgeHtml}
          </div>
        </div>
      `;
    } else {
      headerHtml = `
        ${brandLineText ? `<div class="text-subtle ltr" dir="ltr" style="text-align:center;font-size:12px;font-weight:600;margin-bottom:4px;">${escapeHtml(brandLineText)}</div>` : ''}
        <div class="quiz-subject ltr" dir="ltr">${escapeHtml(q.brandName)}</div>
        ${q.subtitle ? `<div class="text-muted ltr" dir="ltr" style="text-align:center;font-size:14px;margin-bottom:8px;">${escapeHtml(q.subtitle)}</div>` : ''}
        ${showFridgeBadge ? `<div style="text-align:center;margin-bottom:12px;"><span class="chip chip-ice">${ICONS.snowflake} ${t('common.refrigeratedBadge')}</span></div>` : ''}
      `;
    }

    bodyHtml = `
      ${headerHtml}
      <div class="quiz-options">
        ${q.options.map((opt, idx) => {
          let cls = 'quiz-opt';
          if (fb) {
            if (opt === q.answer) cls += ' correct';
            else if (opt === fb.answerGiven) cls += ' wrong';
          }
          const optText = localizeQuizOption(opt, q.mode, lang);
          const isRefrig = q.mode === 'refrigerated';
          return `<button class="${cls}" data-mcq-opt="${escapeHtml(opt)}" type="button" ${fb ? 'disabled' : ''}>
            <span class="badge-letter">${letters[idx] || idx + 1}</span>
            <span class="${isRefrig ? '' : 'ltr'}"${isRefrig ? '' : ' dir="ltr"'} style="text-align:start;flex:1;">${escapeHtml(optText)}</span>
          </button>`;
        }).join('')}
      </div>
    `;
  } else if (q.kind === 'audio_type') {
    bodyHtml = `
      <div style="text-align:center;margin:16px 0;">
        <button class="audio-btn" id="btn-speak" type="button" aria-label="${escapeHtml(t('training.listenAria'))}">${ICONS.training}</button>
        <div class="text-muted" style="font-size:13px;margin-top:8px;">${t('training.listenHint')}</div>
      </div>
      <form id="audio-form" class="form-stack">
        <input class="input ltr" dir="ltr" id="audio-input" autocomplete="off" placeholder="${escapeHtml(t('training.typeBrandPlaceholder'))}" ${fb ? 'disabled' : ''} value="${fb ? escapeHtml(fb.answerGiven) : ''}" />
        ${!fb ? `<button class="btn btn-primary btn-block" type="submit">${isExam ? t('training.confirmNextBtn') : t('training.checkAnswerBtn')}</button>` : ''}
      </form>
    `;
  } else if (q.kind === 'set_input') {
    bodyHtml = `
      <div class="quiz-subject ltr" dir="ltr" style="font-size:19px;margin-bottom:12px;">${escapeHtml(q.indicationLabel)}</div>
      <form id="recall-form" class="form-stack">
        <input class="input ltr" dir="ltr" id="recall-input" autocomplete="off" ${sess.hardMode ? '' : 'list="dl-brands"'} placeholder="${escapeHtml(t('training.typeRecallPlaceholder'))}" ${fb ? 'disabled' : ''} value="${fb ? escapeHtml(fb.answerGiven) : ''}" />
        ${sess.hardMode ? '' : `<datalist id="dl-brands">${allBrandNames.map((b) => `<option value="${escapeHtml(b)}"></option>`).join('')}</datalist>`}
        ${!fb ? `<button class="btn btn-primary btn-block" id="btn-submit-recall" type="submit">${isExam ? t('training.confirmNextBtn') : t('training.checkAnswerBtn')}</button>` : ''}
      </form>
    `;
  }

  const displayCorrectAnswer = localizeQuizOption(fb?.matchedBrand || q.answer, q.mode, lang);
  const promptText = getQuestionPrompt(q, lang);

  const html = `
    <div class="quiz-topbar">
      <button class="icon-btn" id="btn-exit-quiz" type="button" aria-label="${escapeHtml(t('training.endRoundAria'))}">${ICONS.close}</button>
      <div class="seg-progress">
        ${sess.questions.map((_, i) => `<span class="seg-bar ${i < sess.index ? 'done' : i === sess.index ? 'current' : ''}"></span>`).join('')}
      </div>
      ${isExam ? `<span class="chip chip-sample" style="font-size:11px;">${t('training.examBadge')}</span>` : ''}
      ${q.variantId ? `<button type="button" class="bookmark-btn ${isBookmarked ? 'is-active' : ''}" id="btn-quiz-bookmark" aria-label="${escapeHtml(t('training.bookmarkQuizAria'))}" title="${escapeHtml(t('training.bookmarkQuizAria'))}">${ICONS.star}</button>` : ''}
      <span class="tabular text-muted" style="font-size:13px;font-weight:700;">${sess.index + 1}/${total}</span>
    </div>

    <section class="card">
      <p class="text-muted" style="margin:0 0 10px;font-size:14px;">${escapeHtml(promptText)}</p>
      ${bodyHtml}
    </section>

    ${fb && q.kind !== 'flashcard' ? `
      <section class="card" id="quiz-feedback-card" aria-live="polite" style="border-color:${fb.correct ? 'var(--success)' : 'var(--error)'};background:${fb.correct ? 'var(--success-soft)' : 'var(--error-soft)'};">
        <div style="font-weight:700;color:${fb.correct ? 'var(--success)' : 'var(--error)'};margin-bottom:4px;">
          ${fb.status === 'almost' ? t('training.almostCorrect') : fb.correct ? t('training.correctAnswer') : t('training.wrongAnswer')}
        </div>
        ${q.imageOnly && q.brandName ? `<div style="font-size:13px;margin-bottom:2px;">${t('training.itemLabel')} <bdi class="ltr" dir="ltr" style="font-weight:700;">${escapeHtml(q.brandName)}</bdi>${brandLineText ? ` <span class="text-subtle ltr" dir="ltr">(${escapeHtml(brandLineText)})</span>` : ''}</div>` : ''}
        <div style="font-size:14px;">${t('training.rightAnswerLabel')} <bdi class="${q.mode === 'refrigerated' ? '' : 'ltr'}"${q.mode === 'refrigerated' ? '' : ' dir="ltr"'} style="font-weight:700;">${escapeHtml(displayCorrectAnswer)}</bdi></div>
        ${q.mode === 'generic_equivalents' && q.revealDetail ? `
          <div id="quiz-equiv-explain" style="font-size:13px;margin-top:8px;padding:8px 10px;border-radius:8px;background:var(--surface);border:1px solid var(--border);display:flex;flex-direction:column;gap:4px;">
            ${q.revealDetail.activeIngredient ? `<div><b>${escapeHtml(t('training.sharedIngredientLabel'))}</b> <bdi class="ltr" dir="ltr" style="font-weight:700;">${escapeHtml(q.revealDetail.activeIngredient)}</bdi></div>` : ''}
            ${Array.isArray(q.relatedItems) && q.relatedItems.length > 0 ? `<div class="text-muted"><b>${escapeHtml(t('training.otherEquivalentsLabel'))}</b> <bdi class="ltr" dir="ltr">${escapeHtml(q.relatedItems.join(' · '))}</bdi></div>` : ''}
          </div>
        ` : ''}
        ${q.mode === 'therapeutic_alternatives' && q.revealDetail ? `
          <div id="quiz-alt-explain" style="font-size:13px;margin-top:8px;padding:8px 10px;border-radius:8px;background:var(--surface);border:1px solid var(--border);display:flex;flex-direction:column;gap:4px;">
            ${q.revealDetail.drugClassLabel ? `<div><b>${escapeHtml(t('training.sharedClassLabel'))}</b> <bdi class="ltr" dir="ltr" style="font-weight:700;">${escapeHtml(q.revealDetail.drugClassLabel)}</bdi></div>` : ''}
            <div>
              <b>${escapeHtml(t('training.ingredientCompareLabel'))}</b>
              <div class="ltr" dir="ltr" style="margin-top:2px;">
                <span style="font-weight:600;">${escapeHtml(q.revealDetail.targetBrand || q.brandName)}</span> (${escapeHtml(q.revealDetail.targetActiveIngredient || '')})
                ↔
                <span style="font-weight:600;">${escapeHtml(q.revealDetail.alternativeBrand || q.answer)}</span> (${escapeHtml(q.revealDetail.alternativeActiveIngredient || '')})
              </div>
            </div>
            ${Array.isArray(q.relatedItems) && q.relatedItems.length > 0 ? `
              <div class="text-muted">
                <b>${escapeHtml(t('training.otherAlternativesLabel'))}</b>
                <bdi class="ltr" dir="ltr">${escapeHtml(q.relatedItems.map((r) => (typeof r === 'string' ? r : `${r.brandName}${r.activeIngredient ? ` (${r.activeIngredient})` : ''}`)).join(' · '))}</bdi>
              </div>
            ` : ''}
          </div>
        ` : ''}
        ${liveTip ? `<div class="banner banner-info" style="font-size:12px;margin-top:8px;" dir="auto"><b>${escapeHtml(t('training.counselingTipLabel'))}</b> ${escapeHtml(liveTip)}</div>` : ''}
        ${fb.otherBrands && fb.otherBrands.length > 0 ? `
          <div style="font-size:13px;margin-top:6px;color:var(--text-2);">
            ${t('training.otherBrandsLabel')} <bdi class="ltr" dir="ltr" style="font-weight:600;">${escapeHtml(fb.otherBrands.join(' · '))}</bdi>
          </div>
        ` : ''}
        ${fb.detail ? `<div style="font-size:13px;margin-top:4px;">${fb.detail}</div>` : ''}
        ${aiCheckAvailable && (q.kind === 'audio_type' || q.kind === 'set_input') && !fb.correct ? `
          <div style="margin-top:8px;">
            <button class="btn btn-tonal btn-sm" id="btn-ai-check" type="button" ${trState.aiCheck?.loading ? 'disabled' : ''}>${trState.aiCheck?.loading ? t('training.checkingAiBtn') : t('training.checkWithAiBtn')}</button>
            ${trState.aiCheck?.text ? `<div style="font-size:13px;margin-top:6px;">${renderSafeMarkdown(trState.aiCheck.text)}</div>` : ''}
            ${trState.aiCheck?.error ? `<div style="font-size:12px;margin-top:6px;color:var(--error);">${escapeHtml(trState.aiCheck.error)}</div>` : ''}
          </div>` : ''}
        <div class="btn-row" style="margin-top:12px;">
          <button class="btn btn-primary" style="flex:1;" id="btn-next-q" type="button">${sess.index + 1 >= total ? t('training.showSummaryBtn') : t('training.nextQuestionBtn')}</button>
          <button class="btn btn-ghost btn-sm" id="btn-open-lib" type="button">${t('training.openInLibraryBtn')}</button>
        </div>
      </section>
    ` : ''}
  `;

  async function submitEvaluation(evalRes, { skipFeedback = false } = {}) {
    const res = await recordAttempt(sess, q, evalRes, Date.now() - trState.questionStartedAt);
    const updatedSession = res.updatedSession;
    if (res.mistakeAction?.action === 'delete') {
      showToast(t('training.mistakeRemovedToast'));
    }
    if (isExam || skipFeedback) {
      // Exam / Flashcards: advance immediately to next card or summary
      trState.feedback = null;
      trState.chips = [];
      trState.aiCheck = null;
      trState.imgExpanded = false;
      trState.flashFlipped = false;
      trState.questionStartedAt = Date.now();
      if (trState.imgUrl) { revokeBlobUrl(trState.imgUrl); trState.imgUrl = null; trState.imgForId = null; }
      if (updatedSession.status === 'completed') {
        cleanupTrainingObjectUrls();
        trState.lastSummary = updatedSession;
        trState.activeSession = null;
      } else {
        trState.activeSession = updatedSession;
      }
      trState.locked = false;
      onRerender();
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }

    trState.activeSession = { ...updatedSession, index: sess.index, status: 'active' };
    trState.feedback = { ...evalRes, nextSession: updatedSession };
    trState.locked = false;
    onRerender();
    requestAnimationFrame(() => {
      document.getElementById('quiz-feedback-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  return {
    html,
    bind: () => {
      document.getElementById('btn-exit-quiz')?.addEventListener('click', async () => {
        await abandonSession(sess);
        cleanupTrainingObjectUrls();
        trState.activeSession = null; trState.feedback = null; trState.chips = [];
        trState.imgExpanded = false; trState.flashFlipped = false; trState.aiCheck = null;
        onRerender();
      });

      document.getElementById('btn-quiz-bookmark')?.addEventListener('click', async () => {
        if (!q.variantId) return;
        const res = await toggleVariantBookmark(q.variantId);
        if (res.ok) {
          for (const qq of sess.questions) {
            if (qq.variantId === q.variantId) qq.bookmarked = res.bookmarked;
          }
          await saveActiveSession(sess);
          showToast(res.bookmarked ? t('library.bookmarkedToast') : t('library.unbookmarkedToast'));
          onRerender();
        }
      });

      document.getElementById('btn-zoom-img')?.addEventListener('click', () => {
        trState.imgExpanded = !trState.imgExpanded;
        onRerender();
      });

      document.querySelectorAll('.quiz-img, .quiz-brand-thumb img').forEach((imgEl) => {
        imgEl.addEventListener('error', () => {
          const thumbBtn = imgEl.closest('.quiz-brand-thumb');
          if (thumbBtn instanceof HTMLElement && imgEl.closest('.quiz-brand-media')) {
            thumbBtn.style.display = 'none';
            return;
          }
          const imgWrap = imgEl.closest('.quiz-img-wrap');
          if (imgWrap instanceof HTMLElement) imgWrap.style.display = 'none';
        }, { once: true });
      });

      const submitFlashcard = async (known) => {
        if (trState.locked) return;
        trState.locked = true;
        await submitEvaluation(
          {
            correct: Boolean(known),
            answerGiven: known ? 'flashcard_got_it' : 'flashcard_needs_review'
          },
          { skipFeedback: true }
        );
      };

      const flashBox = document.getElementById('flashcard-box');
      if (flashBox) {
        const toggleFlip = () => {
          trState.flashFlipped = !trState.flashFlipped;
          flashBox.classList.toggle('is-flipped', trState.flashFlipped);
          flashBox.setAttribute('aria-pressed', trState.flashFlipped ? 'true' : 'false');
        };
        flashBox.addEventListener('click', (e) => {
          if (/** @type {HTMLElement | null} */ (e.target)?.closest?.('#btn-quiz-flag-img')) return;
          toggleFlip();
        });
        flashBox.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggleFlip();
          }
        });
        let touchX = 0;
        let touchY = 0;
        flashBox.addEventListener('touchstart', (e) => {
          const touch = e.changedTouches?.[0];
          if (touch) { touchX = touch.clientX; touchY = touch.clientY; }
        }, { passive: true });
        flashBox.addEventListener('touchend', (e) => {
          const touch = e.changedTouches?.[0];
          if (!touch) return;
          const dx = touch.clientX - touchX;
          const dy = touch.clientY - touchY;
          if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.2) {
            submitFlashcard(dx > 0);
          }
        });
      }
      document.getElementById('btn-flash-got-it')?.addEventListener('click', () => submitFlashcard(true));
      document.getElementById('btn-flash-review')?.addEventListener('click', () => submitFlashcard(false));

      document.getElementById('btn-quiz-flag-img')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openImageFlagSheet(q, {
          onUpdated: async (info) => {
            const patchQuestions = (fn) => {
              for (const qq of sess.questions) {
                if (qq.variantId === info.variantId) fn(qq);
              }
            };
            if (info.action === 'flagged') {
              if (trState.imgUrl) { revokeBlobUrl(trState.imgUrl); trState.imgUrl = null; }
              trState.imgForId = null;
              patchQuestions((qq) => {
                delete qq.imageId;
                delete qq.imageFilename;
                qq.imagePlaceholder = 'flagged';
                qq.imageStatus = 'flagged';
              });
              await saveActiveSession(sess);
              onRerender();
            } else if (info.action === 'replaced') {
              if (trState.imgUrl) { revokeBlobUrl(trState.imgUrl); trState.imgUrl = null; }
              trState.imgForId = null;
              patchQuestions((qq) => {
                qq.imageId = info.imageId;
                delete qq.imagePlaceholder;
                qq.imageStatus = 'verified';
                qq.aiImageStatus = 'unchecked';
              });
              await saveActiveSession(sess);
              onRerender();
            } else if (info.action === 'verified') {
              patchQuestions((qq) => {
                qq.imageStatus = 'verified';
                delete qq.imagePlaceholder;
              });
              await saveActiveSession(sess);
              onRerender();
            } else if (info.action === 'audited' && info.result) {
              patchQuestions((qq) => {
                qq.aiImageStatus = info.result.aiImageStatus;
                qq.aiReason = info.result.reason || '';
              });
              await saveActiveSession(sess);
              onRerender();
            }
          }
        });
      });

      document.getElementById('btn-skip-flagged-q')?.addEventListener('click', async () => {
        if (trState.imgUrl) { revokeBlobUrl(trState.imgUrl); trState.imgUrl = null; trState.imgForId = null; }
        trState.feedback = null;
        trState.chips = [];
        trState.aiCheck = null;
        trState.imgExpanded = false;
        trState.flashFlipped = false;
        trState.questionStartedAt = Date.now();
        sess.index += 1;
        if (sess.index >= sess.questions.length) {
          sess.status = 'completed';
          await saveActiveSession(sess);
          cleanupTrainingObjectUrls();
          trState.lastSummary = sess;
          trState.activeSession = null;
        } else {
          await saveActiveSession(sess);
        }
        onRerender();
        window.scrollTo({ top: 0, behavior: 'instant' });
      });

      document.getElementById('btn-ai-check')?.addEventListener('click', async () => {
        if (trState.aiCheck?.loading || !trState.feedback) return;
        trState.aiCheck = { loading: true };
        onRerender();
        const { items } = await getEnrichedLibrary();
        const item = items.find((it) => it.id === q.variantId) || null;
        const res = await checkTypedAnswerWithAi(q, trState.feedback.answerGiven || '', item, getLang());
        trState.aiCheck = res.ok ? { loading: false, text: res.text } : { loading: false, error: res.error };
        onRerender();
      });

      document.getElementById('btn-speak')?.addEventListener('click', () => speakWord(q.brandName));

      document.querySelectorAll('[data-mcq-opt]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (trState.locked || trState.feedback) return;
          trState.locked = true;
          const val = btn.getAttribute('data-mcq-opt') || '';
          await submitEvaluation({ correct: val === q.answer, answerGiven: val });
        });
      });

      document.getElementById('audio-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (trState.locked || trState.feedback) return;
        trState.locked = true;
        const typed = /** @type {HTMLInputElement} */ (document.getElementById('audio-input'))?.value || '';
        const m = matchBrandAnswer(typed, q.answer, allBrandNames);
        await submitEvaluation({
          correct: m.status === 'exact' || m.status === 'almost',
          status: m.status,
          answerGiven: typed
        });
      });

      document.getElementById('recall-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (trState.locked || trState.feedback) return;
        trState.locked = true;
        const typed = /** @type {HTMLInputElement} */ (document.getElementById('recall-input'))?.value || '';
        const r = matchAnyBrandRecall(typed, q.expectedBrands || [q.answer], allBrandNames);
        await submitEvaluation({
          correct: r.correct,
          status: r.status,
          matchedBrand: r.matchedBrand,
          otherBrands: r.otherBrands,
          partialScore: r.correct ? 1 : 0,
          answerGiven: typed
        });
      });

      document.getElementById('btn-next-q')?.addEventListener('click', () => {
        const nextSess = trState.feedback?.nextSession;
        trState.feedback = null; trState.chips = []; trState.aiCheck = null;
        trState.imgExpanded = false; trState.flashFlipped = false; trState.questionStartedAt = Date.now();
        if (trState.imgUrl) { revokeBlobUrl(trState.imgUrl); trState.imgUrl = null; trState.imgForId = null; }
        if (nextSess && nextSess.status === 'completed') {
          cleanupTrainingObjectUrls();
          trState.lastSummary = nextSess;
          trState.activeSession = null;
        } else if (nextSess) {
          trState.activeSession = nextSess;
        }
        onRerender();
        window.scrollTo({ top: 0, behavior: 'instant' });
      });

      document.getElementById('btn-open-lib')?.addEventListener('click', () => {
        navigateToLibraryItem(q.variantId || q.brandId || '');
      });
    }
  };
}
