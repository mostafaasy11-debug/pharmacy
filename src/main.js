// @ts-check
import { initDatabase, isMemoryMode } from './data/db.js';
import { getDashboardSummary, loadSampleDataset, removeSampleDataset, getSetting, setSetting } from './data/repositories.js';
import { renderShell, showToast } from './ui/components/shell.js';
import { renderHome } from './ui/features/home.js';
import { renderLibraryView, cleanupLibraryResources } from './ui/features/library.js';
import { renderManageView } from './ui/features/manage.js';
import { renderTrainingView } from './ui/features/training.js';
import { launchQuickTraining } from './ui/features/trainingSetup.js';
import { cleanupTrainingObjectUrls } from './ui/features/trainingState.js';
import { renderStatsView } from './ui/features/stats.js';
import { rekeyVariantsIfNeeded, syncDrugsStoreIfNeeded, invalidateLibraryCache } from './services/databaseService.js';
import { seedHostedCatalogsIfNeeded } from './services/importService.js';
import { t, getLang, toggleLang, applyLangToDocument } from './ui/i18n/i18n.js';

const state = { route: 'home', theme: 'light', updateReady: false, waitingWorker: null, applyingUpdate: false, syncingCatalog: false };
let prevRenderedRoute = 'home';
let renderSeq = 0;

function readFastTheme() {
  try {
    const saved = localStorage.getItem('pt_theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {}
  return 'light';
}

function writeFastTheme(theme) {
  try { localStorage.setItem('pt_theme', theme); } catch {}
}

function dismissSplash() {
  const splash = document.getElementById('pt-splash');
  if (!splash || splash.dataset.dismissed) return;
  splash.dataset.dismissed = '1';
  splash.classList.add('is-hidden');
  setTimeout(() => {
    splash.remove();
    document.getElementById('pt-splash-style')?.remove();
  }, 200);
}

function setSyncingCatalog(active) {
  if (state.syncingCatalog === active) return;
  state.syncingCatalog = active;
  const slot = document.getElementById('pt-sync-slot');
  if (!slot) return;
  slot.innerHTML = active
    ? `<div class="banner banner-info" role="status"><span class="inline-spinner" aria-hidden="true"></span><span>${t('storage.syncingCatalog')}</span></div>`
    : '';
}

function getRouteFromHash() {
  const raw = (location.hash || '#home').replace(/^#/, '');
  const base = raw.split('?')[0].split('/')[0];
  return ['home', 'library', 'training', 'stats', 'more'].includes(base) ? base : 'home';
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0A1110' : '#0E7C72');
  writeFastTheme(theme);
}

function renderImmediateShell() {
  const root = document.getElementById('app');
  if (!root) return;
  const skel = `
    <div class="boot-skeleton" style="margin:0;padding:0;">
      <div class="skeleton-box" style="height:124px;margin-bottom:12px;"></div>
      <div class="skeleton-box" style="height:84px;margin-bottom:12px;"></div>
      <div class="skeleton-box" style="height:84px;"></div>
    </div>`;
  root.innerHTML = renderShell({
    route: state.route, contentHtml: skel, memoryMode: false, updateReady: state.updateReady, theme: state.theme, syncingCatalog: state.syncingCatalog
  });
  bindGlobalEvents();
  /** @type {any} */ (window).__markPharmTrainerBooted?.();
  dismissSplash();
}

async function render() {
  const root = document.getElementById('app');
  if (!root) return;
  const seq = ++renderSeq;
  if (prevRenderedRoute === 'library' && state.route !== 'library') cleanupLibraryResources();
  if (prevRenderedRoute === 'training' && state.route !== 'training') cleanupTrainingObjectUrls();
  prevRenderedRoute = state.route;

  try {
    let contentHtml = '';
    let bindView = null;

    if (state.route === 'home') {
      contentHtml = renderHome(await getDashboardSummary());
    } else if (state.route === 'library') {
      const view = await renderLibraryView(() => render());
      contentHtml = view.html;
      bindView = view.bind;
    } else if (state.route === 'training') {
      const view = await renderTrainingView(() => render());
      contentHtml = view.html;
      bindView = view.bind;
    } else if (state.route === 'stats') {
      const view = await renderStatsView();
      contentHtml = view.html;
      bindView = view.bind;
    } else if (state.route === 'more') {
      const view = await renderManageView(() => render());
      contentHtml = view.html;
      bindView = view.bind;
    } else {
      contentHtml = `<section class="card"><h2 class="section-title">${t(`nav.${state.route}`)}</h2><p class="text-muted" style="margin:0;">${t('common.comingSoonPhase')}</p></section>`;
    }

    if (seq !== renderSeq) return;

    root.innerHTML = renderShell({
      route: state.route, contentHtml, memoryMode: isMemoryMode(), updateReady: state.updateReady, theme: state.theme, syncingCatalog: state.syncingCatalog
    });

    bindGlobalEvents();
    if (bindView) bindView();
    /** @type {any} */ (window).__markPharmTrainerBooted?.();
    dismissSplash();
  } catch (err) {
    if (seq !== renderSeq) return;
    /** @type {any} */ (window).__markPharmTrainerBooted?.();
    dismissSplash();
    root.innerHTML = `<main class="page-shell"><section class="card"><h2 class="section-title">${t('common.errorTitle')}</h2><button class="btn btn-primary" id="btn-recover" type="button">${t('common.errorRecover')}</button></section></main>`;
    document.getElementById('btn-recover')?.addEventListener('click', () => render());
  }
}

function bindGlobalEvents() {
  document.querySelectorAll('[data-route],[data-nav]').forEach((el) => {
    el.addEventListener('click', () => {
      location.hash = '#' + (el.getAttribute('data-route') || el.getAttribute('data-nav') || 'home');
    });
  });
  document.getElementById('btn-home-mistakes')?.addEventListener('click', () => {
    launchQuickTraining({ mode: 'mistakes' }, () => render());
  });
  document.getElementById('btn-home-flashcards')?.addEventListener('click', () => {
    launchQuickTraining({ mode: 'flashcards' }, () => render());
  });
  document.getElementById('lang-toggle')?.addEventListener('click', () => {
    toggleLang();
    render();
  });
  document.getElementById('theme-toggle')?.addEventListener('click', async () => {
    const next = state.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    await setSetting('theme', next);
    render();
  });
  document.getElementById('btn-load-sample')?.addEventListener('click', async () => {
    await loadSampleDataset();
    showToast(t('common.sampleLoaded'));
    render();
  });
  document.getElementById('btn-remove-sample')?.addEventListener('click', async () => {
    await removeSampleDataset();
    showToast(t('common.sampleRemoved'));
    render();
  });
  document.getElementById('apply-update')?.addEventListener('click', () => {
    state.applyingUpdate = true;
    state.waitingWorker?.postMessage({ type: 'SKIP_WAITING' });
  });
}

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    if (reg.waiting) { state.updateReady = true; state.waitingWorker = reg.waiting; render(); }
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      if (!nw) return;
      nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) {
          state.updateReady = true; state.waitingWorker = nw; render();
        }
      });
    });
  }).catch(() => {});
  // Reload only when the user asked for the update, so a running quiz or a first install is never interrupted.
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (state.applyingUpdate) location.reload(); });
}

