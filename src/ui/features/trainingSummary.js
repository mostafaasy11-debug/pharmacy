// @ts-check
import { startTrainingBatch } from '../../services/trainingService.js';
import { localizeQuizOption } from '../../domain/quiz.js';
import { t, getLang } from '../i18n/i18n.js';
import { navigateToLibraryItem } from './library.js';
import { esc as escapeHtml } from '../utils/html.js';
import { trState } from './trainingState.js';

/** End-of-round & Exam Mode comprehensive report with full question review and Library deep links. */
export function renderSummaryView(onRerender) {
  const lang = getLang();
  const summary = trState.lastSummary;
  const res = summary.results || [];
  const isExam = Boolean(summary.examMode);
  const correctCount = res.filter((r) => r.correct).length;
  const mistakes = res.filter((r) => !r.correct);
  const corrects = res.filter((r) => r.correct);
  const pct = res.length ? Math.round((correctCount / res.length) * 100) : 0;

  const html = `
    <section class="card" style="text-align:center;">
      <h2 class="section-title">${isExam ? t('training.examReportTitle') : t('training.roundSummaryTitle')}</h2>
      <div class="tabular" style="font-size:42px;font-weight:800;color:var(--primary);margin:8px 0;">${pct}%</div>
      <p class="text-muted tabular" style="margin:0 0 16px;">${t('training.scoreSub', { correct: correctCount, total: res.length, mistakes: mistakes.length })}</p>
      <div class="btn-row">
        <button class="btn btn-primary" style="flex:1;" id="btn-next-batch" type="button">${isExam ? t('training.newExamBtn') : t('training.newRoundBtn')}</button>
        <button class="btn btn-ghost" id="btn-back-setup" type="button">${t('training.changeModeBtn')}</button>
      </div>
    </section>

    ${mistakes.length > 0 ? `
      <section class="card">
        <h3 class="section-title" style="color:var(--error);">${t('training.mistakesTitle', { count: mistakes.length })}</h3>
        ${mistakes.map((m) => `
          <div class="detail-row" style="flex-direction:column;align-items:stretch;gap:6px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
              <div>
                <span style="color:var(--error);font-weight:700;margin-inline-end:6px;">✗</span>
                <bdi class="ltr" dir="ltr" style="font-weight:700;font-size:15px;">${escapeHtml(m.brandName)}</bdi>
              </div>
              ${(m.variantId || m.brandId) ? `
                <button class="btn btn-tonal btn-sm" data-open-lib="${escapeHtml(m.variantId || m.brandId)}" type="button">${t('training.openInLibBtn')}</button>
              ` : ''}
            </div>
            ${m.prompt ? `<div class="text-subtle" style="font-size:12px;">${escapeHtml(m.prompt)}${m.subject ? ` — <bdi class="ltr" dir="ltr">${escapeHtml(m.subject)}</bdi>` : ''}</div>` : ''}
            <div style="font-size:13px;color:var(--success);">${t('training.correctAnsPrefix')} <bdi class="ltr" dir="ltr" style="font-weight:700;">${escapeHtml(localizeQuizOption(m.answer, 'refrigerated', lang))}</bdi></div>
            ${m.given ? `<div style="font-size:13px;color:var(--error);">${t('training.yourAnsPrefix')} <bdi class="ltr" dir="ltr">${escapeHtml(localizeQuizOption(m.given, 'refrigerated', lang))}</bdi></div>` : `<div style="font-size:12px;color:var(--error);">${t('training.emptyAns')}</div>`}
            ${m.otherBrands && m.otherBrands.length > 0 ? `<div class="text-muted" style="font-size:12px;">${t('training.otherAltsPrefix')} <bdi class="ltr" dir="ltr">${escapeHtml(m.otherBrands.join(' · '))}</bdi></div>` : ''}
          </div>
        `).join('')}
      </section>
    ` : ''}

    ${corrects.length > 0 ? `
      <section class="card">
        <h3 class="section-title" style="color:var(--success);">${t('training.correctsTitle', { count: corrects.length })}</h3>
        ${corrects.map((c) => `
          <div class="detail-row" style="gap:10px;flex-wrap:wrap;">
            <div style="min-width:0;flex:1;">
              <div>
                <span style="color:var(--success);font-weight:700;margin-inline-end:6px;">✓</span>
                <bdi class="ltr" dir="ltr" style="font-weight:700;">${escapeHtml(c.brandName)}</bdi>
              </div>
              <div class="text-muted" style="font-size:13px;margin-top:2px;">${t('training.ansPrefix')} <bdi class="ltr" dir="ltr">${escapeHtml(localizeQuizOption(c.answer, 'refrigerated', lang))}</bdi></div>
            </div>
            ${(c.variantId || c.brandId) ? `
              <button class="btn btn-ghost btn-sm" data-open-lib="${escapeHtml(c.variantId || c.brandId)}" type="button">${t('training.libShortBtn')}</button>
            ` : ''}
          </div>
        `).join('')}
      </section>
    ` : ''}
  `;

  return {
    html,
    bind: () => {
      document.getElementById('btn-next-batch')?.addEventListener('click', async () => {
        const prev = trState.lastSummary;
        trState.lastSummary = null;
        const started = await startTrainingBatch({
          mode: prev.mode,
          category: prev.category,
          batchSize: trState.batchSize,
          hardMode: prev.hardMode,
          examMode: prev.examMode,
          classFilter: prev.classFilter ?? trState.classFilter,
          cosmeticBrand: prev.cosmeticBrand ?? trState.cosmeticBrandFilter,
          bookmarksOnly: prev.bookmarksOnly ?? trState.bookmarksOnly,
          lang: getLang()
        });
        if (started.ok) {
          trState.activeSession = started.session;
          trState.questionStartedAt = Date.now();
        }
        onRerender();
      });
      document.getElementById('btn-back-setup')?.addEventListener('click', () => {
        trState.lastSummary = null;
        onRerender();
      });
      document.querySelectorAll('[data-open-lib]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.getAttribute('data-open-lib') || '';
          navigateToLibraryItem(target);
        });
      });
    }
  };
}
