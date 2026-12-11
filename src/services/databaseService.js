// @ts-check
import { getAll, getByIndex, getOne, putOne, runAtomicBatch, getDbGeneration, clearStores, STORE_NAMES } from '../data/db.js';
import { cleanOptionalField, generateId, normalizeText } from '../domain/normalize.js';
import { buildScopedBrandKey, buildScopedDedupeKey, validateBrandCode } from '../domain/identity.js';
import { getMissingFields, needsImageFix } from '../domain/search.js';
import { buildGoogleImagesUrl } from '../domain/imageAudit.js';
import { resolveBroadCategory, normalizeBroadCategory } from '../domain/categories.js';
import { buildLasaIndex, computeDrugsRevision } from '../domain/lasa.js';
import { processImageBytes } from './importService.js';
import { getSetting, setSetting } from '../data/repositories.js';

const DEDUPE_KEY_VERSION = 2; // v2: unit aliases (gm -> g, µg -> mcg) are normalised before comparison

/** @type {{ gen: number, data: { items: any[], brands: any[], classes: any[], indications: any[] } } | null} */
let memLibCache = null;
/** @type {{ revision: string, pairsById: Record<string, Array<{ id: string, brandName: string, score: number }>> } | null} */
let memLasaCache = null;

export function invalidateLibraryCache() {
  memLibCache = null;
  memLasaCache = null;
}

/**
 * Project an enriched item onto a compact text-only record for the `drugs` store (never Blobs).
 * @param {any} item
 */
function toDrugRecord(item) {
  return {
    id: item.id,
    brandId: item.brandId,
    brandName: item.brandName,
    ...(item.brandCode ? { brandCode: item.brandCode } : {}),
    ...(item.cosmeticBrand ? { cosmeticBrand: item.cosmeticBrand } : {}),
    ...(item.subLine ? { subLine: item.subLine } : {}),
    ...(item.strength ? { strength: item.strength } : {}),
    ...(item.dosageForm ? { dosageForm: item.dosageForm } : {}),
    ...(item.activeIngredient ? { activeIngredient: item.activeIngredient } : {}),
    ...(item.drugClassId ? { drugClassId: item.drugClassId } : {}),
    ...(item.drugClassLabel ? { drugClassLabel: item.drugClassLabel } : {}),
    ...(item.targetType ? { targetType: item.targetType } : {}),
    ...(item.indicationId ? { indicationId: item.indicationId } : {}),
    ...(item.indicationLabel ? { indicationLabel: item.indicationLabel } : {}),
    ...(item.counselingTip ? { counselingTip: item.counselingTip } : {}),
    ...(item.manufacturer ? { manufacturer: item.manufacturer } : {}),
    ...(item.batch ? { batch: item.batch } : {}),
    ...(item.broadCategory ? { broadCategory: item.broadCategory } : {}),
    category: item.category || 'drug',
    refrigerated: Boolean(item.refrigerated),
    forceComplete: Boolean(item.forceComplete),
    bookmarked: Boolean(item.bookmarked),
    ...(item.notes ? { notes: String(item.notes) } : {}),
    ...(item.imageId ? { imageId: item.imageId } : {}),
    ...(item.imageFilename ? { imageFilename: item.imageFilename } : {}),
    ...(item.imageStatus ? { imageStatus: item.imageStatus } : {}),
    ...(item.flagReason ? { flagReason: item.flagReason } : {}),
    ...(item.aiImageStatus ? { aiImageStatus: item.aiImageStatus } : {}),
    ...(item.aiConfidence !== undefined && item.aiConfidence !== null ? { aiConfidence: item.aiConfidence } : {}),
    ...(item.aiDetectedText ? { aiDetectedText: item.aiDetectedText } : {}),
    ...(item.aiReason ? { aiReason: item.aiReason } : {}),
    ...(item.aiAuditedAt ? { aiAuditedAt: item.aiAuditedAt } : {}),
    ...(item.activeDedupeKey ? { activeDedupeKey: item.activeDedupeKey } : {}),
    ...(item.source ? { source: item.source } : {}),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt
  };
}

/**
 * One-time migration: recompute activeDedupeKey for active variants after the normalisation rules
 * changed, so "1 gm" saved earlier still matches "1 g" on the next import.
 * On a collision the older key is kept (nothing is hidden or merged automatically).
 */
export async function rekeyVariantsIfNeeded() {
  if ((await getSetting('dedupeKeyVersion', 1)) >= DEDUPE_KEY_VERSION) return { changed: 0 };
  const [brands, variants] = await Promise.all([getAll('brands'), getAll('variants')]);
  const brandById = new Map(brands.map((b) => [b.id, b]));
  const taken = new Set(variants.filter((v) => !v.deletedAt).map((v) => v.activeDedupeKey));
  const ops = [];
  for (const v of variants) {
    if (v.deletedAt) continue;
    const brand = brandById.get(v.brandId);
    if (!brand) continue;
    const next = buildScopedDedupeKey(brand.name, v.strength, v.dosageForm, v.category || 'drug', v.cosmeticBrand || brand.cosmeticBrand || '');
    if (next === v.activeDedupeKey || taken.has(next)) continue;
    taken.delete(v.activeDedupeKey);
    taken.add(next);
    ops.push({ store: 'variants', op: 'put', value: { ...v, activeDedupeKey: next } });
  }
  if (ops.length) await runAtomicBatch(['variants'], ops);
  await setSetting('dedupeKeyVersion', DEDUPE_KEY_VERSION);
  return { changed: ops.length };
}

