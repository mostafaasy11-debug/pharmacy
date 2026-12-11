// @ts-check
import { normalizeText, normalizeUnit } from './normalize.js';

/**
 * Brand-level normalized key.
 * @param {string} brandName
 * @returns {string}
 */
export function buildBrandKey(brandName) {
  return normalizeText(brandName);
}

/**
 * Brand key scoped for Cosmetics so identical product names under different company brands stay distinct.
 * Drugs keep the plain `buildBrandKey(brandName)` for full backward compatibility.
 * @param {string} brandName
 * @param {string} [category]
 * @param {string} [cosmeticBrand]
 * @returns {string}
 */
export function buildScopedBrandKey(brandName, category = 'drug', cosmeticBrand = '') {
  const base = buildBrandKey(brandName);
  const comp = normalizeText(cosmeticBrand);
  if (category === 'cosmetic' && comp) {
    return `cosmetic:${comp}:${base}`;
  }
  return base;
}

/**
 * Variant identity key = normalized (brand, strength, dosageForm).
 * Empty segment stays empty. Active ingredient is NOT part of this key (Rule 4A).
 * @param {string} brandName
 * @param {string | undefined} strength
 * @param {string | undefined} dosageForm
 * @returns {string}
 */
export function buildVariantDedupeKey(brandName, strength, dosageForm) {
  const b = normalizeText(brandName);
  const s = normalizeUnit(strength);
  const f = normalizeText(dosageForm);
  return `${b}|${s}|${f}`;
}

/**
 * Scoped variant dedupe key that separates cosmetic products by `cosmeticBrand` when present.
 * @param {string} brandName
 * @param {string | undefined} strength
 * @param {string | undefined} dosageForm
 * @param {string} [category]
 * @param {string | undefined} [cosmeticBrand]
 * @returns {string}
 */
export function buildScopedDedupeKey(brandName, strength, dosageForm, category = 'drug', cosmeticBrand = '') {
  const base = buildVariantDedupeKey(brandName, strength, dosageForm);
  const comp = normalizeText(cosmeticBrand);
  if (category === 'cosmetic' && comp) {
    return `cosmetic:${comp}|${base}`;
  }
  return base;
}

/**
 * Validate brandCode (Medicine ID) mapping rule (4A):
 * One code maps to exactly one brand, and one brand has at most one code.
 * @param {Array<{ id: string, name: string, nameKey: string, brandCode?: string }>} existingBrands
 * @param {string} incomingBrandName
 * @param {string | undefined} incomingCode
 * @returns {{ ok: true } | { ok: false, reason: 'CODE_ON_OTHER_BRAND' | 'BRAND_HAS_OTHER_CODE', conflictWith: string }}
 */
export function validateBrandCode(existingBrands, incomingBrandName, incomingCode) {
  if (!incomingCode) return { ok: true };
  const targetKey = buildBrandKey(incomingBrandName);
  const normCode = normalizeText(incomingCode);

  for (const b of existingBrands) {
    const bCode = b.brandCode ? normalizeText(b.brandCode) : '';
    if (bCode && bCode === normCode && b.nameKey !== targetKey) {
      return { ok: false, reason: 'CODE_ON_OTHER_BRAND', conflictWith: b.name };
    }
    if (b.nameKey === targetKey && bCode && bCode !== normCode) {
      return { ok: false, reason: 'BRAND_HAS_OTHER_CODE', conflictWith: b.brandCode || '' };
    }
  }
  return { ok: true };
}
