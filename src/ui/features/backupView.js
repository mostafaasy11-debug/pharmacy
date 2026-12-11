// @ts-check
import { exportBackupZip, previewBackupZip, restoreBackupZip } from '../../services/backupService.js';
import { exportProgressJson, previewProgressJson, restoreProgressJson } from '../../services/progressBackupService.js';
import { getSetting } from '../../data/repositories.js';
import { t, getLang } from '../i18n/i18n.js';
import { showToast } from '../components/shell.js';

const bkState = {
  includeApiKey: false,
  /** @type {any} */
  parsed: null,
  restoreMode: 'replace',
  /** @type {any} */
  progressParsed: null,
  progressMode: 'merge'
};

export async function renderBackupSection(onRerender) {
  const lang = getLang();
  const [lastBackupAt, lastProgressAt] = await Promise.all([
    getSetting('lastBackupAt', null),
    getSetting('lastProgressBackupAt', null)
  ]);
  const lastStr = lastBackupAt
    ? new Date(lastBackupAt).toLocaleString(lang === 'en' ? 'en-US' : 'ar-EG')
    : t('backup.neverBackedUp');
  const lastProgStr = lastProgressAt
    ? new Date(lastProgressAt).toLocaleString(lang === 'en' ? 'en-US' : 'ar-EG')
    : t('backup.neverBackedUp');
  const p = bkState.parsed;
  const pp = bkState.progressParsed;

  const html = `
    <section class="card">
      <h2 class="section-title">${t('backup.progressTitle')}</h2>
      <p class="text-muted" style="margin:0 0 10px;font-size:14px;">${t('backup.progressDesc')}</p>
      <div class="text-subtle" style="font-size:13px;margin-bottom:12px;">${t('backup.lastProgressBackup')} <b>${lastProgStr}</b></div>
      <button class="btn btn-tonal btn-block" id="btn-export-progress-json" type="button" style="margin-bottom:14px;">${t('backup.exportProgressBtn')}</button>

      <div style="padding-top:12px;border-top:1px solid var(--border);">
        <div style="font-weight:700;font-size:14px;margin-bottom:8px;">${t('backup.restoreProgressTitle')}</div>
        <input type="file" id="progress-file-input" accept=".json,application/json" class="input" style="padding-top:12px;" />
        ${pp ? `
          <div style="margin-top:12px;">
            <div style="font-weight:700;color:var(--success);margin-bottom:6px;">${t('backup.progressPreviewValid')}</div>
            <p class="text-muted tabular" style="font-size:13px;margin:0 0 10px;">
              ${t('backup.progressPreviewSummary', {
                annotations: pp.counts?.itemAnnotations || 0,
                mistakes: pp.counts?.mistakes || 0,
                cards: pp.counts?.cards || 0,
                attempts: pp.counts?.attempts || 0
              })}
            </p>
            <div class="seg-tabs" style="margin-bottom:10px;">
              <button class="seg-btn ${bkState.progressMode === 'merge' ? 'active' : ''}" data-pmode="merge" type="button">${t('backup.mergeCurrentMode')}</button>
              <button class="seg-btn ${bkState.progressMode === 'replace' ? 'active' : ''}" data-pmode="replace" type="button">${t('backup.replaceAllMode')}</button>
            </div>
            <div class="btn-row">
              <button class="btn btn-primary" style="flex:1;" id="btn-apply-progress-restore" type="button">${t('backup.applyProgressBtn')}</button>
              <button class="btn btn-ghost" id="btn-cancel-progress-restore" type="button">${t('common.cancel')}</button>
            </div>
          </div>
        ` : ''}
      </div>
    </section>

    <section class="card">
      <h2 class="section-title">${t('backup.exportTitle')}</h2>
      <p class="text-muted" style="margin:0 0 10px;font-size:14px;">${t('backup.exportDesc', { hash: '<bdi class="ltr" dir="ltr">SHA-256</bdi>' })}</p>
      <div class="text-subtle" style="font-size:13px;margin-bottom:12px;">${t('backup.lastBackup')} <b>${lastStr}</b></div>

      <label class="toggle-row" style="margin-bottom:8px;">
        <input type="checkbox" id="bk-include-key" ${bkState.includeApiKey ? 'checked' : ''} />
        <span>${t('backup.includeKeyToggle')}</span>
      </label>
      ${bkState.includeApiKey ? `
        <div class="banner banner-warn" style="margin-bottom:12px;font-size:13px;">
          ${t('backup.includeKeyWarn')}
        </div>
      ` : ''}

      <button class="btn btn-primary btn-block" id="btn-export-bk" type="button">${t('backup.createDownloadBtn')}</button>
    </section>

    <section class="card">
      <h2 class="section-title">${t('backup.restoreTitle')}</h2>
      <input type="file" id="bk-file-input" accept=".zip" class="input" style="padding-top:12px;" />

      ${p ? `
        <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border);">
          <div style="font-weight:700;margin-bottom:8px;">${t('backup.previewValid')}</div>
          <p class="text-muted tabular" style="font-size:13px;margin:0 0 10px;">
            ${t('backup.previewCounts', {
              brands: p.manifest.counts.brands,
              variants: p.manifest.counts.variants,
              images: p.manifest.counts.images,
              attempts: p.manifest.counts.attempts
            })}
          </p>
          <div class="seg-tabs" style="margin-bottom:12px;">
            <button class="seg-btn ${bkState.restoreMode === 'replace' ? 'active' : ''}" data-rmode="replace" type="button">${t('backup.replaceAllMode')}</button>
            <button class="seg-btn ${bkState.restoreMode === 'merge' ? 'active' : ''}" data-rmode="merge" type="button">${t('backup.mergeCurrentMode')}</button>
          </div>
          <div class="btn-row">
            <button class="btn btn-primary" style="flex:1;" id="btn-apply-restore" type="button">${t('backup.confirmRestoreBtn')}</button>
            <button class="btn btn-ghost" id="btn-cancel-restore" type="button">${t('common.cancel')}</button>
          </div>
        </div>
      ` : ''}
    </section>
  `;

  return {
    html,
    bind: () => {
      document.getElementById('btn-export-progress-json')?.addEventListener('click', async () => {
        const res = await exportProgressJson();
        if (!res.ok) return;
        const blob = new Blob([res.json], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = res.filename; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        showToast(t('backup.progressExportedToast'));
        onRerender();
      });

      document.getElementById('progress-file-input')?.addEventListener('change', async (e) => {
        const f = /** @type {HTMLInputElement} */ (e.target).files?.[0];
        if (!f) return;
        const res = await previewProgressJson(f);
        if (!res.ok) {
          showToast(t('backup.progressInvalidToast'));
          return;
        }
        bkState.progressParsed = res;
        onRerender();
      });

      document.querySelectorAll('[data-pmode]').forEach((b) => {
        b.addEventListener('click', () => {
          bkState.progressMode = b.getAttribute('data-pmode') || 'merge';
          onRerender();
        });
      });

      document.getElementById('btn-apply-progress-restore')?.addEventListener('click', async () => {
        if (!bkState.progressParsed) return;
        const res = await restoreProgressJson(bkState.progressParsed.payload, /** @type {any} */ (bkState.progressMode));
        if (res.ok) {
          bkState.progressParsed = null;
          showToast(t('backup.progressRestoredToast', {
            notes: res.summary.restoredNotes,
            bookmarks: res.summary.restoredBookmarks,
            mistakes: res.summary.restoredMistakes
          }));
          onRerender();
        }
      });

      document.getElementById('btn-cancel-progress-restore')?.addEventListener('click', () => {
        bkState.progressParsed = null;
        onRerender();
      });

      document.getElementById('bk-include-key')?.addEventListener('change', (e) => {
        bkState.includeApiKey = /** @type {HTMLInputElement} */ (e.target).checked;
        onRerender();
      });
      document.getElementById('btn-export-bk')?.addEventListener('click', async () => {
        const res = await exportBackupZip({ includeApiKey: bkState.includeApiKey });
        if (!res.ok) return;
        const fname = `PharmTrainer_Backup_${new Date().toISOString().slice(0, 10)}.zip`;
        const file = new File([res.blob], fname, { type: 'application/zip' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title: fname }); showToast(t('backup.sharedToast')); onRerender(); return; } catch {}
        }
        const url = URL.createObjectURL(res.blob);
        const a = document.createElement('a');
        a.href = url; a.download = fname; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        showToast(t('backup.downloadedToast'));
        onRerender();
      });
      document.getElementById('bk-file-input')?.addEventListener('change', async (e) => {
        const f = /** @type {HTMLInputElement} */ (e.target).files?.[0];
        if (!f) return;
        const res = await previewBackupZip(f);
        if (!res.ok) { showToast(res.error); return; }
        bkState.parsed = res;
        onRerender();
      });
      document.querySelectorAll('[data-rmode]').forEach((b) => {
        b.addEventListener('click', () => {
          bkState.restoreMode = b.getAttribute('data-rmode') || 'replace';
          onRerender();
        });
      });
      document.getElementById('btn-apply-restore')?.addEventListener('click', async () => {
        if (!bkState.parsed) return;
        const res = await restoreBackupZip(bkState.parsed, /** @type {any} */ (bkState.restoreMode));
        if (res.ok) {
          bkState.parsed = null;
          showToast(res.merge
            ? t('backup.mergedToast', {
                added: res.merge.added,
                updated: res.merge.updated,
                skipped: res.merge.skipped,
                brands: res.brandsCount
              })
            : t('backup.restoredToast', { brands: res.brandsCount }));
          onRerender();
        }
      });
      document.getElementById('btn-cancel-restore')?.addEventListener('click', () => {
        bkState.parsed = null;
        onRerender();
      });
    }
  };
}