/**
 * Ensure the lightweight text-only `drugs` store mirrors all active variants after v1->v2 upgrade or restore.
 */
export async function syncDrugsStoreIfNeeded() {
  const [{ items }, existingDrugs] = await Promise.all([getEnrichedLibrary(), getAll('drugs')]);
  const existingById = new Map(existingDrugs.map((d) => [d.id, d]));
  const activeIds = new Set(items.map((it) => it.id));

  /** @type {Array<{ store: string, op: 'put' | 'delete', value?: any, key?: string }>} */
  const deletes = [];
  for (const d of existingDrugs) {
    if (!activeIds.has(d.id)) deletes.push({ store: 'drugs', op: 'delete', key: d.id });
  }

  /** @type {Array<{ store: string, op: 'put' | 'delete', value?: any, key?: string }>} */
  const puts = [];
  for (const it of items) {
    const cur = existingById.get(it.id);
    if (
      !cur ||
      cur.updatedAt !== it.updatedAt ||
      cur.brandName !== it.brandName ||
      cur.category !== it.category ||
      cur.brandCode !== it.brandCode ||
      cur.cosmeticBrand !== it.cosmeticBrand ||
      cur.subLine !== it.subLine ||
      cur.targetType !== it.targetType ||
      cur.counselingTip !== it.counselingTip ||
      cur.manufacturer !== it.manufacturer ||
      cur.batch !== it.batch ||
      cur.broadCategory !== it.broadCategory ||
      cur.imageId !== it.imageId ||
      cur.imageFilename !== it.imageFilename ||
      cur.imageStatus !== it.imageStatus ||
      cur.flagReason !== it.flagReason ||
      cur.aiImageStatus !== it.aiImageStatus ||
      cur.aiReason !== it.aiReason ||
      cur.aiConfidence !== it.aiConfidence ||
      cur.aiDetectedText !== it.aiDetectedText ||
      cur.aiAuditedAt !== it.aiAuditedAt ||
      cur.drugClassLabel !== it.drugClassLabel ||
      cur.indicationLabel !== it.indicationLabel ||
      cur.forceComplete !== it.forceComplete ||
      Boolean(cur.bookmarked) !== Boolean(it.bookmarked) ||
      (cur.notes || '') !== (it.notes || '') ||
      cur.activeDedupeKey !== it.activeDedupeKey
    ) {
      puts.push({ store: 'drugs', op: 'put', value: toDrugRecord(it) });
    }
  }

  const ops = [...deletes, ...puts];
  if (ops.length) await runAtomicBatch(['drugs'], ops);
  return { synced: ops.length };
}

export async function getEnrichedLibrary() {
  const gen = getDbGeneration();
  if (memLibCache && memLibCache.gen === gen) {
    return memLibCache.data;
  }

  const [brands, variants, classes, indications] = await Promise.all([
    getAll('brands'),
    getAll('variants'),
    getAll('drugClasses'),
    getAll('indications')
  ]);

  const brandMap = new Map(brands.map((b) => [b.id, b]));
  const classMap = new Map(classes.map((c) => [c.id, c]));
  const indMap = new Map(indications.map((i) => [i.id, i]));

  const items = variants
    .filter((v) => !v.deletedAt)
    .map((v) => {
      const brand = brandMap.get(v.brandId);
      if (!brand || brand.deletedAt) return null;
      const cls = v.drugClassId ? classMap.get(v.drugClassId) : null;
      const ind = v.indicationId ? indMap.get(v.indicationId) : null;
      const drugClassLabel = cls ? cls.label : undefined;
      const indicationLabel = ind ? ind.label : undefined;
      const cosmeticBrand = v.cosmeticBrand || brand.cosmeticBrand || '';
      const category = v.category || 'drug';
      const broadCategory = resolveBroadCategory({
        category,
        broadCategory: v.broadCategory,
        drugClassLabel,
        targetType: v.targetType,
        dosageForm: v.dosageForm,
        indicationLabel,
        activeIngredient: v.activeIngredient
      });
      const enriched = {
        ...v,
        brandName: brand.name,
        category,
        brandCode: v.brandCode || brand.brandCode,
        cosmeticBrand,
        subLine: v.subLine || '',
        targetType: v.targetType || (category === 'cosmetic' && drugClassLabel ? drugClassLabel : ''),
        counselingTip: v.counselingTip || '',
        manufacturer: v.manufacturer || '',
        batch: v.batch || '',
        drugClassLabel,
        indicationLabel,
        broadCategory,
        forceComplete: Boolean(v.forceComplete),
        bookmarked: Boolean(v.bookmarked),
        notes: v.notes ? String(v.notes) : ''
      };
      return {
        ...enriched,
        missing: getMissingFields(enriched)
      };
    })
    .filter(Boolean);

  const data = { items, brands: brands.filter((b) => !b.deletedAt), classes, indications };
  memLibCache = { gen: getDbGeneration(), data };
  return data;
}

