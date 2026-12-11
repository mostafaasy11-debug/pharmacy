// @ts-check
import { getAll, putOne, runAtomicBatch } from './db.js';
import { generateId, normalizeText } from '../domain/normalize.js';
import { buildBrandKey, buildVariantDedupeKey } from '../domain/identity.js';
import { resolveBroadCategory } from '../domain/categories.js';
import { getMissingFields } from '../domain/search.js';
import { SAMPLE_DATASET } from '../domain/sampleData.js';
import { computeStreak } from '../domain/stats.js';
import { summarizeMistakes } from '../domain/mistakes.js';

export async function getDashboardSummary() {
  const [brands, variants, cards, mistakes, attempts] = await Promise.all([
    getAll('brands'),
    getAll('variants'),
    getAll('cards'),
    getAll('mistakes'),
    getAll('attempts')
  ]);
  const activeBrands = brands.filter((b) => !b.deletedAt);
  const activeVariants = variants.filter((v) => !v.deletedAt);
  const activeIds = new Set(activeVariants.map((v) => v.id));
  const now = Date.now();
  const dueToday = cards.filter((c) => c.due <= now).length;
  const fridgeCount = activeVariants.filter((v) => v.refrigerated).length;
  const incompleteCount = activeVariants.filter((v) => getMissingFields(v).length > 0).length;
  const hasSample = activeVariants.some((v) => v.source === 'sample');
  const mSum = summarizeMistakes(mistakes, activeIds, now);
  const bookmarksCount = activeVariants.filter((v) => v.bookmarked).length;
  const streakDays = computeStreak(attempts, now);

  return {
    brandsCount: activeBrands.length,
    variantsCount: activeVariants.length,
    fridgeCount,
    dueToday,
    incompleteCount,
    hasSample,
    mistakesCount: mSum.totalMistakes,
    dueMistakesCount: mSum.dueMistakes,
    bookmarksCount,
    streakDays
  };
}

export async function loadSampleDataset() {
  const now = Date.now();
  const [existingBrands, existingVariants, existingClasses, existingInds] = await Promise.all([
    getAll('brands'),
    getAll('variants'),
    getAll('drugClasses'),
    getAll('indications')
  ]);

  const brandMap = new Map(existingBrands.map((b) => [b.nameKey, b]));
  const variantKeys = new Set(existingVariants.map((v) => v.activeDedupeKey));
  const classMap = new Map(existingClasses.map((c) => [c.labelKey, c]));
  const indMap = new Map(existingInds.map((i) => [i.labelKey, i]));

  /** @type {Array<{ store: string, op: 'put', value: any }>} */
  const ops = [];

  for (const row of SAMPLE_DATASET) {
    const bKey = buildBrandKey(row.brandName);
    let brand = brandMap.get(bKey);
    if (!brand) {
      brand = { id: generateId(), name: row.brandName, nameKey: bKey, brandCode: row.brandCode, createdAt: now, updatedAt: now };
      brandMap.set(bKey, brand);
      ops.push({ store: 'brands', op: 'put', value: brand });
    }

    let drugClassId;
    if (row.drugClass) {
      const cKey = normalizeText(row.drugClass);
      let cls = classMap.get(cKey);
      if (!cls) {
        cls = { id: generateId(), label: row.drugClass, labelKey: cKey, aliases: [], createdAt: now, updatedAt: now };
        classMap.set(cKey, cls);
        ops.push({ store: 'drugClasses', op: 'put', value: cls });
      }
      drugClassId = cls.id;
    }

    let indicationId;
    if (row.indication) {
      const iKey = normalizeText(row.indication);
      let ind = indMap.get(iKey);
      if (!ind) {
        ind = { id: generateId(), label: row.indication, labelKey: iKey, aliases: [], createdAt: now, updatedAt: now };
        indMap.set(iKey, ind);
        ops.push({ store: 'indications', op: 'put', value: ind });
      }
      indicationId = ind.id;
    }

    const dedupeKey = buildVariantDedupeKey(row.brandName, row.strength, row.dosageForm);
    if (!variantKeys.has(dedupeKey)) {
      variantKeys.add(dedupeKey);
      const variant = {
        id: generateId(),
        brandId: brand.id,
        ...(row.strength ? { strength: row.strength } : {}),
        ...(row.dosageForm ? { dosageForm: row.dosageForm } : {}),
        ...(row.activeIngredient ? { activeIngredient: row.activeIngredient } : {}),
        ...(drugClassId ? { drugClassId } : {}),
        ...(indicationId ? { indicationId } : {}),
        refrigerated: Boolean(row.refrigerated),
        source: 'sample',
        activeDedupeKey: dedupeKey,
        createdAt: now,
        updatedAt: now
      };
      const broadCategory = resolveBroadCategory({
        drugClassLabel: row.drugClass,
        dosageForm: row.dosageForm,
        indicationLabel: row.indication,
        activeIngredient: row.activeIngredient
      });
      ops.push({ store: 'variants', op: 'put', value: variant });
      ops.push({
        store: 'drugs',
        op: 'put',
        value: {
          ...variant,
          brandName: brand.name,
          ...(brand.brandCode ? { brandCode: brand.brandCode } : {}),
          ...(row.drugClass ? { drugClassLabel: row.drugClass } : {}),
          ...(row.indication ? { indicationLabel: row.indication } : {}),
          ...(broadCategory ? { broadCategory } : {}),
          category: 'drug',
          forceComplete: false
        }
      });
    }
  }

  ops.push({ store: 'auditLog', op: 'put', value: { id: generateId(), action: 'LOAD_SAMPLE', ts: now } });
  await runAtomicBatch(['brands', 'variants', 'drugs', 'drugClasses', 'indications', 'auditLog'], ops);
}

export async function removeSampleDataset() {
  const [brands, variants] = await Promise.all([getAll('brands'), getAll('variants')]);
  const sampleVariants = variants.filter((v) => v.source === 'sample');
  const sampleBrandIds = new Set(sampleVariants.map((v) => v.brandId));
  const remainingBrandIds = new Set(variants.filter((v) => v.source !== 'sample').map((v) => v.brandId));

  /** @type {Array<{ store: string, op: 'delete' | 'put', key?: string, value?: any }>} */
  const ops = [];
  for (const v of sampleVariants) {
    ops.push({ store: 'variants', op: 'delete', key: v.id });
    ops.push({ store: 'drugs', op: 'delete', key: v.id });
  }
  for (const b of brands) {
    if (sampleBrandIds.has(b.id) && !remainingBrandIds.has(b.id)) {
      ops.push({ store: 'brands', op: 'delete', key: b.id });
    }
  }
  ops.push({ store: 'auditLog', op: 'put', value: { id: generateId(), action: 'REMOVE_SAMPLE', ts: Date.now() } });
  await runAtomicBatch(['brands', 'variants', 'drugs', 'auditLog'], ops);
}

export async function getSetting(key, fallback) {
  const all = await getAll('settings');
  const found = all.find((s) => s.key === key);
  return found ? found.value : fallback;
}

export async function setSetting(key, value) {
  await putOne('settings', { key, value, updatedAt: Date.now() });
}
