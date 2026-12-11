// @ts-check
import { AR } from './ar.js';
import { EN } from './en.js';

export const LANG_STORAGE_KEY = 'pharmtrainer_lang';
export const DICT = { ar: AR, en: EN };

/** In-memory fallback for Node tests or restricted storage contexts. */
let memLang = 'ar';

/**
 * Get current active UI language ('ar' | 'en').
 * @returns {'ar' | 'en'}
 */
export function getLang() {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(LANG_STORAGE_KEY);
      if (saved === 'en' || saved === 'ar') {
        memLang = saved;
        return saved;
      }
    }
  } catch {}
  return memLang === 'en' ? 'en' : 'ar';
}

/**
 * Convenience check for English UI mode.
 * @returns {boolean}
 */
export function isEn() {
  return getLang() === 'en';
}

/**
 * Apply language and RTL/LTR direction onto `document.documentElement` & `document.title`.
 * @param {'ar' | 'en'} [lang]
 */
export function applyLangToDocument(lang = getLang()) {
  const normalized = lang === 'en' ? 'en' : 'ar';
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = normalized;
    document.documentElement.dir = normalized === 'ar' ? 'rtl' : 'ltr';
    document.title = normalized === 'en' ? 'PharmTrainer — Study Companion' : 'مدرّب الأدوية — PharmTrainer';
  }
}

/**
 * Persist and apply a UI language change ('ar' | 'en').
 * @param {'ar' | 'en' | string} lang
 * @returns {'ar' | 'en'}
 */
export function setLang(lang) {
  const normalized = lang === 'en' ? 'en' : 'ar';
  memLang = normalized;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LANG_STORAGE_KEY, normalized);
    }
  } catch {}
  applyLangToDocument(normalized);
  return normalized;
}

/**
 * Toggle between Arabic and English UI.
 * @returns {'ar' | 'en'}
 */
export function toggleLang() {
  return setLang(getLang() === 'ar' ? 'en' : 'ar');
}

function resolveKey(root, path) {
  let cur = root;
  for (const part of String(path || '').split('.')) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return typeof cur === 'string' ? cur : undefined;
}

/**
 * Translate a dot-separated key with `{param}` interpolation, falling back cleanly to AR.
 * @param {string} key
 * @param {Record<string, any>} [params]
 * @param {'ar' | 'en'} [lang]
 * @returns {string}
 */
export function t(key, params = {}, lang = getLang()) {
  const primary = resolveKey(DICT[lang === 'en' ? 'en' : 'ar'], key);
  const template = primary !== undefined ? primary : (resolveKey(DICT.ar, key) ?? key);
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) =>
    params[k] !== undefined && params[k] !== null ? String(params[k]) : `{${k}}`
  );
}
