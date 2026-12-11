// @ts-check

const EMPTY_LITERALS = new Set(['', 'n/a', 'na', '-', '?', 'null', 'undefined', 'none']);

export function normalizeText(value) {
  if (value == null) return '';
  return String(value).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/**
 * Search-only normalisation (NEVER use for identity keys: stored keys would stop matching).
 * Folds Arabic spelling variants so "اسبرين" finds "أسبرين": strips tashkeel/tatweel,
 * unifies alef forms, ى→ي, ة→ه, and Arabic-Indic digits → ASCII.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeSearch(value) {
  return normalizeText(value)
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));
}

export function normalizeUnit(value) {
  const base = normalizeText(value);
  if (!base) return '';
  return base
    .replace(/\s*\/\s*/g, '/')
    // Unit aliases first, so "1 gm" -> "1g" (must run before the spacing rule below).
    .replace(/(\d)\s*(?:gms|gm|grams|gram)(?![a-z])/g, '$1g')
    .replace(/(\d)\s*(?:mcg|µg|μg|ug)(?![a-z])/g, '$1mcg')
    .replace(/(\d)\s+(mg|mcg|g|ml|iu|u|%)(?![a-z])/g, '$1$2')
    .replace(/(\d)\s+%/g, '$1%');
}

export function cleanOptionalField(value) {
  if (value == null) return { value: undefined, convertedEmpty: false };
  const raw = String(value).normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (!raw) return { value: undefined, convertedEmpty: false };
  if (EMPTY_LITERALS.has(raw.toLowerCase())) {
    return { value: undefined, convertedEmpty: true };
  }
  return { value: raw, convertedEmpty: false };
}

export function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}
