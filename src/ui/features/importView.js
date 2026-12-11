// @ts-check
import { prepareImportFile, commitImportPlan, runHealthCheck, cleanOrphanImages } from '../../services/importService.js';
import { t } from '../i18n/i18n.js';
import { showToast } from '../components/shell.js';
import { esc } from '../utils/html.js';

const impState = {
  category: 'drug',
  mode: 'merge',
  rawFile: null,
  plan: null,
  imageFiles: new Map(),
  acceptedConflicts: new Set(),
  importing: false
};

function downloadTemplateCsv() {
  const csv = 'Medicine ID,Brand Name,Strength,Dosage Form,Active Ingredient,Drug Class,Primary Indication,Refrigeration Required,Image Filename\nMED_0001,Actifast,50 mg,Tablets,Diclofenac potassium,NSAIDs,Pain and inflammation,No,MED_0001.jpeg\n';
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = 'PharmTrainer_Template.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function renderImportSection(onRerender) {
  const p = impState.plan;
  const isImagesOnly = p?.kind === 'images_only';
  const html = `
    <section class="card">
      <h2 class="section-title">${t('import.title')}</h2>
      <p class="text-muted" style="margin:0 0 12px;font-size:14px;">${t('import.descIntro', {
        xlsx: '<bdi class="ltr" dir="ltr">.xlsx</bdi>',
        json: '<bdi class="ltr" dir="ltr">.json</bdi>',
        csv: '<bdi class="ltr" dir="ltr">.csv</bdi>',
        zip: '<bdi class="ltr" dir="ltr">images.zip</bdi>',
        folder: '<bdi class="ltr" dir="ltr">images/</bdi>'
      })}</p>

      <div class="seg-tabs" style="margin-bottom:10px;">
        <button class="seg-btn ${impState.category === 'drug' ? 'active' : ''}" data-imp-cat="drug" type="button">${t('import.drugsBatch')}</button>
        <button class="seg-btn ${impState.category === 'cosmetic' ? 'active' : ''}" data-imp-cat="cosmetic" type="button">${t('import.cosmeticsBatch')}</button>
      </div>

      <div class="seg-tabs" style="margin-bottom:12px;">
        <button class="seg-btn ${impState.mode === 'merge' ? 'active' : ''}" data-imp-mode="merge" type="button">${t('import.mergeMode')}</button>
        <button class="seg-btn ${impState.mode === 'replace' ? 'active' : ''}" data-imp-mode="replace" type="button">${t('import.replaceMode')}</button>
      </div>

      ${impState.mode === 'replace' && !isImagesOnly ? `
        <div class="banner banner-warn" style="margin-bottom:12px;font-size:13px;">
          ${t('import.replaceWarn')}
        </div>
      ` : ''}

      <input type="file" id="imp-file-input" accept=".zip,.xlsx,.json,.csv" class="input" style="padding-top:12px;" />
      <div style="margin-top:10px;">
        <button class="btn btn-ghost btn-sm" id="btn-dl-template" type="button">${t('import.downloadTemplate')}</button>
      </div>
    </section>

    ${p ? `
      <section class="card">
        <h2 class="section-title">${isImagesOnly ? t('import.previewImagesTitle') : t('import.previewCatalogTitle')}</h2>
        ${isImagesOnly ? `
          <div class="stat-grid tabular" style="margin-bottom:12px;grid-template-columns:1fr 1fr;">
            <div class="stat-tile"><div class="stat-val" style="color:var(--primary);">${p.totalImages}</div><div class="stat-lbl">${t('import.totalArchiveImages')}</div></div>
            <div class="stat-tile"><div class="stat-val" style="color:var(--success);">${p.matchedVariants}</div><div class="stat-lbl">${t('import.matchedVariants')}</div></div>
          </div>
          <p class="text-muted" style="font-size:13px;margin:0 0 12px;">${t('import.webpHint', { dim: '<bdi class="ltr" dir="ltr">400×400 WebP</bdi>' })}</p>
        ` : `
          <div class="stat-grid tabular" style="margin-bottom:12px;">
            <div class="stat-tile"><div class="stat-val" style="color:var(--success);">${p.newVariants.length}</div><div class="stat-lbl">${t('import.newVariants')}</div></div>
            <div class="stat-tile"><div class="stat-val" style="color:var(--primary);">${p.enrichments.length}</div><div class="stat-lbl">${t('import.enrichments')}</div></div>
            <div class="stat-tile"><div class="stat-val" style="color:var(--warning);">${p.conflicts.length}</div><div class="stat-lbl">${t('import.conflicts')}</div></div>
          </div>
          <p class="text-muted tabular" style="font-size:13px;margin:0 0 12px;">
            ${t('import.summaryLine', {
              mode: `<b>${impState.mode === 'replace' ? t('import.replaceMode') : t('import.mergeMode')}</b>`,
              brands: p.newBrands.length,
              skipped: p.duplicatesSkipped,
              rejected: p.rejected.length
            })}
          </p>

          ${p.conflicts.length > 0 ? `
            <div style="margin-bottom:12px;">
              <h3 style="font-size:15px;margin:0 0 8px;">${t('import.reviewConflictsTitle', { count: p.conflicts.length })}</h3>
              ${p.conflicts.slice(0, 15).map((c) => `
                <div class="detail-row" style="flex-direction:column;align-items:stretch;">
                  <div><bdi class="ltr" dir="ltr" style="font-weight:700;">${esc(c.brandName)}</bdi> <span class="text-subtle">(${t('import.rowLabel', { row: c.rowNum })})</span></div>
                  ${c.type === 'BRAND_CODE'
                    ? `<div style="font-size:13px;color:var(--error);">${t('import.currentVsNew', { reason: esc(c.reason), existing: esc(c.existing), incoming: esc(c.incoming) })}</div>`
                    : `<div style="font-size:13px;" dir="ltr">${c.fields.map((f) => `${esc(f.field)}: <b>${esc(f.existing)}</b> -> <b>${esc(f.incoming)}</b>`).join(' | ')}</div>
                       <label class="toggle-row" style="min-height:32px;font-size:13px;">
                         <input type="checkbox" data-accept-cf="${c.rowNum}" ${impState.acceptedConflicts.has(c.rowNum) ? 'checked' : ''} />
                         <span>${t('import.acceptNewValues')}</span>
                       </label>`}
                </div>
              `).join('')}
            </div>
          ` : ''}
        `}

        <div id="imp-progress-wrap" style="display:none;margin-bottom:12px;" aria-live="polite">
          <div id="imp-progress-text" class="text-muted tabular" style="font-size:13px;margin-bottom:6px;">${t('import.preparing')}</div>
          <div class="bar-track"><div class="bar-fill" id="imp-progress-fill" style="width:0%;transition:width 150ms var(--ease);"></div></div>
        </div>

        <div class="btn-row">
          <button class="btn ${impState.mode === 'replace' && !isImagesOnly ? 'btn-danger' : 'btn-primary'}" style="flex:1;" id="btn-commit-imp" type="button" ${impState.importing ? 'disabled' : ''}>
            ${isImagesOnly ? t('import.commitImagesBtn') : impState.mode === 'replace' ? t('import.commitReplaceBtn') : t('import.commitMergeBtn')}
          </button>
          <button class="btn btn-ghost" id="btn-cancel-imp" type="button" ${impState.importing ? 'disabled' : ''}>${t('common.cancel')}</button>
        </div>
      </section>
    ` : ''}
  `;

  async function reprepareSelectedFile() {
    if (!impState.rawFile) { onRerender(); return; }
    const res = await prepareImportFile(impState.rawFile, impState.category, impState.mode);
    if (!res.ok) {
      showToast(res.error);
      impState.plan = null;
      impState.imageFiles = new Map();
      onRerender();
      return;
    }
    impState.plan = res.plan;
    impState.imageFiles = res.imageFiles;
    if (res.plan?.newVariants?.length > 0 && res.plan.newVariants.every((v) => v.category === 'cosmetic')) {
      impState.category = 'cosmetic';
    }
    impState.acceptedConflicts = impState.mode === 'merge'
      ? new Set((res.plan.conflicts || []).filter((c) => c.type === 'VARIANT_FIELDS').map((c) => c.rowNum))
      : new Set();
    onRerender();
  }

  return {
    html,
    bind: () => {
      document.querySelectorAll('[data-imp-cat]').forEach((b) => {
        b.addEventListener('click', () => {
          if (impState.importing) return;
          impState.category = b.getAttribute('data-imp-cat') || 'drug';
          reprepareSelectedFile();
        });
      });
      document.querySelectorAll('[data-imp-mode]').forEach((b) => {
        b.addEventListener('click', () => {
          if (impState.importing) return;
          impState.mode = /** @type {'merge' | 'replace'} */ (b.getAttribute('data-imp-mode') === 'replace' ? 'replace' : 'merge');
          reprepareSelectedFile();
        });
      });
      document.getElementById('btn-dl-template')?.addEventListener('click', downloadTemplateCsv);
      document.getElementById('imp-file-input')?.addEventListener('change', async (e) => {
        const file = /** @type {HTMLInputElement} */ (e.target).files?.[0];
        if (!file) return;
        impState.rawFile = file;
        await reprepareSelectedFile();
      });
      document.querySelectorAll('[data-accept-cf]').forEach((cb) => {
        cb.addEventListener('change', (e) => {
          const rNum = Number(cb.getAttribute('data-accept-cf'));
          if (/** @type {HTMLInputElement} */ (e.target).checked) impState.acceptedConflicts.add(rNum);
          else impState.acceptedConflicts.delete(rNum);
        });
      });
      document.getElementById('btn-commit-imp')?.addEventListener('click', async () => {
        if (!impState.plan || impState.importing) return;
        impState.importing = true;
        const commitBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-commit-imp'));
        const cancelBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-cancel-imp'));
        const progWrap = document.getElementById('imp-progress-wrap');
        const progText = document.getElementById('imp-progress-text');
        const progFill = document.getElementById('imp-progress-fill');
        if (commitBtn) commitBtn.disabled = true;
        if (cancelBtn) cancelBtn.disabled = true;
        if (progWrap) progWrap.style.display = 'block';

        try {
          const res = await commitImportPlan(impState.plan, impState.imageFiles, impState.acceptedConflicts, ({ phase, processed, total }) => {
            if (!progText || !progFill) return;
            if (phase === 'images' && total > 0) {
              const pct = Math.min(100, Math.round((processed / total) * 100));
              progText.textContent = t('import.compressingProgress', { processed, total, pct });
              progFill.style.width = `${pct}%`;
            } else if (phase === 'text') {
              progText.textContent = t('import.savingTextProgress');
              progFill.style.width = '95%';
            } else if (phase === 'lasa') {
              progText.textContent = t('import.buildingLasaProgress');
              progFill.style.width = '100%';
            }
          }, { mode: impState.mode });
          if (res.ok) {
            const wasImagesOnly = impState.plan?.kind === 'images_only';
            impState.plan = null;
            impState.rawFile = null;
            impState.imageFiles = new Map();
            showToast(
              wasImagesOnly
                ? t('import.savedImagesToast', { images: res.imagesSaved || 0, enriched: res.enriched })
                : t('import.savedCatalogToast', { added: res.added, enriched: res.enriched })
            );
            onRerender();
          }
        } catch (err) {
          showToast(t('import.saveErrorToast'));
          if (commitBtn) commitBtn.disabled = false;
          if (cancelBtn) cancelBtn.disabled = false;
        } finally {
          impState.importing = false;
        }
      });
      document.getElementById('btn-cancel-imp')?.addEventListener('click', () => {
        if (impState.importing) return;
        impState.plan = null;
        impState.rawFile = null;
        impState.imageFiles = new Map();
        onRerender();
      });
    }
  };
}

