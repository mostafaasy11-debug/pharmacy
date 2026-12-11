// @ts-check
import { normalizeSearch, normalizeText } from './normalize.js';
import { editDistance } from './matcher.js';
import { BROAD_CATEGORIES, COSMETIC_CATEGORIES, resolveBroadCategory, extractClassFamilyKey } from './categories.js';

export function getMissingFields(variant) {
  if (!variant || variant.forceComplete || variant.manualCompleteOverride) return [];
  const missing = [];
  const hasBrand = variant.brandName !== undefined
    ? Boolean(String(variant.brandName).trim())
    : Boolean(variant.brandId);
  if (!hasBrand) missing.push('brand');
  if (!variant.activeIngredient || !String(variant.activeIngredient).trim()) {
    missing.push('ingredient');
  }
  const hasBroad = Boolean(
    resolveBroadCategory({
      category: variant.category || 'drug',
      broadCategory: variant.broadCategory,
      drugClassLabel: variant.drugClassLabel,
      targetType: variant.targetType,
      dosageForm: variant.dosageForm,
      indicationLabel: variant.indicationLabel,
      activeIngredient: variant.activeIngredient
    }) || variant.drugClassId
  );
  if (!hasBroad) missing.push('broadCategory');
  return missing;
}

export function isComplete(variant) {
  return getMissingFields(variant).length === 0;
}

export function needsImageFix(item) {
  return Boolean(item && (item.imageStatus === 'flagged' || item.aiImageStatus === 'suspect'));
}

export function hasDisplayableImage(item, { hideSuspectImages = true } = {}) {
  if (!item || (!item.imageId && !item.imageFilename)) return false;
  if (item.imageStatus === 'flagged') return false;
  if (hideSuspectImages && item.aiImageStatus === 'suspect') return false;
  return true;
}

export function normalizeIngredientKey(val) {
  return normalizeText(String(val || '').replace(/[+/&,]/g, ' '));
}

const OVERLY_BROAD_CLASS_KEYS = new Set([
  ...BROAD_CATEGORIES.map((c) => normalizeText(c)),
  'antibiotic',
  'antibiotics',
  'anti infective',
  'anti infectives',
  'analgesic',
  'analgesics',
  'antipyretic',
  'anti inflammatory',
  'antihypertensive',
  'cardiovascular',
  'respiratory',
  'cns',
  'gi',
  'gastrointestinal',
  'dermatology',
  'dermatological',
  'endocrine',
  'diabetes',
  'antidiabetic',
  'ophthalmology',
  'ophthalmic',
  'allergy',
  'vitamin',
  'vitamins',
  'supplement',
  'supplements',
  'multivitamin',
  'urology',
  'gynecology',
  'other',
  'misc',
  'general',
  'drug',
  'medicine'
]);

/**
 * Extract a specific pharmacological family key from `drugClassLabel` (excluding overly broad
 * category labels like "Antibiotic" or "Cardiovascular & Blood") so sub-variants like
 * "Statin (HMG-CoA Reductase)" and "Statin" match without false positives across broad groups.
 * @param {any} item
 * @returns {string}
 */
export function extractSpecificClassKey(item) {
  const rawLabel = String(item?.drugClassLabel || '').trim();
  if (!rawLabel) return '';
  const fam = extractClassFamilyKey({ drugClassLabel: rawLabel });
  if (!fam || OVERLY_BROAD_CLASS_KEYS.has(fam)) return '';
  return fam;
}

/**
 * Return all other items in the same library category sharing the exact normalized active ingredient.
 * @param {any} targetItem
 * @param {any[]} allItems
 */
export function findGenericAlternatives(targetItem, allItems) {
  if (!targetItem || !targetItem.activeIngredient) return [];
  const targetKey = normalizeIngredientKey(targetItem.activeIngredient);
  if (!targetKey) return [];
  const targetCat = targetItem.category || 'drug';

  return (allItems || [])
    .filter((it) =>
      it &&
      it.id !== targetItem.id &&
      (it.category || 'drug') === targetCat &&
      it.activeIngredient &&
      normalizeIngredientKey(it.activeIngredient) === targetKey
    )
    .sort((a, b) => {
      const cmp = (a.brandName || '').localeCompare(b.brandName || '', 'en', { sensitivity: 'base' });
      if (cmp !== 0) return cmp;
      return (a.strength || '').localeCompare(b.strength || '', 'en', { numeric: true });
    });
}