/**
 * Retrieve cached LASA look-alike pairs from memory/IndexedDB, computing & persisting only when catalog changed.
 * @param {any[]} [itemsOpt]
 */
export async function getLasaIndex(itemsOpt) {
  const items = itemsOpt || (await getEnrichedLibrary()).items;
  const rev = computeDrugsRevision(items);
  if (memLasaCache && memLasaCache.revision === rev) {
    return memLasaCache;
  }
  const stored = await getOne('lasaCache', 'default');
  if (stored && stored.revision === rev && stored.pairsById) {
    memLasaCache = stored;
    return stored;
  }
  const built = buildLasaIndex(items);
  await putOne('lasaCache', { id: 'default', ...built, updatedAt: Date.now() });
  memLasaCache = built;
  return built;
}

export async function saveVariant(input) {
  const brandName = (input.brandName || '').trim();
  if (!brandName) return { ok: false, error: 'الاسم التجاري (Brand Name) مطلوب.' };

  const now = Date.now();
  const [brands, variants, classes, indications] = await Promise.all([
    getAll('brands'),
    getAll('variants'),
    getAll('drugClasses'),
    getAll('indications')
  ]);

  const existing = input.id ? variants.find((v) => v.id === input.id) : null;
  const category = input.category !== undefined ? (input.category === 'cosmetic' ? 'cosmetic' : 'drug') : (existing?.category === 'cosmetic' ? 'cosmetic' : 'drug');
  const activeBrands = brands.filter((b) => !b.deletedAt);
  const codeClean = cleanOptionalField(input.brandCode).value;
  const cosmeticBrand = input.cosmeticBrand !== undefined
    ? cleanOptionalField(input.cosmeticBrand).value
    : cleanOptionalField(existing?.cosmeticBrand).value;

  const bKey = buildScopedBrandKey(brandName, category, cosmeticBrand || '');
  if (category === 'drug') {
    const brandsForCodeCheck = existing
      ? activeBrands.map((b) => (b.nameKey === bKey && b.id === existing.brandId ? { ...b, brandCode: codeClean } : b))
      : activeBrands;
    const codeCheck = validateBrandCode(brandsForCodeCheck, brandName, codeClean);
    if (!codeCheck.ok) {
      const msg = codeCheck.reason === 'CODE_ON_OTHER_BRAND'
        ? `الكود (${codeClean}) مستخدم بالفعل لدواء آخر: ${codeCheck.conflictWith}`
        : `هذا البراند له كود آخر مسجل: ${codeCheck.conflictWith}`;
      return { ok: false, error: msg };
    }
  }

  const strength = cleanOptionalField(input.strength).value;
  const dosageForm = cleanOptionalField(input.dosageForm).value;
  const activeIngredient = cleanOptionalField(input.activeIngredient).value;
  const targetType = input.targetType !== undefined
    ? cleanOptionalField(input.targetType).value
    : cleanOptionalField(existing?.targetType).value;
  const classLabel = cleanOptionalField(input.drugClassLabel).value || (category === 'cosmetic' ? targetType : undefined);
  const indLabel = cleanOptionalField(input.indicationLabel).value;
  const broadCat = normalizeBroadCategory(cleanOptionalField(input.broadCategory).value);
  const subLine = input.subLine !== undefined
    ? cleanOptionalField(input.subLine).value
    : cleanOptionalField(existing?.subLine).value;
  const counselingTip = input.counselingTip !== undefined
    ? cleanOptionalField(input.counselingTip).value
    : cleanOptionalField(existing?.counselingTip).value;
  const manufacturer = input.manufacturer !== undefined
    ? cleanOptionalField(input.manufacturer).value
    : cleanOptionalField(existing?.manufacturer).value;
  const batch = input.batch !== undefined
    ? cleanOptionalField(input.batch).value
    : cleanOptionalField(existing?.batch).value;

  const dedupeKey = buildScopedDedupeKey(brandName, strength, dosageForm, category, cosmeticBrand || '');
  const dup = variants.find((v) => !v.deletedAt && v.activeDedupeKey === dedupeKey && v.id !== input.id);
  if (dup) {
    return { ok: false, error: 'يوجد صنف مطابق تماماً بنفس الاسم والتركيز والشكل الصيدلي.' };
  }

  const ops = [];
  let brand = activeBrands.find((b) => b.nameKey === bKey);
  if (!brand) {
    brand = {
      id: generateId(),
      name: brandName,
      nameKey: bKey,
      ...(codeClean ? { brandCode: codeClean } : {}),
      ...(cosmeticBrand ? { cosmeticBrand } : {}),
      createdAt: now,
      updatedAt: now
    };
    ops.push({ store: 'brands', op: 'put', value: brand });
  } else if (existing && brand.id === existing.brandId && ((brand.brandCode || undefined) !== codeClean || (brand.cosmeticBrand || undefined) !== cosmeticBrand)) {
    const nextBrand = { ...brand, updatedAt: now };
    if (codeClean) nextBrand.brandCode = codeClean;
    else delete nextBrand.brandCode;
    if (cosmeticBrand) nextBrand.cosmeticBrand = cosmeticBrand;
    else delete nextBrand.cosmeticBrand;
    brand = nextBrand;
    ops.push({ store: 'brands', op: 'put', value: brand });
  } else if ((codeClean && !brand.brandCode) || (cosmeticBrand && !brand.cosmeticBrand)) {
    brand = {
      ...brand,
      ...(codeClean && !brand.brandCode ? { brandCode: codeClean } : {}),
      ...(cosmeticBrand && !brand.cosmeticBrand ? { cosmeticBrand } : {}),
      updatedAt: now
    };
    ops.push({ store: 'brands', op: 'put', value: brand });
  }

  let drugClassId;
  if (classLabel) {
    const cKey = normalizeText(classLabel);
    let cls = classes.find((c) => c.labelKey === cKey);
    if (!cls) {
      cls = { id: generateId(), label: classLabel, labelKey: cKey, aliases: [], createdAt: now, updatedAt: now };
      ops.push({ store: 'drugClasses', op: 'put', value: cls });
    }
    drugClassId = cls.id;
  }

  let indicationId;
  if (indLabel) {
    const iKey = normalizeText(indLabel);
    let ind = indications.find((i) => i.labelKey === iKey);
    if (!ind) {
      ind = { id: generateId(), label: indLabel, labelKey: iKey, aliases: [], createdAt: now, updatedAt: now };
      ops.push({ store: 'indications', op: 'put', value: ind });
    }
    indicationId = ind.id;
  }

  // Optional new/replacement picture (File from the form). The old image becomes an orphan
  // that the health check can clean up.
  let imageId = existing?.imageId;
  let imageFilename = existing?.imageFilename;
  let imageChanged = false;
  if (input.imageFile && input.imageFile.size > 0) {
    const fname = ((input.imageFile.name || 'upload').split('/').pop() || 'upload').toLowerCase();
    const bytes = new Uint8Array(await input.imageFile.arrayBuffer());
    const img = await processImageBytes(bytes, input.imageFile.name || 'upload');
    // images.sha256 is a UNIQUE index: reuse the stored picture if the same file was uploaded before.
    const same = await getByIndex('images', 'sha256', img.sha256);
    if (same) {
      imageChanged = same.id !== existing?.imageId;
      imageId = same.id;
    } else {
      imageChanged = true;
      ops.push({ store: 'images', op: 'put', value: img });
      imageId = img.id;
    }
    imageFilename = fname;
  }

  const forceComplete = input.forceComplete !== undefined ? Boolean(input.forceComplete) : Boolean(existing?.forceComplete);
  const bookmarked = input.bookmarked !== undefined ? Boolean(input.bookmarked) : Boolean(existing?.bookmarked);
  const notes = input.notes !== undefined ? String(input.notes || '').trim() : String(existing?.notes || '').trim();

  const resolvedBroad = resolveBroadCategory({
    category,
    broadCategory: broadCat,
    drugClassLabel: classLabel,
    targetType,
    dosageForm,
    indicationLabel: indLabel,
    activeIngredient
  });

  const preservedImageFields = imageChanged
    ? {
        imageStatus: 'ok',
        flagReason: '',
        aiImageStatus: 'unchecked',
        aiConfidence: null,
        aiDetectedText: '',
        aiReason: '',
        aiAuditedAt: null
      }
    : {
        ...(existing?.imageStatus ? { imageStatus: existing.imageStatus } : {}),
        ...(existing?.flagReason ? { flagReason: existing.flagReason } : {}),
        ...(existing?.aiImageStatus ? { aiImageStatus: existing.aiImageStatus } : {}),
        ...(existing?.aiConfidence !== undefined && existing?.aiConfidence !== null ? { aiConfidence: existing.aiConfidence } : {}),
        ...(existing?.aiDetectedText ? { aiDetectedText: existing.aiDetectedText } : {}),
        ...(existing?.aiReason ? { aiReason: existing.aiReason } : {}),
        ...(existing?.aiAuditedAt ? { aiAuditedAt: existing.aiAuditedAt } : {})
      };

  const variant = {
    id: existing ? existing.id : generateId(),
    brandId: brand.id,
    ...(codeClean ? { brandCode: codeClean } : {}),
    ...(cosmeticBrand ? { cosmeticBrand } : {}),
    ...(subLine ? { subLine } : {}),
    ...(strength ? { strength } : {}),
    ...(dosageForm ? { dosageForm } : {}),
    ...(activeIngredient ? { activeIngredient } : {}),
    ...(drugClassId ? { drugClassId } : {}),
    ...(targetType ? { targetType } : {}),
    ...(indicationId ? { indicationId } : {}),
    ...(counselingTip ? { counselingTip } : {}),
    ...(manufacturer ? { manufacturer } : {}),
    ...(batch ? { batch } : {}),
    ...(resolvedBroad ? { broadCategory: resolvedBroad } : {}),
    ...(imageId ? { imageId } : {}),
    ...(imageFilename ? { imageFilename } : {}),
    ...preservedImageFields,
    category,
    refrigerated: Boolean(input.refrigerated),
    forceComplete,
    bookmarked,
    ...(notes ? { notes } : {}),
    source: existing ? existing.source : 'manual',
    activeDedupeKey: dedupeKey,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now
  };

  const drugRow = toDrugRecord({
    ...variant,
    brandName: brand.name,
    brandCode: codeClean || brand.brandCode,
    drugClassLabel: classLabel,
    indicationLabel: indLabel,
    broadCategory: resolvedBroad
  });

  ops.push({ store: 'variants', op: 'put', value: variant });
  ops.push({ store: 'drugs', op: 'put', value: drugRow });
  ops.push({ store: 'auditLog', op: 'put', value: { id: generateId(), action: existing ? 'EDIT_VARIANT' : 'ADD_VARIANT', targetId: variant.id, ts: now } });

  await runAtomicBatch(['brands', 'variants', 'drugs', 'drugClasses', 'indications', 'images', 'auditLog'], ops);
  invalidateLibraryCache();
  return { ok: true, data: variant };
}