export async function renderHealthSection(onRerender) {
  const hc = await runHealthCheck();
  const html = `
    <section class="card">
      <h2 class="section-title">${t('import.healthTitle')}</h2>
      <div class="detail-row"><span>${t('import.totalStoredImages')}</span><b class="tabular">${hc.totalImages}</b></div>
      <div class="detail-row"><span>${t('import.missingImages')}</span><b class="tabular">${hc.missingImages}</b></div>
      <div class="detail-row"><span>${t('import.orphanImages')}</span><b class="tabular">${hc.orphanImages.length}</b></div>
      <div class="detail-row"><span>${t('import.brokenRefs')}</span><b class="tabular">${hc.brokenBrandRefs.length}</b></div>
      ${hc.orphanImages.length > 0 ? `<button class="btn btn-tonal btn-block" id="btn-clean-orphans" type="button" style="margin-top:12px;">${t('import.cleanOrphansBtn', { count: hc.orphanImages.length })}</button>` : ''}
    </section>
  `;
  return {
    html,
    bind: () => {
      document.getElementById('btn-clean-orphans')?.addEventListener('click', async () => {
        const res = await cleanOrphanImages();
        showToast(t('import.cleanedOrphansToast', { count: res.removed }));
        onRerender();
      });
    }
  };
}
