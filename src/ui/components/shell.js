// @ts-check
import { t, getLang } from '../i18n/i18n.js';
import { ICONS } from './icons.js';

export function showToast(message, opts = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast';
  // textContent only: messages can contain imported/user data (e.g. brand names in errors).
  const msg = document.createElement('span');
  msg.textContent = String(message ?? '');
  el.appendChild(msg);
  if (opts.actionLabel) {
    const btn = document.createElement('button');
    btn.className = 'toast-btn';
    btn.type = 'button';
    btn.textContent = String(opts.actionLabel);
    el.appendChild(btn);
  }
  if (opts.actionLabel && opts.onAction) {
    el.querySelector('.toast-btn')?.addEventListener('click', () => {
      opts.onAction?.();
      el.remove();
    });
  }
  root.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

export function renderShell({ route, contentHtml, memoryMode, updateReady, theme, syncingCatalog = false }) {
  const lang = getLang();
  const tabs = [
    { id: 'home', label: t('nav.home'), icon: ICONS.home },
    { id: 'library', label: t('nav.library'), icon: ICONS.library },
    { id: 'training', label: t('nav.training'), icon: ICONS.training, center: true },
    { id: 'stats', label: t('nav.stats'), icon: ICONS.stats },
    { id: 'more', label: t('nav.more'), icon: ICONS.more }
  ];

  return `
    <main class="page-shell">
      <header class="topbar">
        <div class="brand-lockup">
          <img src="./assets/icon.svg" alt="" width="36" height="36" style="border-radius:10px;" />
          <h1 class="page-title">${t('appName')}</h1>
        </div>
        <div class="topbar-actions">
          <button class="lang-btn" id="lang-toggle" type="button" aria-label="${t('common.langToggleAria')}">
            ${lang === 'ar' ? 'EN | عربي' : 'عربي | EN'}
          </button>
          <button class="icon-btn" id="theme-toggle" type="button" aria-label="${t('common.themeToggle')}">
            ${theme === 'dark' ? ICONS.sun : ICONS.moon}
          </button>
        </div>
      </header>

      ${memoryMode ? `<div class="banner banner-warn" role="alert">${t('storage.fallbackBanner')}</div>` : ''}
      ${updateReady ? `<div class="banner banner-info"><span>${t('storage.updateReady')}</span><button class="btn btn-primary btn-sm" id="apply-update" type="button">${t('storage.updateNow')}</button></div>` : ''}
      <div id="pt-sync-slot">${syncingCatalog ? `<div class="banner banner-info" role="status"><span class="inline-spinner" aria-hidden="true"></span><span>${t('storage.syncingCatalog')}</span></div>` : ''}</div>

      <div id="view-slot">${contentHtml}</div>
    </main>

    <nav class="bottom-nav" aria-label="${t('nav.mainNavAria')}">
      <div class="bottom-nav-inner">
        ${tabs.map((tItem) => `
          <button class="nav-item ${route === tItem.id ? 'active' : ''} ${tItem.center ? 'center' : ''}" data-route="${tItem.id}" type="button" aria-current="${route === tItem.id ? 'page' : 'false'}">
            ${tItem.center ? `<span class="nav-pill">${tItem.icon}</span>` : tItem.icon}
            <span>${tItem.label}</span>
          </button>
        `).join('')}
      </div>
    </nav>
  `;
}