export async function toggleVariantBookmark(variantId, forceValue) {
  const variants = await getAll('variants');
  const v = variants.find((x) => x.id === variantId && !x.deletedAt);
  if (!v) return { ok: false, error: 'الصنف غير موجود.' };
  const now = Date.now();
  const bookmarked = forceValue !== undefined ? Boolean(forceValue) : !Boolean(v.bookmarked);
  const updated = { ...v, bookmarked, updatedAt: now };
  const ops = [
    { store: 'variants', op: 'put', value: updated },
    { store: 'auditLog', op: 'put', value: { id: generateId(), action: 'TOGGLE_BOOKMARK', targetId: variantId, ts: now } }
  ];
  const existingDrug = await getOne('drugs', variantId);
  if (existingDrug) {
    ops.push({ store: 'drugs', op: 'put', value: { ...existingDrug, bookmarked, updatedAt: now } });
  }
  await runAtomicBatch(['variants', 'drugs', 'auditLog'], ops);
  invalidateLibraryCache();
  return { ok: true, bookmarked, data: updated };
}

export async function saveVariantNote(variantId, noteText) {
  const variants = await getAll('variants');
  const v = variants.find((x) => x.id === variantId && !x.deletedAt);
  if (!v) return { ok: false, error: 'الصنف غير موجود.' };
  const now = Date.now();
  const notes = String(noteText ?? '').trim();
  const updated = { ...v, updatedAt: now };
  if (notes) updated.notes = notes;
  else delete updated.notes;

  const ops = [
    { store: 'variants', op: 'put', value: updated },
    { store: 'auditLog', op: 'put', value: { id: generateId(), action: 'SAVE_NOTE', targetId: variantId, ts: now } }
  ];
  const existingDrug = await getOne('drugs', variantId);
  if (existingDrug) {
    const nextDrug = { ...existingDrug, updatedAt: now };
    if (notes) nextDrug.notes = notes;
    else delete nextDrug.notes;
    ops.push({ store: 'drugs', op: 'put', value: nextDrug });
  }
  await runAtomicBatch(['variants', 'drugs', 'auditLog'], ops);
  invalidateLibraryCache();
  return { ok: true, notes, data: updated };
}