/**
 * Return distinct-brand drug equivalents sharing the exact same normalized active ingredient.
 * Restricts strictly to drugs (`category === 'drug'`), excludes the same brandName (e.g. different strengths),
 * and deduplicates results by normalized brandName (one representative per distinct brand).
 * @param {any} targetItem
 * @param {any[]} allItems
 */
export function findDistinctBrandEquivalents(targetItem, allItems) {
  if (!targetItem || (targetItem.category || 'drug') !== 'drug') return [];
  const targetIngKey = normalizeIngredientKey(targetItem.activeIngredient);
  const targetBrandKey = normalizeText(targetItem.brandName || '');
  if (!targetIngKey || !targetBrandKey) return [];

  const matches = (allItems || [])
    .filter((it) => {
      if (!it || it.id === targetItem.id) return false;
      if ((it.category || 'drug') !== 'drug') return false;
      const bKey = normalizeText(it.brandName || '');
      if (!bKey || bKey === targetBrandKey) return false;
      const ingKey = normalizeIngredientKey(it.activeIngredient);
      return Boolean(ingKey && ingKey === targetIngKey);
    })
    .sort((a, b) => {
      const cmp = (a.brandName || '').localeCompare(b.brandName || '', 'en', { sensitivity: 'base' });
      if (cmp !== 0) return cmp;
      return (a.strength || '').localeCompare(b.strength || '', 'en', { numeric: true });
    });

  const seenBrands = new Set();
  const deduped = [];
  for (const it of matches) {
    const bKey = normalizeText(it.brandName || '');
    if (seenBrands.has(bKey)) continue;
    seenBrands.add(bKey);
    deduped.push(it);
  }
  return deduped;
}

/**
 * Return distinct-brand therapeutic alternatives: drugs with a DIFFERENT active ingredient and DIFFERENT brandName
 * sharing the exact same normalized `drugClassLabel` (or same specific pharmacological class family key).
 * Deduplicates results by normalized brandName.
 * @param {any} targetItem
 * @param {any[]} allItems
 */
export function findTherapeuticAlternatives(targetItem, allItems) {
  if (!targetItem || (targetItem.category || 'drug') !== 'drug') return [];
  const targetIngKey = normalizeIngredientKey(targetItem.activeIngredient);
  const targetBrandKey = normalizeText(targetItem.brandName || '');
  const targetClassKey = normalizeText(targetItem.drugClassLabel || '');
  if (!targetIngKey || !targetBrandKey || !targetClassKey) return [];

  const targetSpecFamily = extractSpecificClassKey(targetItem);

  const matches = (allItems || [])
    .filter((it) => {
      if (!it || it.id === targetItem.id) return false;
      if ((it.category || 'drug') !== 'drug') return false;
      const bKey = normalizeText(it.brandName || '');
      if (!bKey || bKey === targetBrandKey) return false;
      const ingKey = normalizeIngredientKey(it.activeIngredient);
      if (!ingKey || ingKey === targetIngKey) return false;
      const cKey = normalizeText(it.drugClassLabel || '');
      if (!cKey) return false;
      if (cKey === targetClassKey) return true;
      if (targetSpecFamily) {
        const itSpecFamily = extractSpecificClassKey(it);
        if (itSpecFamily && itSpecFamily === targetSpecFamily) return true;
      }
      return false;
    })
    .sort((a, b) => {
      const cmp = (a.brandName || '').localeCompare(b.brandName || '', 'en', { sensitivity: 'base' });
      if (cmp !== 0) return cmp;
      return (a.strength || '').localeCompare(b.strength || '', 'en', { numeric: true });
    });

  const seenBrands = new Set();
  const deduped = [];
  for (const it of matches) {
    const bKey = normalizeText(it.brandName || '');
    if (seenBrands.has(bKey)) continue;
    seenBrands.add(bKey);
    deduped.push(it);
  }
  return deduped;
}

/**
 * Aggregate distinct imported `cosmeticBrand` values (with counts) sorted alphabetically.
 * @param {any[]} items
 * @returns {Array<{ brand: string, count: number }>}
 */
