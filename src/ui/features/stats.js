// @ts-check
import { getAll } from '../../data/db.js';
import { computeProgressStats } from '../../domain/stats.js';
import { getModeLabel } from '../../domain/quiz.js';
import { launchQuickTraining } from './trainingSetup.js';
import { t, getLang } from '../i18n/i18n.js';
import { esc as escapeHtml } from '../utils/html.js';

const FACET_KEY_MAP = {
  ingredient: 'stats.facets.ingredient',
  visual: 'stats.facets.visual',
  audio: 'stats.facets.audio',
  indication: 'stats.facets.indication',
  'reverse-indication': 'stats.facets.reverseIndication',
  equivalents: 'stats.facets.equivalents',
  alternatives: 'stats.facets.alternatives',
  class: 'stats.facets.class',
  lasa: 'stats.facets.lasa',
  refrigeration: 'stats.facets.refrigeration',
  flashcard: 'stats.facets.flashcard',
  other: 'stats.facets.other'
};

export async function renderStatsView() {
  const lang = getLang();
  const [attempts, cards, variants, classes, indications, mistakes, sessions] = await Promise.all([
    getAll('attempts'),
    getAll('cards'),
    getAll('variants'),
    getAll('drugClasses'),
    getAll('indications'),
    getAll('mistakes'),
    getAll('sessions')
  ]);

  const st = computeProgressStats({ attempts, cards, variants, classes, indications, mistakes, sessions, now: Date.now() });
  const hasVariants = variants.some((v) => !v.deletedAt);

  if (st.totalAttempts === 0 && !hasVariants) {
    return {
      html: `
        <section class="card" style="text-align:center;padding:28px 16px;">
          <h2 class="section-title">${t('stats.emptyTitle')}</h2>
          <p class="text-muted" style="margin:0 0 16px;">${t('stats.emptyDesc')}</p>
          <button class="btn btn-primary" data-nav="training" type="button">${t('stats.startNowBtn')}</button>
        </section>
      `,
      bind: () => {}
    };
  }

  const maxDay = Math.max(1, ...st.trend7d.map((d) => d.total));

  const html = `
    <section class="stat-grid tabular" style="grid-template-columns:repeat(auto-fit,minmax(84px,1fr));">
      <div class="stat-tile"><div class="stat-val" style="color:var(--primary);">${st.accuracy}%</div><div class="stat-lbl">${t('stats.overallAccuracy')}</div></div>
      <div class="stat-tile"><div class="stat-val">${st.streakDays}</div><div class="stat-lbl">${t('stats.streakDays')}</div></div>
      <div class="stat-tile"><div class="stat-val" style="color:var(--ice);">${st.dueToday}</div><div class="stat-lbl">${t('stats.dueToday')}</div></div>
      <div class="stat-tile"><div class="stat-val" style="color:var(--error);">${st.mistakesCount}</div><div class="stat-lbl">${t('stats.mistakesCountTile')}</div></div>
      <div class="stat-tile"><div class="stat-val" style="color:var(--warn,#d97706);">${st.bookmarksCount}</div><div class="stat-lbl">${t('stats.bookmarksCountTile')}</div></div>
    </section>

    ${st.mistakesCount > 0 ? `
      <div style="margin-bottom:12px;">
        <button class="btn btn-primary btn-block" id="btn-stats-mistakes" type="button">${t('stats.reviewMistakesCta', { count: st.mistakesCount })}</button>
      </div>
    ` : ''}

    ${st.totalAttempts === 0 ? `
      <div class="banner banner-info" style="margin-bottom:12px;">${t('stats.noAttemptsBanner')}</div>
    ` : ''}

    ${st.weakestCategories.length > 0 ? `
      <section class="card" id="stats-weakest-card" style="border-color:var(--warn,#d97706);">
        <h2 class="section-title" style="margin-bottom:4px;">${t('stats.weakest3Title')}</h2>
        <p class="text-subtle" style="margin:0 0 8px;font-size:12px;">${t('stats.weakest3Sub')}</p>
        ${st.weakestCategories.map((w) => `
          <div class="weak-cat-row">
            <div style="min-width:0;flex:1;">
              <div class="ltr" dir="ltr" style="font-weight:700;font-size:14px;">${escapeHtml(w.category)}</div>
              <div class="text-subtle tabular" style="font-size:12px;">${w.masteryPct}% · ${t('stats.catDrugsCount', { practiced: w.practicedBrands, total: w.totalBrands, items: w.itemCount })}</div>
            </div>
            <button class="btn btn-primary btn-sm" data-focus-cat="${escapeHtml(w.category)}" type="button">${t('stats.startFocusedBtn')}</button>
          </div>
        `).join('')}
      </section>
    ` : ''}

    <section class="card" id="stats-mastery-12">
      <h2 class="section-title" style="margin-bottom:4px;">${t('stats.mastery12Title')}</h2>
      <p class="text-subtle" style="margin:0 0 12px;font-size:12px;">${t('stats.mastery12Sub')}</p>
      ${st.byBroadCategory.map((c) => `
        <div class="bar-row">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:13px;margin-bottom:4px;">
            <span class="ltr" dir="ltr">${escapeHtml(c.category)}</span>
            <b class="tabular">${c.itemCount > 0 ? `${c.masteryPct}% (${c.practicedBrands}/${c.totalBrands})` : t('stats.catEmpty')}</b>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${c.masteryPct}%;"></div></div>
        </div>
      `).join('')}
    </section>

    ${st.totalAttempts > 0 ? `
      <section class="card">
        <h2 class="section-title">${t('stats.last7Days', { count: st.totalAttempts })}</h2>
        <div class="trend-chart tabular">
          ${st.trend7d.map((d) => `
            <div class="trend-col">
              <div class="trend-bar-bg">
                <div class="trend-bar-fill" style="height:${Math.round((d.total / maxDay) * 100)}%;"></div>
              </div>
              <div class="trend-val">${d.total}</div>
              <div class="trend-lbl">${d.day}</div>
            </div>
          `).join('')}
        </div>
      </section>

      <section class="card">
        <h2 class="section-title">${t('stats.byModeTitle')}</h2>
        ${st.byFacet.map((f) => `
          <div class="bar-row">
            <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px;">
              <span>${escapeHtml(FACET_KEY_MAP[f.facet] ? t(FACET_KEY_MAP[f.facet]) : f.facet)}</span>
              <b class="tabular">${f.accuracy}% (${f.correct}/${f.total})</b>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${f.accuracy}%;"></div></div>
          </div>
        `).join('')}
      </section>

      <section class="card">
        <h2 class="section-title">${t('stats.byClassTitle')}</h2>
        ${st.byClass.slice(0, 10).map((c) => {
          const isUnclassified = c.label === 'بدون تصنيف';
          const label = isUnclassified ? t('stats.unclassified') : c.label;
          return `
          <div class="bar-row">
            <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px;">
              <span class="${isUnclassified ? '' : 'ltr'}"${isUnclassified ? '' : ' dir="ltr"'}>${escapeHtml(label)}</span>
              <b class="tabular">${c.accuracy}% (${c.correct}/${c.total})</b>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${c.accuracy}%;"></div></div>
          </div>
        `;
        }).join('')}
      </section>
    ` : ''}

    ${st.repeatedMistakes.length > 0 ? `
      <section class="card">
        <h2 class="section-title">${t('stats.topMistakesTitle')}</h2>
        ${st.repeatedMistakes.map((m) => `
          <div class="detail-row">
            <bdi class="ltr" dir="ltr" style="font-weight:700;">${escapeHtml(m.brandName)}</bdi>
            <span class="chip" style="background:var(--error-soft);color:var(--error);">${t('stats.mistakesCount', { count: m.count })}</span>
          </div>
        `).join('')}
      </section>
    ` : ''}

    ${st.recentSessions.length > 0 ? `
      <section class="card">
        <h2 class="section-title">${t('stats.recentSessionsTitle')}</h2>
        ${st.recentSessions.map((s) => `
          <div class="detail-row tabular">
            <div>
              <div style="font-weight:600;font-size:14px;">${escapeHtml(getModeLabel(s.mode, lang))}</div>
              <div class="text-subtle" style="font-size:12px;">${new Date(s.ts).toLocaleDateString(lang === 'en' ? 'en-US' : 'ar-EG')}</div>
            </div>
            <b style="color:var(--primary);">${s.accuracy}% (${s.correct}/${s.total})</b>
          </div>
        `).join('')}
      </section>
    ` : ''}
  `;

  return {
    html,
    bind: () => {
      document.getElementById('btn-stats-mistakes')?.addEventListener('click', () => {
        launchQuickTraining({ mode: 'mistakes' });
      });
      document.querySelectorAll('[data-focus-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cat = btn.getAttribute('data-focus-cat') || '';
          if (cat) launchQuickTraining({ mode: 'mixed', classFilter: cat });
        });
      });
    }
  };
}