export async function setVariantForceComplete(variantId, forceComplete) {
  const variants = await getAll('variants');
  const v = variants.find((x) => x.id === variantId && !x.deletedAt);
  if (!v) return { ok: false, error: 'الصنف غير موجود.' };
  const now = Date.now();
  const updated = { ...v, forceComplete: Boolean(forceComplete), updatedAt: now };
  const ops = [
    { store: 'variants', op: 'put', value: updated },
    { store: 'auditLog', op: 'put', value: { id: generateId(), action: 'TOGGLE_FORCE_COMPLETE', targetId: variantId, ts: now } }
  ];
  const existingDrug = await getOne('drugs', variantId);
  if (existingDrug) {
    ops.push({ store: 'drugs', op: 'put', value: { ...existingDrug, forceComplete: Boolean(forceComplete), updatedAt: now } });
  }
  await runAtomicBatch(['variants', 'drugs', 'auditLog'], ops);
  invalidateLibraryCache();
  return { ok: true, data: updated };
}

export async function softDeleteVariant(variantId) {
  const variants = await getAll('variants');
  const v = variants.find((x) => x.id === variantId);
  if (!v) return { ok: false, error: 'الصنف غير موجود.' };

  const now = Date.now();
  const updated = { ...v, deletedAt: now, activeDedupeKey: `trash:${v.id}:${now}`, updatedAt: now };
  await runAtomicBatch(['variants', 'drugs', 'auditLog'], [
    { store: 'variants', op: 'put', value: updated },
    { store: 'drugs', op: 'delete', key: v.id },
    { store: 'auditLog', op: 'put', value: { id: generateId(), action: 'SOFT_DELETE', targetId: v.id, ts: now } }
  ]);
  invalidateLibraryCache();
  return { ok: true, data: updated };
}