export function getCosmeticBrandCounts(items) {
  /** @type {Map<string, { brand: string, count: number }>} */
  const map = new Map();
  for (const it of items || []) {
    if ((it?.category || 'drug') !== 'cosmetic') continue;
    const raw = String(it.cosmeticBrand || '').trim();
    if (!raw) continue;
    const key = normalizeText(raw);
    const cur = map.get(key);
    if (cur) cur.count++;
    else map.set(key, { brand: raw, count: 1 });
  }
  return Array.from(map.values()).sort((a, b) => a.brand.localeCompare(b.brand, 'en', { sensitivity: 'base' }));
}

/**
 * Aggregate distinct cosmetic categories (preserving canonical COSMETIC_CATEGORIES order plus custom labels).
 * @param {any[]} items
 * @param {string} [cosmeticBrand]
 * @returns {Array<{ category: string, count: number }>}
 */
export function getCosmeticCategoryCounts(items, cosmeticBrand = '') {
  const normBrand = normalizeText(cosmeticBrand);
  const scoped = (items || []).filter((it) => {
    if ((it?.category || 'drug') !== 'cosmetic') return false;
    if (normBrand && normalizeText(it.cosmeticBrand || '') !== normBrand) return false;
    return true;
  });

  const counts = new Map();
  for (const c of COSMETIC_CATEGORIES) counts.set(c, 0);
  for (const it of scoped) {
    if (!it.broadCategory) continue;
    counts.set(it.broadCategory, (counts.get(it.broadCategory) || 0) + 1);
  }

  return Array.from(counts.entries())
    .filter(([cat, count]) => COSMETIC_CATEGORIES.includes(cat) || count > 0)
    .map(([category, count]) => ({ category, count }));
}

export function fuzzyIncludes(haystack, needle) {
  if (!needle) return true;
  if (haystack.includes(needle)) return true;
  if (needle.length < 4) return false;
  const words = haystack.split(/\s+/).filter(Boolean);
  for (const w of words) {
    if (w.length < 3) continue;
    if (Math.abs(w.length - needle.length) <= 1 && editDistance(w, needle) <= 1) return true;
    if (w.length > needle.length && editDistance(w.slice(0, needle.length), needle) <= 1) return true;
  }
  return false;
}

export function filterLibraryItems(items, opts = {}) {
  const q = normalizeSearch(opts.query || '');
  const filter = opts.filter || 'all';
  const category = opts.category || 'drug';
  const missingField = opts.missingField || '';
  const broadCategory = opts.broadCategory || '';
  const normCosmeticBrand = normalizeText(opts.cosmeticBrand || '');

  const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];

  const filtered = items.filter((item) => {
    const itemCat = item.category || 'drug';
    if (category !== 'all' && itemCat !== category) return false;
    if (broadCategory && item.broadCategory !== broadCategory) return false;
    if (normCosmeticBrand && normalizeText(item.cosmeticBrand || '') !== normCosmeticBrand) return false;
    if (filter === 'fridge' && !item.refrigerated) return false;
    if (filter === 'incomplete' && item.missing.length === 0) return false;
    if (filter === 'images_to_fix' && !needsImageFix(item)) return false;
    if (filter === 'bookmarked' && !item.bookmarked) return false;
    if (missingField && !item.missing.includes(missingField)) return false;

    if (!qTokens.length) return true;
    const fields = [
      item.brandName,
      item.cosmeticBrand || '',
      item.subLine || '',
      item.brandCode || '',
      item.activeIngredient || '',
      item.drugClassLabel || '',
      item.targetType || '',
      item.broadCategory || '',
      item.indicationLabel || '',
      item.counselingTip || '',
      item.manufacturer || '',
      item.batch || '',
      item.strength || '',
      item.dosageForm || '',
      item.notes || ''
    ].map(normalizeSearch);

    // Direct substring match on any field, or every query token matched (substring or 1-typo word match)
    if (fields.some((f) => f.includes(q))) return true;
    return qTokens.every((tok) => fields.some((f) => f.includes(tok) || fuzzyIncludes(f, tok)));
  });

  return filtered.sort((a, b) => {
    const cmp = a.brandName.localeCompare(b.brandName, 'en', { sensitivity: 'base' });
    if (cmp !== 0) return cmp;
    return (a.strength || '').localeCompare(b.strength || '', 'en', { numeric: true });
  });
}