function isMidInteractiveSession() {
  return Boolean(
    document.querySelector('[data-mcq-opt]') ||
    document.getElementById('quiz-feedback-card') ||
    document.getElementById('flashcard-surface')
  );
}

async function runBackgroundCatalogSync() {
  try {
    const res = await seedHostedCatalogsIfNeeded({
      onSyncStart: () => setSyncingCatalog(true)
    });
    const rekey = await rekeyVariantsIfNeeded().catch(() => ({ changed: 0 }));
    const drugsMirrorVer = Number(await getSetting('drugsMirrorSyncedVer', 0)) || 0;
    if (res?.seeded || rekey.changed > 0 || drugsMirrorVer < 2) {
      invalidateLibraryCache();
      await syncDrugsStoreIfNeeded().catch(() => {});
      await setSetting('drugsMirrorSyncedVer', 2).catch(() => {});
    }
    setSyncingCatalog(false);
    if ((res?.seeded || rekey.changed > 0) && !isMidInteractiveSession()) {
      await render();
    }
  } catch {
    setSyncingCatalog(false);
  }
}

async function boot() {
  applyLangToDocument(getLang());
  applyTheme(readFastTheme());
  state.route = getRouteFromHash();
  window.addEventListener('hashchange', () => { state.route = getRouteFromHash(); render(); });
  // Paint the interactive app shell immediately (zero IndexedDB or network wait)
  renderImmediateShell();
  registerSW();

  await initDatabase();
  const savedTheme = await getSetting('theme', state.theme);
  if (savedTheme && savedTheme !== state.theme) applyTheme(savedTheme);

  // Render active route immediately from local IndexedDB
  await render();

  // Seed/update hosted catalogs & run maintenance non-blocking in the background
  runBackgroundCatalogSync();
}

boot();