export async function restoreVariant(variantId) {
  const [brands, variants, classes, indications] = await Promise.all([
    getAll('brands'), getAll('variants'), getAll('drugClasses'), getAll('indications')
  ]);
  const v = variants.find((x) => x.id === variantId);
  if (!v) return { ok: false, error: 'الصنف غير موجود في سلة المهملات.' };
  const brand = brands.find((b) => b.id === v.brandId);
  if (!brand) return { ok: false, error: 'البراند الأصلي غير موجود.' };

  const newKey = buildScopedDedupeKey(brand.name, v.strength, v.dosageForm, v.category || 'drug', v.cosmeticBrand || brand.cosmeticBrand || '');
  const conflict = variants.find((x) => !x.deletedAt && x.activeDedupeKey === newKey);
  if (conflict) return { ok: false, error: 'لا يمكن الاستعادة: يوجد صنف نشط بنفس الاسم والتركيز والشكل.' };

  const now = Date.now();
  const restored = { ...v, activeDedupeKey: newKey, updatedAt: now };
  delete restored.deletedAt;

  const drugClassLabel = restored.drugClassId ? classes.find((c) => c.id === restored.drugClassId)?.label : undefined;
  const indicationLabel = restored.indicationId ? indications.find((i) => i.id === restored.indicationId)?.label : undefined;
  const broadCategory = resolveBroadCategory({
    category: restored.category || 'drug',
    broadCategory: restored.broadCategory,
    drugClassLabel,
    targetType: restored.targetType,
    dosageForm: restored.dosageForm,
    indicationLabel,
    activeIngredient: restored.activeIngredient
  });
  const drugRow = toDrugRecord({
    ...restored,
    brandName: brand.name,
    brandCode: restored.brandCode || brand.brandCode,
    cosmeticBrand: restored.cosmeticBrand || brand.cosmeticBrand,
    drugClassLabel,
    indicationLabel,
    broadCategory
  });

  await runAtomicBatch(['variants', 'drugs', 'auditLog'], [
    { store: 'variants', op: 'put', value: restored },
    { store: 'drugs', op: 'put', value: drugRow },
    { store: 'auditLog', op: 'put', value: { id: generateId(), action: 'RESTORE_VARIANT', targetId: v.id, ts: now } }
  ]);
  invalidateLibraryCache();
  return { ok: true, data: restored };
}

export async function permanentDeleteVariant(variantId) {
  const now = Date.now();
  await runAtomicBatch(['variants', 'drugs', 'auditLog'], [
    { store: 'variants', op: 'delete', key: variantId },
    { store: 'drugs', op: 'delete', key: variantId },
    { store: 'auditLog', op: 'put', value: { id: generateId(), action: 'PERM_DELETE', targetId: variantId, ts: now } }
  ]);
  invalidateLibraryCache();
  return { ok: true };
}

export async function getTrashItems() {
  const [brands, variants] = await Promise.all([getAll('brands'), getAll('variants')]);
  const brandMap = new Map(brands.map((b) => [b.id, b]));
  return variants
    .filter((v) => Boolean(v.deletedAt))
    .map((v) => ({ ...v, brandName: brandMap.get(v.brandId)?.name || 'Unknown' }))
    .sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
}

export async function renameTaxonomy(store, id, newLabel) {
  const clean = newLabel.trim();
  if (!clean) return { ok: false, error: 'الاسم الجديد مطلوب.' };
  const list = await getAll(store);
  const target = list.find((x) => x.id === id);
  if (!target) return { ok: false, error: 'العنصر غير موجود.' };
  const newKey = normalizeText(clean);
  if (list.some((x) => x.id !== id && x.labelKey === newKey)) {
    return { ok: false, error: 'يوجد تصنيف آخر بنفس الاسم بالفعل.' };
  }
  const now = Date.now();
  const ops = [
    { store, op: 'put', value: { ...target, label: clean, labelKey: newKey, updatedAt: now } },
    { store: 'auditLog', op: 'put', value: { id: generateId(), action: 'RENAME_TAXONOMY', targetId: id, ts: now } }
  ];
  const drugs = await getAll('drugs');
  for (const d of drugs) {
    if (store === 'drugClasses' && d.drugClassId === id) {
      ops.push({
        store: 'drugs',
        op: 'put',
        value: {
          ...d,
          drugClassLabel: clean,
          broadCategory: resolveBroadCategory({ ...d, drugClassLabel: clean }),
          updatedAt: now
        }
      });
    } else if (store === 'indications' && d.indicationId === id) {
      ops.push({
        store: 'drugs',
        op: 'put',
        value: {
          ...d,
          indicationLabel: clean,
          broadCategory: resolveBroadCategory({ ...d, indicationLabel: clean }),
          updatedAt: now
        }
      });
    }
  }
  await runAtomicBatch([store, 'drugs', 'auditLog'], ops);
  invalidateLibraryCache();
  return { ok: true };
}

/**
 * Full factory reset: wipes all IndexedDB stores, localStorage, sessionStorage, and non-shell caches.
 */
export async function clearAllAppData() {
  invalidateLibraryCache();
  await clearStores(STORE_NAMES);
  try {
    if (typeof localStorage !== 'undefined') localStorage.clear();
  } catch {}
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear();
  } catch {}
  if (typeof caches !== 'undefined') {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !k.startsWith('pharmtrainer-v')).map((k) => caches.delete(k)));
    } catch {}
  }
  return { ok: true };
}

