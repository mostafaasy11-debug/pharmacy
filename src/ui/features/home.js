// @ts-check
import { t } from '../i18n/i18n.js';

/**
 * Render Home dashboard or first-run onboarding.
 * @param {{ brandsCount: number, variantsCount: number, fridgeCount: number, dueToday: number, incompleteCount: number, hasSample: boolean, mistakesCount?: number, dueMistakesCount?: number, bookmarksCount?: number, streakDays?: number }} summary
 * @returns {string}
 */
export function renderHome(summary) {
  if (summary.variantsCount === 0) {
    return `
      <section class="card">
        <h2 class="section-title">${t('home.onboardingTitle')}</h2>
        <p class="text-muted" style="margin:0 0 16px;">${t('home.onboardingDesc')}</p>
        <button class="btn btn-primary btn-block" id="btn-load-sample" type="button">${t('home.loadSample')}</button>
      </section>

      <section class="card">
        <h2 class="section-title">${t('home.installGuideTitle')}</h2>
        <p class="text-muted" style="margin:0 0 8px;font-size:14px;">${t('home.installAndroid')}</p>
        <p class="text-muted" style="margin:0;font-size:14px;">${t('home.installIOS')}</p>
      </section>
    `;
  }

  return `
    <section class="card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;flex-wrap:wrap;">
        <div>
          <div class="text-muted" style="font-size:13px;">${t('home.dueToday')}</div>
          <div class="tabular" style="font-size:30px;line-height:38px;font-weight:700;">${summary.dueToday}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          ${(summary.streakDays || 0) > 0 ? `<span class="chip chip-sample" id="home-streak-badge">${t('home.streakBadge', { count: summary.streakDays })}</span>` : ''}
          ${summary.hasSample ? `<span class="chip chip-sample">${t('common.sampleBadge')}</span>` : ''}
        </div>
      </div>
      <div class="btn-row" style="flex-direction:column;gap:8px;">
        <button class="btn btn-primary btn-block" data-nav="training" type="button">${t('home.continueTraining')}</button>
        <button class="btn btn-tonal btn-block" id="btn-home-flashcards" type="button">${t('home.quickFlashcardsBtn')}</button>
      </div>
    </section>

    ${(summary.mistakesCount || 0) > 0 ? `
      <section class="card" id="home-mistakes-card" style="border-color:var(--error);">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
          <h2 class="section-title" style="margin:0;color:var(--error);">${t('home.mistakesCardTitle')}</h2>
          <span class="chip tabular" style="background:var(--error-soft);color:var(--error);">${summary.mistakesCount}</span>
        </div>
        <p class="text-muted" style="margin:0 0 12px;font-size:13px;">${t('home.mistakesCardSub', { total: summary.mistakesCount, due: summary.dueMistakesCount || 0 })}</p>
        <button class="btn btn-primary btn-block" id="btn-home-mistakes" type="button">${t('home.reviewMistakesBtn', { count: summary.mistakesCount })}</button>
      </section>
    ` : ''}

    <section class="stat-grid tabular" style="grid-template-columns:repeat(auto-fit,minmax(74px,1fr));">
      <div class="stat-tile"><div class="stat-val">${summary.brandsCount}</div><div class="stat-lbl">${t('home.brandsCount')}</div></div>
      <div class="stat-tile"><div class="stat-val">${summary.variantsCount}</div><div class="stat-lbl">${t('home.variantsCount')}</div></div>
      <div class="stat-tile"><div class="stat-val" style="color:var(--ice);">${summary.fridgeCount}</div><div class="stat-lbl">${t('home.fridgeCount')}</div></div>
      <div class="stat-tile"><div class="stat-val" style="color:var(--warn,#d97706);">${summary.bookmarksCount || 0}</div><div class="stat-lbl">${t('home.bookmarksCount')}</div></div>
    </section>

    <section class="card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <h2 class="section-title" style="margin:0;">${t('home.needsCompletion')}</h2>
        <span class="chip chip-missing tabular">${summary.incompleteCount}</span>
      </div>
      <p class="text-muted" style="margin:6px 0 0;font-size:14px;">${t('home.needsCompletionSub')}</p>
    </section>

    ${summary.hasSample ? `
      <section class="card" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <span class="text-muted" style="font-size:14px;">${t('home.usingSampleHint')}</span>
        <button class="btn btn-ghost btn-sm" id="btn-remove-sample" type="button">${t('home.removeSample')}</button>
      </section>
    ` : ''}

    <p class="text-subtle" style="font-size:12px;text-align:center;margin:8px 0 0;">${t('disclaimer')}</p>
  `;
}
