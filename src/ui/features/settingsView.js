// @ts-check
import { getSetting, setSetting } from '../../data/repositories.js';
import { getAiConfig, saveAiConfig, clearAiApiKey, testAiConnection, protectApiKey, unlockApiKey, lockApiKey, removeApiKeyProtection } from '../../services/ai/aiService.js';
import { getImageAuditStats, getBatchAuditState, runBatchImageAudit, pauseBatchImageAudit, resumeBatchImageAudit, stopBatchImageAudit } from '../../services/ai/imageAuditorService.js';
import { clearAllAppData, getEnrichedLibrary, exportFlaggedImagesReport, invalidateLibraryCache } from '../../services/databaseService.js';
import { seedHostedCatalogsIfNeeded } from '../../services/importService.js';
import { exportBackupZip } from '../../services/backupService.js';
import { exportProgressJson } from '../../services/progressBackupService.js';
import { getAll } from '../../data/db.js';
import { getStudyDisclaimer } from '../../domain/grounding.js';
import { needsImageFix } from '../../domain/search.js';
import { APP_VERSION } from '../../version.js';
import { t, getLang, setLang } from '../i18n/i18n.js';
import { openSheet } from '../components/sheet.js';
import { openImageFlagSheet } from '../components/imageFlagSheet.js';
import { showToast } from '../components/shell.js';
import { esc as escapeHtml } from '../utils/html.js';
import { navigateToImagesToFix } from './library.js';

const setState = { showKey: false, testing: false, testResult: '', auditBatchSize: 25 };

function triggerDownloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function renderSettingsSection(onRerender) {
  const lang = getLang();
  const [cfg, stats, { items }, hideSuspectImages] = await Promise.all([
    getAiConfig(),
    getImageAuditStats(),
    getEnrichedLibrary(),
    getSetting('hideSuspectImages', true)
  ]);
  const batch = getBatchAuditState();
  const fixItems = items.filter((it) => needsImageFix(it));
  const fixPreview = fixItems.slice(0, 10);
  const fixItemMap = new Map(fixItems.map((it) => [it.id, it]));
  const batchPct = batch.total > 0 ? Math.round((batch.processed / batch.total) * 100) : 0;

  let storageInfo = t('settings.storageUnavailable');
  if (navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      const usedMb = ((est.usage || 0) / (1024 * 1024)).toFixed(2);
      const quotaMb = ((est.quota || 0) / (1024 * 1024)).toFixed(0);
      storageInfo = t('settings.storageUsedOf', { used: usedMb, quota: quotaMb });
    } catch {}
  }

  const html = `
    <section class="card" id="language-settings-card">
      <h2 class="section-title">${t('settings.langCardTitle')}</h2>
      <p class="text-muted" style="margin:0 0 12px;font-size:13px;">${t('settings.langCardDesc')}</p>
      <div class="seg-tabs">
        <button class="seg-btn ${lang === 'ar' ? 'active' : ''}" data-set-lang="ar" type="button">عربي (RTL)</button>
        <button class="seg-btn ${lang === 'en' ? 'active' : ''}" data-set-lang="en" type="button">English (LTR)</button>
      </div>
    </section>

    <section class="card">
      <h2 class="section-title">${t('settings.aiTitle')}</h2>
      <form id="ai-settings-form" class="form-stack">
        <label class="toggle-row">
          <input type="checkbox" name="enabled" ${cfg.enabled ? 'checked' : ''} />
          <span>${t('settings.enableAi')}</span>
        </label>

        ${cfg.hasEncryptedKey ? `
          <div class="field">
            <span>${t('settings.apiKeyLabel')}</span>
            <div class="banner banner-info" style="font-size:13px;">
              ${cfg.locked ? t('settings.keyProtectedLocked') : t('settings.keyProtectedUnlocked')}
            </div>
            ${cfg.locked ? `
              <div class="search-bar">
                <input class="input ltr" dir="ltr" id="key-pass" type="password" autocomplete="off" placeholder="${escapeHtml(t('settings.passphrasePlaceholder'))}" />
                <button class="btn btn-tonal btn-sm" id="btn-unlock-key" type="button">${t('settings.unlockBtn')}</button>
              </div>
            ` : `
              <div class="btn-row">
                <button class="btn btn-tonal btn-sm" id="btn-lock-key" type="button">${t('settings.lockNowBtn')}</button>
                <button class="btn btn-ghost btn-sm" id="btn-unprotect-key" type="button">${t('settings.removeProtectionBtn')}</button>
              </div>
            `}
          </div>
        ` : `
          <label class="field">
            <span>${t('settings.apiKeyLabel')}</span>
            <div class="search-bar">
              <input class="input ltr" dir="ltr" name="apiKey" type="${setState.showKey ? 'text' : 'password'}" value="${escapeHtml(cfg.apiKey)}" placeholder="AIza..." autocomplete="off" />
              <button class="btn btn-ghost btn-sm" id="btn-toggle-key" type="button">${setState.showKey ? t('settings.hideBtn') : t('settings.showBtn')}</button>
            </div>
          </label>
          ${cfg.apiKey ? `
            <div class="field">
              <span style="font-size:13px;">${t('settings.protectOptionalLabel')}</span>
              <div class="search-bar">
                <input class="input ltr" dir="ltr" id="key-pass" type="password" autocomplete="new-password" placeholder="${escapeHtml(t('settings.passphraseMinPlaceholder'))}" />
                <button class="btn btn-tonal btn-sm" id="btn-protect-key" type="button">${t('settings.protectBtn')}</button>
              </div>
              <small class="text-subtle">${t('settings.protectHint')}</small>
            </div>
          ` : ''}
        `}

        <div class="banner banner-warn" style="font-size:12px;">
          ${t('settings.localKeyWarn')}
        </div>

        <label class="field">
          <span>${t('settings.modelIdLabel')}</span>
          <input class="input ltr" dir="ltr" name="model" value="${escapeHtml(cfg.model)}" placeholder="gemini-2.5-flash" />
        </label>

        <label class="toggle-row">
          <input type="checkbox" name="trainingCheckEnabled" ${cfg.trainingCheckEnabled ? 'checked' : ''} />
          <span>${t('settings.enableTrainingCheck')}</span>
        </label>

        <div class="btn-row">
          <button class="btn btn-primary" style="flex:1;" type="submit">${t('settings.saveSettingsBtn')}</button>
          <button class="btn btn-tonal" id="btn-test-ai" type="button" ${setState.testing ? 'disabled' : ''}>${setState.testing ? t('settings.testingBtn') : t('settings.testConnBtn')}</button>
        </div>

        ${cfg.apiKey || cfg.hasEncryptedKey ? `<button class="btn btn-ghost btn-sm" id="btn-clear-key" type="button" style="color:var(--error);">${t('settings.clearKeyBtn')}</button>` : ''}
        ${setState.testResult ? `<div class="banner banner-info" style="font-size:13px;">${escapeHtml(setState.testResult)}</div>` : ''}
      </form>
    </section>

    <section class="card" id="image-quality-card">
      <h2 class="section-title">${t('settings.auditorTitle')}</h2>
      <div class="chips" id="audit-stats-pills" style="margin-bottom:12px;">
        <span class="chip">${t('settings.statTotalWithImg', { count: stats.totalWithImages })}</span>
        <span class="chip">${t('settings.statUnchecked', { count: stats.uncheckedCount })}</span>
        <span class="chip img-status-badge--verified">${t('settings.statVerified', { count: stats.verifiedCount })}</span>
        <span class="chip img-status-badge--suspect">${t('settings.statSuspect', { count: stats.suspectCount })}</span>
        <span class="chip img-status-badge--flagged">${t('settings.statFlagged', { count: stats.flaggedCount })}</span>
      </div>

      <label class="toggle-row" style="margin-bottom:12px;">
        <input type="checkbox" id="chk-hide-suspect-images" ${hideSuspectImages ? 'checked' : ''} />
        <span>${t('settings.hideSuspectToggle')}</span>
      </label>

      <div class="form-stack" style="margin-bottom:14px;">
        <div class="row gap-2" style="align-items:center;flex-wrap:wrap;">
          <label class="field" style="margin:0;min-width:130px;">
            <span class="text-xs">${t('settings.batchSizeLabel')}</span>
            <select class="input" id="sel-audit-batch-size" ${batch.running ? 'disabled' : ''}>
              <option value="25" ${setState.auditBatchSize === 25 ? 'selected' : ''}>${t('settings.img25')}</option>
              <option value="50" ${setState.auditBatchSize === 50 ? 'selected' : ''}>${t('settings.img50')}</option>
            </select>
          </label>
          <button class="btn btn-primary" id="btn-start-batch-audit" type="button" style="flex:1;align-self:flex-end;" ${batch.running ? 'disabled' : ''}>
            ${t('settings.startBatchBtn')}
          </button>
        </div>

        <div id="batch-audit-controls" class="btn-row" style="display:${batch.running ? 'flex' : 'none'};">
          <button class="btn btn-tonal btn-sm" id="btn-pause-batch-audit" type="button" style="display:${batch.paused ? 'none' : 'inline-flex'};">${t('settings.pauseBtn')}</button>
          <button class="btn btn-tonal btn-sm" id="btn-resume-batch-audit" type="button" style="display:${batch.paused ? 'inline-flex' : 'none'};">${t('settings.resumeBtn')}</button>
          <button class="btn btn-ghost btn-sm" id="btn-stop-batch-audit" type="button" style="color:var(--error);">${t('settings.stopBtn')}</button>
        </div>

        <div id="batch-audit-progress-wrap" style="display:${batch.running || batch.processed > 0 || batch.message ? 'block' : 'none'};">
          <div class="bar-track"><div class="bar-fill" id="batch-audit-fill" style="width:${batchPct}%;"></div></div>
          <div id="batch-audit-status" class="text-xs text-muted" style="margin-top:6px;">${escapeHtml(batch.message || '')}</div>
        </div>
      </div>

      <div style="border-top:1px solid var(--border);padding-top:12px;">
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;">
          <b class="text-sm">${t('settings.imagesToFixTitle', { count: fixItems.length })}</b>
          ${fixItems.length > 0 ? `<button class="btn btn-ghost btn-sm" id="btn-open-images-to-fix" type="button">${t('settings.viewAllInLibBtn')}</button>` : ''}
        </div>
        ${fixItems.length === 0 ? `
          <div class="text-xs text-muted" id="settings-fix-list">${t('settings.noImagesToFix')}</div>
        ` : `
          <div id="settings-fix-list" class="stack gap-2" style="margin-bottom:10px;">
            ${fixPreview.map((it) => `
              <div class="detail-row" style="gap:8px;align-items:center;padding:8px;border:1px solid var(--border);border-radius:var(--r-ctrl);">
                <div style="min-width:0;flex:1;">
                  <div class="ltr" dir="ltr" style="font-weight:700;font-size:13px;">${escapeHtml(it.brandName)}${it.strength ? ` · ${escapeHtml(it.strength)}` : ''}</div>
                  <div class="text-xs" style="margin-top:2px;">
                    ${it.imageStatus === 'flagged'
                      ? `<span class="img-status-badge img-status-badge--flagged">${t('settings.flaggedBadge')}</span>${it.flagReason ? ` <span class="text-muted">${escapeHtml(it.flagReason)}</span>` : ''}`
                      : `<span class="img-status-badge img-status-badge--suspect">${t('settings.suspectBadge')}</span>${it.aiReason ? ` <span class="text-muted">${escapeHtml(it.aiReason)}</span>` : ''}`}
                  </div>
                </div>
                <button class="btn btn-outline btn-sm" type="button" data-fix-variant-id="${escapeHtml(it.id)}">${t('settings.fixBtn')}</button>
              </div>
            `).join('')}
          </div>
        `}
        <div class="btn-row" style="margin-top:10px;">
          <button class="btn btn-tonal btn-sm" id="btn-export-flagged-json" type="button" style="flex:1;">${t('settings.exportJsonBtn')}</button>
          <button class="btn btn-ghost btn-sm" id="btn-export-flagged-txt" type="button" style="flex:1;">${t('settings.exportTxtBtn')}</button>
        </div>
      </div>
    </section>

    <section class="card">
      <h2 class="section-title">${t('settings.storageTitle')}</h2>
      <div class="detail-row"><span>${t('settings.localStorageRow')}</span><b class="tabular ltr" dir="ltr">${storageInfo}</b></div>
      <button class="btn btn-tonal btn-block" id="btn-sync-hosted-catalog" type="button" style="margin-top:10px;">${t('settings.syncHostedCatalogBtn')}</button>
      <button class="btn btn-tonal btn-block" id="btn-settings-export-progress" type="button" style="margin-top:8px;">${t('settings.exportProgressBtn')}</button>
      <button class="btn btn-ghost btn-block" id="btn-export-log" type="button" style="margin-top:8px;">${t('settings.exportLogBtn')}</button>
    </section>

    <section class="card" style="border-color:var(--error);">
      <h2 class="section-title" style="color:var(--error);">${t('settings.resetTitle')}</h2>
      <p class="text-muted" style="margin:0 0 12px;font-size:14px;">${t('settings.resetDesc')}</p>
      <button class="btn btn-danger btn-block" id="btn-clear-data" type="button">${t('settings.clearDataBtn')}</button>
    </section>

    <section class="card">
      <h2 class="section-title">${t('settings.aboutTitle')}</h2>
      <p class="text-muted" style="margin:0 0 8px;font-size:14px;">${t('settings.aboutVersion', { app: `<b>${t('appName')} (PharmTrainer)</b>`, version: escapeHtml(APP_VERSION) })}</p>
      <p class="text-subtle" style="margin:0;font-size:13px;">${getStudyDisclaimer(lang)}</p>
    </section>
  `;

  return {
    html,
    bind: () => {
      document.querySelectorAll('[data-set-lang]').forEach((btn) => {
        btn.addEventListener('click', () => {
          setLang(btn.getAttribute('data-set-lang') || 'ar');
          onRerender();
        });
      });

      document.getElementById('btn-toggle-key')?.addEventListener('click', () => {
        setState.showKey = !setState.showKey;
        onRerender();
      });
      document.getElementById('ai-settings-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(/** @type {HTMLFormElement} */ (e.target));
        const keyField = fd.get('apiKey');
        await saveAiConfig({
          enabled: fd.get('enabled') === 'on',
          ...(keyField !== null ? { apiKey: String(keyField).trim() } : {}),
          model: String(fd.get('model') || 'gemini-2.5-flash').trim(),
          trainingCheckEnabled: fd.get('trainingCheckEnabled') === 'on'
        });
        showToast(t('settings.savedAiToast'));
        onRerender();
      });
      const passVal = () => /** @type {HTMLInputElement | null} */ (document.getElementById('key-pass'))?.value || '';
      document.getElementById('btn-protect-key')?.addEventListener('click', async () => {
        const res = await protectApiKey(passVal());
        showToast(res.ok ? t('settings.encryptedToast') : res.error);
        onRerender();
      });
      document.getElementById('btn-unlock-key')?.addEventListener('click', async () => {
        const res = await unlockApiKey(passVal());
        showToast(res.ok ? t('settings.unlockedToast') : res.error);
        onRerender();
      });
      document.getElementById('btn-lock-key')?.addEventListener('click', () => {
        lockApiKey();
        showToast(t('settings.lockedToast'));
        onRerender();
      });
      document.getElementById('btn-unprotect-key')?.addEventListener('click', async () => {
        const res = await removeApiKeyProtection();
        showToast(res.ok ? t('settings.unprotectedToast') : res.error);
        onRerender();
      });
      document.getElementById('btn-clear-key')?.addEventListener('click', async () => {
        await clearAiApiKey();
        showToast(t('settings.clearedKeyToast'));
        onRerender();
      });
      document.getElementById('btn-test-ai')?.addEventListener('click', async () => {
        const form = /** @type {HTMLFormElement} */ (document.getElementById('ai-settings-form'));
        const fd = new FormData(form);
        setState.testing = true;
        setState.testResult = '';
        onRerender();
        const typedKey = fd.get('apiKey');
        const res = await testAiConnection({
          apiKey: typedKey !== null ? String(typedKey).trim() : cfg.apiKey,
          model: String(fd.get('model') || '').trim()
        });
        setState.testing = false;
        setState.testResult = res.ok ? t('settings.connSuccess') : res.error;
        onRerender();
      });

      document.getElementById('chk-hide-suspect-images')?.addEventListener('change', async (e) => {
        const checked = /** @type {HTMLInputElement} */ (e.target).checked;
        await setSetting('hideSuspectImages', checked);
        showToast(checked ? t('settings.hideSuspectOnToast') : t('settings.hideSuspectOffToast'));
      });

      document.getElementById('sel-audit-batch-size')?.addEventListener('change', (e) => {
        setState.auditBatchSize = Number(/** @type {HTMLSelectElement} */ (e.target).value) || 25;
      });

      const syncAuditDom = (s) => {
        const startBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-start-batch-audit'));
        const sizeSel = /** @type {HTMLSelectElement | null} */ (document.getElementById('sel-audit-batch-size'));
        const ctrls = document.getElementById('batch-audit-controls');
        const pauseBtn = document.getElementById('btn-pause-batch-audit');
        const resumeBtn = document.getElementById('btn-resume-batch-audit');
        const progWrap = document.getElementById('batch-audit-progress-wrap');
        const fill = document.getElementById('batch-audit-fill');
        const statusEl = document.getElementById('batch-audit-status');
        if (startBtn) startBtn.disabled = Boolean(s.running);
        if (sizeSel) sizeSel.disabled = Boolean(s.running);
        if (ctrls) ctrls.style.display = s.running ? 'flex' : 'none';
        if (pauseBtn) pauseBtn.style.display = s.paused ? 'none' : 'inline-flex';
        if (resumeBtn) resumeBtn.style.display = s.paused ? 'inline-flex' : 'none';
        if (progWrap) progWrap.style.display = s.running || s.processed > 0 || s.message ? 'block' : 'none';
        if (fill) fill.style.width = `${s.total > 0 ? Math.round((s.processed / s.total) * 100) : 0}%`;
        if (statusEl) statusEl.textContent = s.message || '';
      };

      document.getElementById('btn-start-batch-audit')?.addEventListener('click', async () => {
        const sizeEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('sel-audit-batch-size'));
        const batchSize = Number(sizeEl?.value || setState.auditBatchSize) || 25;
        const res = await runBatchImageAudit({
          batchSize,
          onProgress: (s) => syncAuditDom(s)
        });
        if (!res.ok) {
          showToast(res.message || res.error || t('settings.batchFailToast'), { type: 'err' });
        } else if (res.empty) {
          showToast(t('settings.allAuditedToast'), { type: 'ok' });
        } else {
          showToast(t('settings.batchDoneToast', { processed: res.processed, suspect: res.suspect }), { type: res.suspect > 0 ? 'warn' : 'ok' });
        }
        onRerender();
      });

      document.getElementById('btn-pause-batch-audit')?.addEventListener('click', () => {
        syncAuditDom(pauseBatchImageAudit());
      });
      document.getElementById('btn-resume-batch-audit')?.addEventListener('click', () => {
        syncAuditDom(resumeBatchImageAudit());
      });
      document.getElementById('btn-stop-batch-audit')?.addEventListener('click', () => {
        syncAuditDom(stopBatchImageAudit());
      });

      document.getElementById('btn-open-images-to-fix')?.addEventListener('click', () => {
        navigateToImagesToFix();
      });

      document.querySelectorAll('[data-fix-variant-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-fix-variant-id') || '';
          const found = fixItemMap.get(id);
          if (found) openImageFlagSheet(found, { onUpdated: () => onRerender() });
        });
      });

      document.getElementById('btn-export-flagged-json')?.addEventListener('click', async () => {
        const rep = await exportFlaggedImagesReport('json');
        triggerDownloadBlob(new Blob([rep.content], { type: rep.mimeType }), rep.filename);
        showToast(t('settings.exportedJsonToast', { count: rep.count }));
      });

      document.getElementById('btn-export-flagged-txt')?.addEventListener('click', async () => {
        const rep = await exportFlaggedImagesReport('txt');
        triggerDownloadBlob(new Blob([rep.content], { type: rep.mimeType }), rep.filename);
        showToast(t('settings.exportedTxtToast', { count: rep.count }));
      });

      document.getElementById('btn-sync-hosted-catalog')?.addEventListener('click', async (ev) => {
        const btn = /** @type {HTMLButtonElement} */ (ev.currentTarget);
        btn.disabled = true;
        btn.textContent = t('settings.syncingHostedCatalogBtn');
        try {
          const res = await seedHostedCatalogsIfNeeded({ force: true });
          invalidateLibraryCache();
          if (!res.sources || res.sources.length === 0) {
            showToast(t('settings.hostedCatalogNotFoundToast'), { type: 'warn' });
          } else {
            showToast(t('settings.hostedCatalogSyncedToast', { added: res.added || 0, enriched: res.enriched || 0 }), { type: 'ok' });
          }
          onRerender();
        } finally {
          btn.disabled = false;
          btn.textContent = t('settings.syncHostedCatalogBtn');
        }
      });

      document.getElementById('btn-settings-export-progress')?.addEventListener('click', async () => {
        const res = await exportProgressJson();
        if (!res.ok) return;
        triggerDownloadBlob(new Blob([res.json], { type: 'application/json;charset=utf-8' }), res.filename);
        showToast(t('backup.progressExportedToast'));
      });

      document.getElementById('btn-export-log')?.addEventListener('click', async () => {
        const logs = await getAll('auditLog');
        const blob = new Blob([JSON.stringify(logs, null, 2)], { type: 'application/json' });
        triggerDownloadBlob(blob, 'PharmTrainer_Diagnostics.json');
        showToast(t('settings.exportedLogToast'));
      });
      document.getElementById('btn-clear-data')?.addEventListener('click', () => {
        const modalHtml = `
          <div class="form-stack">
            <div class="banner banner-warn" style="font-size:13px;">
              ${t('settings.confirmClearWarn')}
            </div>
            <button class="btn btn-tonal btn-block" id="btn-backup-before-clear" type="button">${t('settings.backupFirstBtn')}</button>
            <button class="btn btn-tonal btn-block" id="btn-progress-before-clear" type="button">${t('settings.backupProgressBeforeClearBtn')}</button>
            <button class="btn btn-danger btn-block" id="btn-confirm-clear-data" type="button">${t('settings.confirmClearYesBtn')}</button>
            <button class="btn btn-ghost btn-block" id="btn-cancel-clear-data" type="button">${t('common.cancel')}</button>
          </div>
        `;
        openSheet(t('settings.confirmClearSheetTitle'), modalHtml, (panel, close) => {
          panel.querySelector('#btn-backup-before-clear')?.addEventListener('click', async () => {
            const res = await exportBackupZip();
            if (res.ok) {
              triggerDownloadBlob(res.blob, `PharmTrainer_Backup_${new Date().toISOString().slice(0, 10)}.zip`);
              showToast(t('settings.backupDownloadedToast'));
            }
          });
          panel.querySelector('#btn-progress-before-clear')?.addEventListener('click', async () => {
            const res = await exportProgressJson();
            if (res.ok) {
              triggerDownloadBlob(new Blob([res.json], { type: 'application/json;charset=utf-8' }), res.filename);
              showToast(t('backup.progressExportedToast'));
            }
          });
          panel.querySelector('#btn-cancel-clear-data')?.addEventListener('click', () => close());
          panel.querySelector('#btn-confirm-clear-data')?.addEventListener('click', async (ev) => {
            const btn = /** @type {HTMLButtonElement} */ (ev.currentTarget);
            btn.disabled = true;
            await clearAllAppData();
            close();
            history.replaceState(null, '', '#home');
            location.reload();
          });
        });
      });
    }
  };
}