export async function flagVariantImage(variantId, reason = '') {
  const variants = await getAll('variants');
  const v = variants.find((x) => !x.deletedAt && x.id === variantId);
  if (!v) return { ok: false, error: 'الصنف غير موجود.' };

  const now = Date.now();
  const cleanReason = String(reason || '').trim();
  const updated = { ...v, imageStatus: 'flagged', flagReason: cleanReason, updatedAt: now };

  const [existingDrug, existingImg] = await Promise.all([
    getOne('drugs', variantId),
    v.imageId ? getOne('images', v.imageId) : Promise.resolve(null)
  ]);

  const ops = [
    { store: 'variants', op: 'put', value: updated },
    { store: 'auditLog', op: 'put', value: { id: generateId(), action: 'FLAG_IMAGE', targetId: variantId, ts: now } }
  ];
  if (existingDrug) {
    ops.push({
      store: 'drugs',
      op: 'put',
      value: { ...existingDrug, imageStatus: 'flagged', flagReason: cleanReason, updatedAt: now }
    });
  }
  if (existingImg) {
    ops.push({
      store: 'images',
      op: 'put',
      value: { ...existingImg, imageStatus: 'flagged' }
    });
  }

  await runAtomicBatch(['variants', 'drugs', 'images', 'auditLog'], ops);
  invalidateLibraryCache();
  return { ok: true, data: updated };
}

export async function verifyVariantImage(variantId) {
  const variants = await getAll('variants');
  const v = variants.find((x) => !x.deletedAt && x.id === variantId);
  if (!v) return { ok: false, error: 'الصنف غير موجود.' };

  const now = Date.now();
  const nextAiStatus = v.aiImageStatus === 'suspect' ? 'verified' : v.aiImageStatus;
  const updated = {
    ...v,
    imageStatus: 'verified',
    flagReason: '',
    ...(nextAiStatus ? { aiImageStatus: nextAiStatus } : {}),
    updatedAt: now
  };

  const [existingDrug, existingImg] = await Promise.all([
    getOne('drugs', variantId),
    v.imageId ? getOne('images', v.imageId) : Promise.resolve(null)
  ]);

  const ops = [
    { store: 'variants', op: 'put', value: updated },
    { store: 'auditLog', op: 'put', value: { id: generateId(), action: 'VERIFY_IMAGE', targetId: variantId, ts: now } }
  ];
  if (existingDrug) {
    ops.push({
      store: 'drugs',
      op: 'put',
      value: {
        ...existingDrug,
        imageStatus: 'verified',
        flagReason: '',
        ...(nextAiStatus ? { aiImageStatus: nextAiStatus } : {}),
        updatedAt: now
      }
    });
  }
  if (existingImg) {
    ops.push({
      store: 'images',
      op: 'put',
      value: {
        ...existingImg,
        imageStatus: 'verified',
        ...(nextAiStatus ? { aiImageStatus: nextAiStatus } : {})
      }
    });
  }

  await runAtomicBatch(['variants', 'drugs', 'images', 'auditLog'], ops);
  invalidateLibraryCache();
  return { ok: true, data: updated };
}

export async function replaceVariantImage(variantId, fileOrBytes, filenameHint = '') {
  const variants = await getAll('variants');
  const v = variants.find((x) => !x.deletedAt && x.id === variantId);
  if (!v) return { ok: false, error: 'الصنف غير موجود.' };

  /** @type {Uint8Array} */
  let bytes;
  let rawName = filenameHint || 'replacement.webp';
  if (fileOrBytes instanceof Uint8Array) {
    bytes = fileOrBytes;
  } else if (fileOrBytes instanceof ArrayBuffer) {
    bytes = new Uint8Array(fileOrBytes);
  } else if (fileOrBytes && typeof fileOrBytes.arrayBuffer === 'function') {
    bytes = new Uint8Array(await fileOrBytes.arrayBuffer());
    rawName = filenameHint || fileOrBytes.name || rawName;
  } else {
    return { ok: false, error: 'ملف الصورة غير صالح.' };
  }

  if (!bytes || bytes.byteLength === 0) {
    return { ok: false, error: 'ملف الصورة فارغ.' };
  }

  const processed = await processImageBytes(bytes, rawName);
  const same = await getByIndex('images', 'sha256', processed.sha256);
  const imgRecord = same
    ? { ...same, imageStatus: 'verified', aiImageStatus: 'unchecked' }
    : { ...processed, imageStatus: 'verified', aiImageStatus: 'unchecked' };

  const oldImageId = v.imageId;
  const now = Date.now();
  const fname = (rawName.replace(/\\/g, '/').split('/').pop() || '').toLowerCase() || v.imageFilename;

  /** @type {Array<{ store: string, op: 'put' | 'delete', value?: any, key?: string }>} */
  const ops = [{ store: 'images', op: 'put', value: imgRecord }];

  if (oldImageId && oldImageId !== imgRecord.id && !variants.some((x) => x.id !== variantId && x.imageId === oldImageId)) {
    ops.push({ store: 'images', op: 'delete', key: oldImageId });
  }

  const updated = {
    ...v,
    imageId: imgRecord.id,
    ...(fname ? { imageFilename: fname } : {}),
    imageStatus: 'verified',
    flagReason: '',
    aiImageStatus: 'unchecked',
    aiConfidence: null,
    aiDetectedText: '',
    aiReason: '',
    aiAuditedAt: null,
    updatedAt: now
  };
  ops.push({ store: 'variants', op: 'put', value: updated });

  const existingDrug = await getOne('drugs', variantId);
  if (existingDrug) {
    ops.push({
      store: 'drugs',
      op: 'put',
      value: {
        ...existingDrug,
        imageId: imgRecord.id,
        ...(fname ? { imageFilename: fname } : {}),
        imageStatus: 'verified',
        flagReason: '',
        aiImageStatus: 'unchecked',
        aiConfidence: null,
        aiDetectedText: '',
        aiReason: '',
        aiAuditedAt: null,
        updatedAt: now
      }
    });
  }

  ops.push({ store: 'auditLog', op: 'put', value: { id: generateId(), action: 'REPLACE_IMAGE', targetId: variantId, ts: now } });

  await runAtomicBatch(['images', 'variants', 'drugs', 'auditLog'], ops);
  invalidateLibraryCache();
  return {
    ok: true,
    imageId: imgRecord.id,
    width: imgRecord.width || processed.width,
    height: imgRecord.height || processed.height,
    mimeType: imgRecord.displayBlob?.type || processed.displayBlob?.type || 'image/webp'
  };
}

