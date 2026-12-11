// @ts-check
import { t } from '../i18n/i18n.js';
import { ICONS } from './icons.js';
import { esc } from '../utils/html.js';

export function openSheet(title, bodyHtml, onMount, opts = {}) {
  closeSheet();
  const backdrop = document.createElement('div');
  backdrop.id = 'sheet-backdrop';
  backdrop.className = 'sheet-backdrop';
  backdrop.innerHTML = `
    <div class="sheet-panel" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="section-title${opts.ltrTitle ? ' ltr' : ''}"${opts.ltrTitle ? ' dir="ltr"' : ''} style="margin:0;">${esc(title)}</h2>
        <button class="icon-btn" id="sheet-close-btn" type="button" aria-label="${esc(t('common.close'))}">${ICONS.close}</button>
      </div>
      <div class="sheet-body">${bodyHtml}</div>
    </div>
  `;

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };

  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  backdrop.querySelector('#sheet-close-btn')?.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  document.body.appendChild(backdrop);

  const panel = /** @type {HTMLElement} */ (backdrop.querySelector('.sheet-panel'));
  if (onMount) onMount(panel, close);
}

export function closeSheet() {
  document.getElementById('sheet-backdrop')?.remove();
}