export async function saveVariantImageAudit(variantId, audit) {
  const variants = await getAll('variants');
  const v = variants.find((x) => !x.deletedAt && x.id === variantId);
  if (!v) return { ok: false, error: 'الصنف غير موجود.' };

  const now = Date.now();
  const patch = {
    aiImageStatus: audit.aiImageStatus,
    aiConfidence: audit.confidence ?? null,
    aiDetectedText: String(audit.detectedText || ''),
    aiReason: String(audit.reason || ''),
    aiAuditedAt: now
  };
  const updated = { ...v, ...patch, updatedAt: now };

  const [existingDrug, existingImg] = await Promise.all([
    getOne('drugs', variantId),
    v.imageId ? getOne('images', v.imageId) : Promise.resolve(null)
  ]);

  const ops = [
    { store: 'variants', op: 'put', value: updated },
    { store: 'auditLog', op: 'put', value: { id: generateId(), action: 'AI_AUDIT_IMAGE', targetId: variantId, ts: now } }
  ];
  if (existingDrug) {
    ops.push({ store: 'drugs', op: 'put', value: { ...existingDrug, ...patch, updatedAt: now } });
  }
  if (existingImg) {
    ops.push({ store: 'images', op: 'put', value: { ...existingImg, ...patch } });
  }

  await runAtomicBatch(['variants', 'drugs', 'images', 'auditLog'], ops);
  invalidateLibraryCache();
  return { ok: true, data: updated };
}

export async function exportFlaggedImagesReport(format = 'json') {
  const { items } = await getEnrichedLibrary();
  const list = items.filter((it) => needsImageFix(it)).map((it) => ({
    id: it.id,
    brandName: it.brandName || '',
    strength: it.strength || '',
    dosageForm: it.dosageForm || '',
    activeIngredient: it.activeIngredient || '',
    imageFilename: it.imageFilename || '',
    imageStatus: it.imageStatus || 'ok',
    flagReason: it.flagReason || '',
    aiImageStatus: it.aiImageStatus || 'unchecked',
    aiConfidence: it.aiConfidence ?? null,
    aiDetectedText: it.aiDetectedText || '',
    aiReason: it.aiReason || '',
    googleSearchUrl: buildGoogleImagesUrl(it)
  }));

  const day = new Date().toISOString().slice(0, 10);
  if (format === 'txt') {
    const header = `PharmTrainer — قائمة الصور التي تحتاج تصحيح (${list.length} صنف) — ${day}\n${'='.repeat(60)}\n`;
    const body = list.length === 0
      ? 'لا توجد صور تحتاج تصحيح حالياً.\n'
      : list.map((r, i) => [
          `${i + 1}. ${r.brandName}${r.strength ? ` (${r.strength})` : ''}${r.dosageForm ? ` — ${r.dosageForm}` : ''}`,
          `   المادة الفعالة: ${r.activeIngredient || '-'} | الملف: ${r.imageFilename || '-'}`,
          `   الحالة: ${r.imageStatus} | فحص AI: ${r.aiImageStatus}${r.aiReason ? ` (${r.aiReason})` : ''}${r.flagReason ? ` | سبب البلاغ: ${r.flagReason}` : ''}`,
          `   Google Images: ${r.googleSearchUrl}`
        ].join('\n')).join('\n\n');
    return {
      filename: `pharmtrainer-images-to-fix-${day}.txt`,
      mimeType: 'text/plain;charset=utf-8',
      content: header + body,
      count: list.length
    };
  }

  return {
    filename: `pharmtrainer-images-to-fix-${day}.json`,
    mimeType: 'application/json;charset=utf-8',
    content: JSON.stringify({ exportedAt: new Date().toISOString(), count: list.length, items: list }, null, 2),
    count: list.length
  };
}

