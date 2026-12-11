// @ts-check
import { getAll, getAllKeys, getIndexEntries, putOne, runAtomicBatch, clearStores } from '../data/db.js';
import { getSetting, setSetting } from '../data/repositories.js';
import { readZip } from '../data/zipCodec.js';
import { processImage } from '../data/imageProcessor.js';
import { parseXlsx, parseCsv, parseJsonRows } from '../data/xlsxReader.js';
import { planImport } from '../domain/importPlanner.js';
import { generateId, normalizeText } from '../domain/normalize.js';
import { buildScopedBrandKey } from '../domain/identity.js';
import { resolveBroadCategory } from '../domain/categories.js';
import { buildLasaIndex } from '../domain/lasa.js';
import { getMissingFields } from '../domain/search.js';

const IMAGE_CHUNK_SIZE = 25;

async function sha256Hex(uint8) {
  const hash = await crypto.subtle.digest('SHA-256', uint8);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function extractCleanZipEntry(rawKey) {
  const norm = String(rawKey || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.endsWith('/')) return null;
  if (norm.startsWith('__MACOSX/') || norm.includes('/__MACOSX/')) return null;
  const base = norm.split('/').pop() || '';
  if (!base || base.startsWith('.') || base.startsWith('._') || base.toLowerCase() === 'thumbs.db') return null;
  return { norm, lower: norm.toLowerCase(), base, baseLower: base.toLowerCase() };
}

function stemOf(filename) {
  return String(filename || '').replace(/\.[^.]+$/, '').toLowerCase();
}

export async function processImageBytes(bytes, filename) {
  const hash = await sha256Hex(bytes);
  const { displayBlob, width, height } = await processImage(bytes);
  const filenameKey = ((filename || '').split('/').pop() || '').toLowerCase();
  return {
    id: generateId(),
    displayBlob,
    width,
    height,
    sha256: hash,
    originalFilename: filename,
    ...(filenameKey ? { filenameKey } : {}),
    imageStatus: 'ok',
    aiImageStatus: 'unchecked',
    createdAt: Date.now()
  };
}

/**
 * Parse an import file (.zip with or without subfolder, .xlsx, .json, or .csv) and produce a preview plan.
 * Also supports standalone `images.zip` (matching existing drugs by imageFilename or brandCode).
 * @param {File} file
 * @param {string} defaultCategory
 * @param {'merge' | 'replace'} [mode]
 */
export async function prepareImportFile(file, defaultCategory, mode = 'merge') {
  const name = file.name.toLowerCase();
  let rows = [];
  const imageFiles = new Map();

  if (name.endsWith('.zip')) {
    const entries = await readZip(await file.arrayBuffer());
    if (entries.has('manifest.json') && entries.has('tables/brands.json')) {
      return { ok: false, error: 'هذا ملف نسخة احتياطية كاملة؛ يرجى استعادته من تبويب «نسخ احتياطي».' };
    }
    for (const [k, bytes] of entries) {
      const meta = extractCleanZipEntry(k);
      if (!meta) continue;
      if (meta.lower.endsWith('.xlsx')) {
        rows = await parseXlsx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      } else if (meta.lower.endsWith('.json') && rows.length === 0) {
        try {
          rows = parseJsonRows(new TextDecoder('utf-8').decode(bytes));
        } catch (err) {
          return { ok: false, error: /** @type {Error} */ (err)?.message || 'ملف JSON غير صالح داخل الأرشيف.' };
        }
      } else if (meta.lower.endsWith('.csv') && rows.length === 0) {
        rows = parseCsv(new TextDecoder('utf-8').decode(bytes));
      } else if (/\.(jpe?g|png|webp|gif)$/.test(meta.lower)) {
        imageFiles.set(meta.baseLower, bytes);
      }
    }

    if (rows.length === 0 && imageFiles.size > 0) {
      const [brands, variants] = await Promise.all([getAll('brands'), getAll('variants')]);
      const brandById = new Map(brands.filter((b) => !b.deletedAt).map((b) => [b.id, b]));
      const availStems = new Set(Array.from(imageFiles.keys()).map(stemOf));
      let matchedVariants = 0;
      for (const v of variants) {
        if (v.deletedAt) continue;
        const fname = v.imageFilename ? String(v.imageFilename).toLowerCase() : '';
        const bCodeRaw = v.brandCode || brandById.get(v.brandId)?.brandCode || '';
        const bCode = bCodeRaw ? String(bCodeRaw).trim().toLowerCase() : '';
        if ((fname && (imageFiles.has(fname) || availStems.has(stemOf(fname)))) || (bCode && availStems.has(bCode))) {
          matchedVariants++;
        }
      }
      return {
        ok: true,
        kind: 'images_only',
        plan: {
          kind: 'images_only',
          mode,
          totalImages: imageFiles.size,
          matchedVariants,
          newBrands: [],
          newVariants: [],
          enrichments: [],
          conflicts: [],
          duplicatesSkipped: 0,
          rejected: [],
          convertedEmptyCount: 0,
          unmatchedImages: []
        },
        imageFiles
      };
    }

    if (rows.length === 0) {
      return { ok: false, error: 'لم يتم العثور على ملف بيانات (.xlsx / .json / .csv) أو صور داخل ملف الـ ZIP.' };
    }
  } else if (name.endsWith('.xlsx')) {
    rows = await parseXlsx(await file.arrayBuffer());
  } else if (name.endsWith('.json')) {
    try {
      rows = parseJsonRows(await file.text());
    } catch (err) {
      return { ok: false, error: /** @type {Error} */ (err)?.message || 'ملف JSON غير صالح.' };
    }
  } else if (name.endsWith('.csv')) {
    rows = parseCsv(await file.text());
  } else {
    return { ok: false, error: 'صيغة غير مدعومة. ارفع ملف .zip أو .xlsx أو .json أو .csv.' };
  }

  const [brands, variants, classes, indications] = await Promise.all([
    getAll('brands'), getAll('variants'), getAll('drugClasses'), getAll('indications')
  ]);
  const plan = planImport(rows, { brands, variants, classes, indications }, {
    defaultCategory,
    mode,
    availableImageNames: new Set(imageFiles.keys())
  });
  return { ok: true, kind: 'catalog', plan, imageFiles };
}

/**
 * Import a standalone images archive (`images.zip` with or without subfolder), compress to 400x400 WebP,
 * and link matching variants in `variants` & `drugs` by imageFilename or brandCode.
 * @param {Map<string, Uint8Array>} imageFiles
 * @param {(p: { phase: 'images' | 'text' | 'lasa', processed: number, total: number }) => void} [onProgress]
 */
export async function commitImagesZip(imageFiles, onProgress) {
  const now = Date.now();
  const hashEntries = await getIndexEntries('images', 'sha256');
  const imgIdByHash = new Map(hashEntries.map((e) => [e.indexKey, e.primaryKey]));

  /** @type {Map<string, { id: string, filename: string }>} */
  const idByFilename = new Map();
  /** @type {Map<string, { id: string, filename: string }>} */
  const idByStem = new Map();

  const keys = Array.from(imageFiles.keys());
  const total = keys.length;
  if (total > 0) {
    onProgress?.({ phase: 'images', processed: 0, total });
    let chunkOps = [];
    let processed = 0;

    for (const k of keys) {
      const bytes = imageFiles.get(k);
      if (bytes) {
        const rec = await processImageBytes(bytes, k);
        const existingId = imgIdByHash.get(rec.sha256);
        const imgId = existingId || rec.id;
        if (!existingId) {
          imgIdByHash.set(rec.sha256, rec.id);
          chunkOps.push({ store: 'images', op: 'put', value: rec });
        }
        const entry = { id: imgId, filename: k };
        idByFilename.set(k, entry);
        idByStem.set(stemOf(k), entry);
      }
      processed++;
      if (chunkOps.length >= IMAGE_CHUNK_SIZE || processed === total) {
        if (chunkOps.length > 0) {
          await runAtomicBatch(['images'], chunkOps);
          chunkOps = [];
        }
        onProgress?.({ phase: 'images', processed, total });
        if (typeof window !== 'undefined') await new Promise((r) => setTimeout(r, 0));
      } else if (processed % IMAGE_CHUNK_SIZE === 0) {
        onProgress?.({ phase: 'images', processed, total });
        if (typeof window !== 'undefined') await new Promise((r) => setTimeout(r, 0));
      }
    }
  }

  onProgress?.({ phase: 'text', processed: total, total });
  const [brands, variants, classes, indications] = await Promise.all([
    getAll('brands'), getAll('variants'), getAll('drugClasses'), getAll('indications')
  ]);
  const brandById = new Map(brands.filter((b) => !b.deletedAt).map((b) => [b.id, b]));
  const classById = new Map(classes.map((c) => [c.id, c]));
  const indById = new Map(indications.map((i) => [i.id, i]));

  const ops = [];
  let linkedCount = 0;
  for (const v of variants) {
    if (v.deletedAt) continue;
    const brand = brandById.get(v.brandId);
    if (!brand) continue;
    const fname = v.imageFilename ? String(v.imageFilename).toLowerCase() : '';
    const bCodeRaw = v.brandCode || brand.brandCode || '';
    const bCode = bCodeRaw ? String(bCodeRaw).trim().toLowerCase() : '';
    const match =
      (fname && (idByFilename.get(fname) || idByStem.get(stemOf(fname)))) ||
      (bCode && idByStem.get(bCode)) ||
      null;
    if (!match) continue;
    if (v.imageId === match.id && v.imageFilename === match.filename) continue;

    const imageChanged = v.imageId !== match.id;
    const patch = {
      ...v,
      imageId: match.id,
      imageFilename: match.filename,
      ...(imageChanged ? {
        imageStatus: 'ok',
        flagReason: '',
        aiImageStatus: 'unchecked',
        aiConfidence: null,
        aiDetectedText: '',
        aiReason: '',
        aiAuditedAt: null
      } : {}),
      updatedAt: now
    };
    ops.push({ store: 'variants', op: 'put', value: patch });
    const drugClassLabel = patch.drugClassId ? classById.get(patch.drugClassId)?.label : undefined;
    const indicationLabel = patch.indicationId ? indById.get(patch.indicationId)?.label : undefined;
    const effectiveCode = patch.brandCode || brand.brandCode;
    const effectiveCosmeticBrand = patch.cosmeticBrand || brand.cosmeticBrand;
    const broadCategory = resolveBroadCategory({
      category: patch.category || 'drug',
      broadCategory: patch.broadCategory,
      drugClassLabel,
      targetType: patch.targetType,
      dosageForm: patch.dosageForm,
      indicationLabel,
      activeIngredient: patch.activeIngredient
    });
    ops.push({
      store: 'drugs',
      op: 'put',
      value: {
        id: patch.id,
        brandId: patch.brandId,
        brandName: brand.name,
        ...(effectiveCode ? { brandCode: effectiveCode } : {}),
        ...(effectiveCosmeticBrand ? { cosmeticBrand: effectiveCosmeticBrand } : {}),
        ...(patch.subLine ? { subLine: patch.subLine } : {}),
        ...(patch.strength ? { strength: patch.strength } : {}),
        ...(patch.dosageForm ? { dosageForm: patch.dosageForm } : {}),
        ...(patch.activeIngredient ? { activeIngredient: patch.activeIngredient } : {}),
        ...(patch.drugClassId ? { drugClassId: patch.drugClassId } : {}),
        ...(drugClassLabel ? { drugClassLabel } : {}),
        ...(patch.targetType ? { targetType: patch.targetType } : {}),
        ...(patch.indicationId ? { indicationId: patch.indicationId } : {}),
        ...(indicationLabel ? { indicationLabel } : {}),
        ...(patch.counselingTip ? { counselingTip: patch.counselingTip } : {}),
        ...(patch.manufacturer ? { manufacturer: patch.manufacturer } : {}),
        ...(patch.batch ? { batch: patch.batch } : {}),
        ...(broadCategory ? { broadCategory } : {}),
        category: patch.category || 'drug',
        refrigerated: Boolean(patch.refrigerated),
        forceComplete: Boolean(patch.forceComplete),
        imageId: patch.imageId,
        imageFilename: patch.imageFilename,
        ...(patch.imageStatus ? { imageStatus: patch.imageStatus } : {}),
        ...(patch.flagReason ? { flagReason: patch.flagReason } : {}),
        ...(patch.aiImageStatus ? { aiImageStatus: patch.aiImageStatus } : {}),
        ...(patch.aiConfidence !== undefined && patch.aiConfidence !== null ? { aiConfidence: patch.aiConfidence } : {}),
        ...(patch.aiDetectedText ? { aiDetectedText: patch.aiDetectedText } : {}),
        ...(patch.aiReason ? { aiReason: patch.aiReason } : {}),
        ...(patch.aiAuditedAt ? { aiAuditedAt: patch.aiAuditedAt } : {}),
        ...(patch.activeDedupeKey ? { activeDedupeKey: patch.activeDedupeKey } : {}),
        ...(patch.source ? { source: patch.source } : {}),
        createdAt: patch.createdAt,
        updatedAt: patch.updatedAt
      }
    });
    linkedCount++;
  }

  ops.push({ store: 'auditLog', op: 'put', value: { id: generateId(), action: 'IMAGES_ZIP_COMMIT', count: linkedCount, ts: now } });
  await runAtomicBatch(['variants', 'drugs', 'auditLog'], ops);
  onProgress?.({ phase: 'lasa', processed: total, total });
  return { ok: true, added: 0, enriched: linkedCount, imagesSaved: total };
}

/**
 * Commit an import plan cleanly without keeping image Blobs in RAM:
 * 1. Check SHA-256 index via keys only (`getIndexEntries`).
 * 2. Downscale/compress & flush images in small chunks of 25 with progress callbacks.
 * 3. Persist text tables (`brands`, `variants`, `drugs`, taxonomies) and precompute LASA pairs once.
 * @param {any} plan
 * @param {Map<string, Uint8Array>} imageFiles
 * @param {Set<number>} [acceptedConflictRows]
 * @param {(p: { phase: 'images' | 'text' | 'lasa', processed: number, total: number }) => void} [onProgress]
 * @param {{ mode?: 'merge' | 'replace' }} [opts]
 */
export async function commitImportPlan(plan, imageFiles, acceptedConflictRows = new Set(), onProgress, opts = {}) {
  if (plan?.kind === 'images_only') {
    return commitImagesZip(imageFiles, onProgress);
  }

  const mode = opts.mode || plan.mode || 'merge';
  if (mode === 'replace') {
    await clearStores(['brands', 'variants', 'drugs', 'drugClasses', 'indications', 'images', 'lasaCache']);
  }

  const now = Date.now();
  const [brands, variants, classes, indications, hashEntries, filenameEntries] = await Promise.all([
    getAll('brands'),
    getAll('variants'),
    getAll('drugClasses'),
    getAll('indications'),
    getIndexEntries('images', 'sha256'),
    getIndexEntries('images', 'filenameKey')
  ]);

  const brandMap = new Map(brands.filter((b) => !b.deletedAt).map((b) => [b.nameKey, b]));
  const allBrandByKey = new Map(brands.map((b) => [b.nameKey, b]));
  const brandById = new Map(brands.map((b) => [b.id, b]));
  const variantById = new Map(variants.map((v) => [v.id, v]));
  const classMap = new Map(classes.map((c) => [c.labelKey, c]));
  const classById = new Map(classes.map((c) => [c.id, c]));
  const indMap = new Map(indications.map((i) => [i.labelKey, i]));
  const indById = new Map(indications.map((i) => [i.id, i]));
  const imgIdByHash = new Map(hashEntries.map((e) => [e.indexKey, e.primaryKey]));

  /** @type {Map<string, string>} */
  const imageIdByKey = new Map();
  for (const fe of filenameEntries) {
    const k = String(fe.indexKey || '').toLowerCase();
    if (k && !imageIdByKey.has(k)) imageIdByKey.set(k, fe.primaryKey);
  }

  const resolveImageKey = (filename) => {
    if (!filename) return '';
    const raw = filename.replace(/\\/g, '/').toLowerCase();
    if (imageFiles.has(raw)) return raw;
    const base = (raw.split('/').pop() || raw).toLowerCase();
    return imageFiles.has(base) ? base : '';
  };

  const resolveImageIdFromFilename = (filename) => {
    if (!filename) return undefined;
    const base = (String(filename).replace(/\\/g, '/').split('/').pop() || '').toLowerCase();
    if (imageIdByKey.has(base)) return imageIdByKey.get(base);
    const k = resolveImageKey(filename);
    return k ? imageIdByKey.get(k) : undefined;
  };

  // Phase A: Gather needed distinct image keys and compress/commit in small RAM-safe chunks
  /** @type {string[]} */
  const uniqueImageKeys = [];
  const seenKeys = new Set();
  for (const nv of plan.newVariants) {
    const k = resolveImageKey(nv.imageFilename);
    if (k && !seenKeys.has(k)) { seenKeys.add(k); uniqueImageKeys.push(k); }
  }
  for (const en of plan.enrichments) {
    const k = resolveImageKey(en.fields.imageFilename);
    if (k && !seenKeys.has(k)) { seenKeys.add(k); uniqueImageKeys.push(k); }
  }
  for (const cf of plan.conflicts) {
    if (cf.type !== 'VARIANT_FIELDS' || !acceptedConflictRows.has(cf.rowNum)) continue;
    for (const f of cf.fields) {
      if (f.field !== 'imageFilename') continue;
      const k = resolveImageKey(f.incoming);
      if (k && !seenKeys.has(k)) { seenKeys.add(k); uniqueImageKeys.push(k); }
    }
  }

  const totalImgs = uniqueImageKeys.length;
  if (totalImgs > 0) {
    onProgress?.({ phase: 'images', processed: 0, total: totalImgs });
    let chunkOps = [];
    let processed = 0;

    for (const k of uniqueImageKeys) {
      const bytes = imageFiles.get(k);
      if (bytes) {
        const rec = await processImageBytes(bytes, k);
        const existingId = imgIdByHash.get(rec.sha256);
        if (existingId) {
          imageIdByKey.set(k, existingId);
        } else {
          imgIdByHash.set(rec.sha256, rec.id);
          imageIdByKey.set(k, rec.id);
          chunkOps.push({ store: 'images', op: 'put', value: rec });
        }
      }
      processed++;
      if (chunkOps.length >= IMAGE_CHUNK_SIZE || processed === totalImgs) {
        if (chunkOps.length > 0) {
          await runAtomicBatch(['images'], chunkOps);
          chunkOps = [];
        }
        onProgress?.({ phase: 'images', processed, total: totalImgs });
        if (typeof window !== 'undefined') await new Promise((r) => setTimeout(r, 0));
      } else if (processed % IMAGE_CHUNK_SIZE === 0) {
        onProgress?.({ phase: 'images', processed, total: totalImgs });
        if (typeof window !== 'undefined') await new Promise((r) => setTimeout(r, 0));
      }
    }
  }

  // Phase B: Build and commit light text records across brands, variants, drugs, taxonomies
  onProgress?.({ phase: 'text', processed: totalImgs, total: totalImgs });
  const ops = [];

  const ensureTax = (store, byKeyMap, byIdMap, label) => {
    if (!label) return undefined;
    const k = normalizeText(label);
    let rec = byKeyMap.get(k);
    if (!rec) {
      rec = { id: generateId(), label, labelKey: k, aliases: [], createdAt: now, updatedAt: now };
      byKeyMap.set(k, rec);
      byIdMap.set(rec.id, rec);
      ops.push({ store, op: 'put', value: rec });
    }
    return rec.id;
  };

  const toDrugEntry = (variant, brand) => {
    const drugClassLabel = variant.drugClassId ? classById.get(variant.drugClassId)?.label : undefined;
    const indicationLabel = variant.indicationId ? indById.get(variant.indicationId)?.label : undefined;
    const effectiveCode = variant.brandCode || brand.brandCode;
    const effectiveCosmeticBrand = variant.cosmeticBrand || brand.cosmeticBrand;
    const broadCategory = resolveBroadCategory({
      category: variant.category || 'drug',
      broadCategory: variant.broadCategory,
      drugClassLabel,
      targetType: variant.targetType,
      dosageForm: variant.dosageForm,
      indicationLabel,
      activeIngredient: variant.activeIngredient
    });
    return {
      id: variant.id,
      brandId: variant.brandId,
      brandName: brand.name,
      ...(effectiveCode ? { brandCode: effectiveCode } : {}),
      ...(effectiveCosmeticBrand ? { cosmeticBrand: effectiveCosmeticBrand } : {}),
      ...(variant.subLine ? { subLine: variant.subLine } : {}),
      ...(variant.strength ? { strength: variant.strength } : {}),
      ...(variant.dosageForm ? { dosageForm: variant.dosageForm } : {}),
      ...(variant.activeIngredient ? { activeIngredient: variant.activeIngredient } : {}),
      ...(variant.drugClassId ? { drugClassId: variant.drugClassId } : {}),
      ...(drugClassLabel ? { drugClassLabel } : {}),
      ...(variant.targetType ? { targetType: variant.targetType } : {}),
      ...(variant.indicationId ? { indicationId: variant.indicationId } : {}),
      ...(indicationLabel ? { indicationLabel } : {}),
      ...(variant.counselingTip ? { counselingTip: variant.counselingTip } : {}),
      ...(variant.manufacturer ? { manufacturer: variant.manufacturer } : {}),
      ...(variant.batch ? { batch: variant.batch } : {}),
      ...(broadCategory ? { broadCategory } : {}),
      category: variant.category || 'drug',
      refrigerated: Boolean(variant.refrigerated),
      forceComplete: Boolean(variant.forceComplete),
      bookmarked: Boolean(variant.bookmarked),
      ...(variant.notes ? { notes: variant.notes } : {}),
      ...(variant.imageId ? { imageId: variant.imageId } : {}),
      ...(variant.imageFilename ? { imageFilename: variant.imageFilename } : {}),
      ...(variant.imageStatus ? { imageStatus: variant.imageStatus } : {}),
      ...(variant.flagReason ? { flagReason: variant.flagReason } : {}),
      ...(variant.aiImageStatus ? { aiImageStatus: variant.aiImageStatus } : {}),
      ...(variant.aiConfidence !== undefined && variant.aiConfidence !== null ? { aiConfidence: variant.aiConfidence } : {}),
      ...(variant.aiDetectedText ? { aiDetectedText: variant.aiDetectedText } : {}),
      ...(variant.aiReason ? { aiReason: variant.aiReason } : {}),
      ...(variant.aiAuditedAt ? { aiAuditedAt: variant.aiAuditedAt } : {}),
      ...(variant.activeDedupeKey ? { activeDedupeKey: variant.activeDedupeKey } : {}),
      ...(variant.source ? { source: variant.source } : {}),
      createdAt: variant.createdAt,
      updatedAt: variant.updatedAt
    };
  };

  for (const nb of plan.newBrands) {
    if (!brandMap.has(nb.nameKey)) {
      const deadBrand = allBrandByKey.get(nb.nameKey);
      const rec = {
        id: deadBrand ? deadBrand.id : generateId(),
        name: nb.name,
        nameKey: nb.nameKey,
        ...(nb.brandCode ? { brandCode: nb.brandCode } : {}),
        ...(nb.cosmeticBrand ? { cosmeticBrand: nb.cosmeticBrand } : {}),
        createdAt: deadBrand?.createdAt || now,
        updatedAt: now
      };
      brandMap.set(nb.nameKey, rec);
      allBrandByKey.set(nb.nameKey, rec);
      brandById.set(rec.id, rec);
      ops.push({ store: 'brands', op: 'put', value: rec });
    }
  }

  const preservedByCode = /** @type {Map<string, any> | undefined} */ (opts.preservedByCode);
  const preservedByKey = /** @type {Map<string, any> | undefined} */ (opts.preservedByKey);
  const usedPreservedIds = new Set(variantById.keys());

  for (const nv of plan.newVariants) {
    const nvCat = nv.category || 'drug';
    const bKey = nv.brandKey || buildScopedBrandKey(nv.brandName, nvCat, nv.cosmeticBrand);
    const brand = brandMap.get(bKey) || (nvCat === 'drug' ? brandMap.get(buildScopedBrandKey(nv.brandName, 'drug')) : undefined);
    if (!brand) continue;
    const drugClassId = ensureTax('drugClasses', classMap, classById, nv.drugClass);
    const indicationId = ensureTax('indications', indMap, indById, nv.indication);
    const imageId = resolveImageIdFromFilename(nv.imageFilename);
    const fnameNorm = nv.imageFilename ? (String(nv.imageFilename).replace(/\\/g, '/').split('/').pop() || '').trim() : undefined;
    const resolvedBroad = resolveBroadCategory({
      category: nvCat,
      broadCategory: nv.broadCategory,
      drugClassLabel: nv.drugClass,
      targetType: nv.targetType,
      dosageForm: nv.dosageForm,
      indicationLabel: nv.indication,
      activeIngredient: nv.activeIngredient
    });
    const normCode = nv.brandCode ? normalizeText(nv.brandCode) : '';
    const preserved = (normCode && preservedByCode?.get(normCode)) || preservedByKey?.get(nv.dedupeKey) || null;
    const reusedId = preserved?.id && !usedPreservedIds.has(preserved.id) ? preserved.id : generateId();
    usedPreservedIds.add(reusedId);
    const finalImageId = imageId || preserved?.imageId;
    const variant = {
      id: reusedId,
      brandId: brand.id,
      category: nvCat,
      ...(nv.brandCode ? { brandCode: nv.brandCode } : {}),
      ...(nv.cosmeticBrand ? { cosmeticBrand: nv.cosmeticBrand } : {}),
      ...(nv.subLine ? { subLine: nv.subLine } : {}),
      ...(nv.strength ? { strength: nv.strength } : {}),
      ...(nv.dosageForm ? { dosageForm: nv.dosageForm } : {}),
      ...(nv.activeIngredient ? { activeIngredient: nv.activeIngredient } : {}),
      ...(resolvedBroad ? { broadCategory: resolvedBroad } : {}),
      ...(drugClassId ? { drugClassId } : {}),
      ...(nv.targetType ? { targetType: nv.targetType } : {}),
      ...(indicationId ? { indicationId } : {}),
      ...(nv.counselingTip ? { counselingTip: nv.counselingTip } : {}),
      ...(nv.manufacturer ? { manufacturer: nv.manufacturer } : {}),
      ...(nv.batch ? { batch: nv.batch } : {}),
      ...(finalImageId ? { imageId: finalImageId } : {}),
      ...(fnameNorm ? { imageFilename: fnameNorm } : {}),
      ...(preserved?.imageStatus ? { imageStatus: preserved.imageStatus } : (finalImageId ? { imageStatus: 'ok' } : {})),
      ...(preserved?.flagReason ? { flagReason: preserved.flagReason } : {}),
      ...(preserved?.aiImageStatus ? { aiImageStatus: preserved.aiImageStatus } : (finalImageId ? { aiImageStatus: 'unchecked' } : {})),
      ...(preserved?.aiConfidence !== undefined && preserved?.aiConfidence !== null ? { aiConfidence: preserved.aiConfidence } : {}),
      ...(preserved?.aiDetectedText ? { aiDetectedText: preserved.aiDetectedText } : {}),
      ...(preserved?.aiReason ? { aiReason: preserved.aiReason } : {}),
      ...(preserved?.aiAuditedAt ? { aiAuditedAt: preserved.aiAuditedAt } : {}),
      ...(nv.forceComplete || preserved?.forceComplete ? { forceComplete: true } : {}),
      ...(preserved?.bookmarked ? { bookmarked: true } : {}),
      ...(preserved?.notes ? { notes: preserved.notes } : {}),
      refrigerated: Boolean(nv.refrigerated),
      source: 'import',
      activeDedupeKey: nv.dedupeKey,
      createdAt: preserved?.createdAt || now,
      updatedAt: now
    };
    variantById.set(variant.id, variant);
    ops.push({ store: 'variants', op: 'put', value: variant });
    ops.push({ store: 'drugs', op: 'put', value: toDrugEntry(variant, brand) });
  }

  for (const en of plan.enrichments) {
    const existing = variantById.get(en.existingId);
    if (!existing) continue;
    const patch = { ...existing, updatedAt: now };
    if (en.fields.brandCode) patch.brandCode = en.fields.brandCode;
    if (en.fields.cosmeticBrand) patch.cosmeticBrand = en.fields.cosmeticBrand;
    if (en.fields.subLine) patch.subLine = en.fields.subLine;
    if (en.fields.activeIngredient) patch.activeIngredient = en.fields.activeIngredient;
    if (en.fields.broadCategory) patch.broadCategory = en.fields.broadCategory;
    if (en.fields.drugClass) patch.drugClassId = ensureTax('drugClasses', classMap, classById, en.fields.drugClass);
    if (en.fields.targetType) patch.targetType = en.fields.targetType;
    if (en.fields.indication) patch.indicationId = ensureTax('indications', indMap, indById, en.fields.indication);
    if (en.fields.counselingTip) patch.counselingTip = en.fields.counselingTip;
    if (en.fields.manufacturer) patch.manufacturer = en.fields.manufacturer;
    if (en.fields.batch) patch.batch = en.fields.batch;
    if (en.fields.imageFilename) {
      const fnameNorm = (String(en.fields.imageFilename).replace(/\\/g, '/').split('/').pop() || '').trim();
      if (fnameNorm) patch.imageFilename = fnameNorm;
      const imageId = resolveImageIdFromFilename(en.fields.imageFilename);
      if (imageId) {
        if (imageId !== existing.imageId) {
          patch.imageStatus = 'ok';
          patch.flagReason = '';
          patch.aiImageStatus = 'unchecked';
          patch.aiConfidence = null;
          patch.aiDetectedText = '';
          patch.aiReason = '';
          patch.aiAuditedAt = null;
        }
        patch.imageId = imageId;
      }
    }
    if (en.fields.forceComplete) patch.forceComplete = true;
    variantById.set(patch.id, patch);
    ops.push({ store: 'variants', op: 'put', value: patch });
    const brand = brandById.get(patch.brandId);
    if (brand && !brand.deletedAt) ops.push({ store: 'drugs', op: 'put', value: toDrugEntry(patch, brand) });
  }

  for (const cf of plan.conflicts) {
    if (cf.type !== 'VARIANT_FIELDS' || !acceptedConflictRows.has(cf.rowNum)) continue;
    const existing = variantById.get(cf.existingId);
    if (!existing) continue;
    const patch = { ...existing, updatedAt: now };
    for (const f of cf.fields) {
      if (f.field === 'brandCode') patch.brandCode = f.incoming;
      if (f.field === 'cosmeticBrand') patch.cosmeticBrand = f.incoming;
      if (f.field === 'subLine') patch.subLine = f.incoming;
      if (f.field === 'activeIngredient') patch.activeIngredient = f.incoming;
      if (f.field === 'broadCategory') patch.broadCategory = f.incoming;
      if (f.field === 'drugClass') patch.drugClassId = ensureTax('drugClasses', classMap, classById, f.incoming);
      if (f.field === 'targetType') patch.targetType = f.incoming;
      if (f.field === 'indication') patch.indicationId = ensureTax('indications', indMap, indById, f.incoming);
      if (f.field === 'counselingTip') patch.counselingTip = f.incoming;
      if (f.field === 'manufacturer') patch.manufacturer = f.incoming;
      if (f.field === 'batch') patch.batch = f.incoming;
      if (f.field === 'refrigerated') patch.refrigerated = Boolean(f.incoming);
      if (f.field === 'imageFilename') {
        const fnameNorm = (String(f.incoming).replace(/\\/g, '/').split('/').pop() || '').trim();
        if (fnameNorm) patch.imageFilename = fnameNorm;
        const imageId = resolveImageIdFromFilename(f.incoming);
        if (imageId) {
          if (imageId !== existing.imageId) {
            patch.imageStatus = 'ok';
            patch.flagReason = '';
            patch.aiImageStatus = 'unchecked';
            patch.aiConfidence = null;
            patch.aiDetectedText = '';
            patch.aiReason = '';
            patch.aiAuditedAt = null;
          }
          patch.imageId = imageId;
        }
      }
    }
    variantById.set(patch.id, patch);
    ops.push({ store: 'variants', op: 'put', value: patch });
    const brand = brandById.get(patch.brandId);
    if (brand && !brand.deletedAt) ops.push({ store: 'drugs', op: 'put', value: toDrugEntry(patch, brand) });
  }

  ops.push({
    store: 'auditLog',
    op: 'put',
    value: {
      id: generateId(),
      action: mode === 'replace' ? 'IMPORT_REPLACE' : 'IMPORT_COMMIT',
      count: plan.newVariants.length + plan.enrichments.length,
      ts: now
    }
  });
  await runAtomicBatch(['brands', 'variants', 'drugs', 'drugClasses', 'indications', 'auditLog'], ops);

  // Phase C: Precompute & persist LASA look-alike pairs once after catalog updates
  onProgress?.({ phase: 'lasa', processed: totalImgs, total: totalImgs });
  const activeItems = [];
  for (const v of variantById.values()) {
    if (v.deletedAt) continue;
    const brand = brandById.get(v.brandId);
    if (!brand || brand.deletedAt) continue;
    const entry = toDrugEntry(v, brand);
    activeItems.push({ ...entry, missing: getMissingFields(entry) });
  }
  const lasaIndex = buildLasaIndex(activeItems);
  await putOne('lasaCache', { id: 'default', ...lasaIndex, updatedAt: Date.now() });

  return { ok: true, added: plan.newVariants.length, enriched: plan.enrichments.length };
}

export async function runHealthCheck() {
  const [brands, variants, imageIds] = await Promise.all([
    getAll('brands'),
    getAll('variants'),
    getAllKeys('images')
  ]);
  const brandIds = new Set(brands.map((b) => b.id));
  const usedImgIds = new Set(variants.filter((v) => v.imageId).map((v) => v.imageId));
  const orphanImages = imageIds.filter((id) => !usedImgIds.has(id)).map((id) => ({ id }));
  const brokenBrandRefs = variants.filter((v) => !brandIds.has(v.brandId));
  const missingImages = variants.filter((v) => !v.deletedAt && !v.imageId && !v.imageFilename).length;
  return { orphanImages, brokenBrandRefs, missingImages, totalImages: imageIds.length };
}

export async function cleanOrphanImages() {
  const { orphanImages } = await runHealthCheck();
  if (orphanImages.length === 0) return { ok: true, removed: 0 };
  const ops = orphanImages.map((im) => ({ store: 'images', op: 'delete', key: im.id }));
  await runAtomicBatch(['images'], ops);
  return { ok: true, removed: orphanImages.length };
}

export const HOSTED_CATALOG_SEED_VERSION = 2; // v2: strict drug/cosmetic lock + multi-SKU MED_ IDs + clean resync of v1 IndexedDB
const HOSTED_SEED_VERSION_KEY = 'hostedCatalogSeedVersion';

export const HOSTED_CATALOG_SOURCES = [
  { key: 'medicines', url: './data/medicines.json', defaultCategory: 'drug', settingKey: 'hostedMedicinesHash' },
  { key: 'cosmetics', url: './data/cosmetics.json', defaultCategory: 'cosmetic', settingKey: 'hostedCosmeticsHash' }
];

function isMisclassifiedHostedVariant(v) {
  const code = String(v?.brandCode || '').trim();
  const cat = v?.category || 'drug';
  if (/^med[-_]/i.test(code) && cat !== 'drug') return true;
  if (/^cos[-_]/i.test(code) && cat !== 'cosmetic') return true;
  return false;
}

/** @type {Promise<any> | null} */
let inFlightHostedSeed = null;

/**
 * Automatically seed `./data/medicines.json` and `./data/cosmetics.json` when hosted statically.
 * Fails silently if files return 404 or offline. Tracks content hash & seed version in `settings`.
 * @param {{ force?: boolean, fetchFn?: typeof fetch }} [opts]
 */
export async function seedHostedCatalogsIfNeeded(opts = {}) {
  if (inFlightHostedSeed) return inFlightHostedSeed;
  const run = async () => {
    const force = Boolean(opts.force);
    const fetcher = opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    if (!fetcher) return { ok: true, seeded: false, added: 0, enriched: 0, sources: [] };

    const [existingBrands, existingVariants, prevSeedVerRaw] = await Promise.all([
      getAll('brands'),
      getAll('variants'),
      getSetting(HOSTED_SEED_VERSION_KEY, 1)
    ]);
    const prevSeedVersion = Number(prevSeedVerRaw) || 1;
    const needsVersionResync = prevSeedVersion < HOSTED_CATALOG_SEED_VERSION;
    const activeVariants = existingVariants.filter((v) => !v.deletedAt);
    const hasActiveDrugs = activeVariants.some((v) => (v.category || 'drug') === 'drug');
    const hasActiveCosmetics = activeVariants.some((v) => v.category === 'cosmetic');
    const hasExistingImported = activeVariants.some((v) => v.source === 'import');
    const hasMisclassifiedImported = activeVariants.some((v) => v.source === 'import' && isMisclassifiedHostedVariant(v));

    const encoder = new TextEncoder();
    /** @type {Array<{ src: typeof HOSTED_CATALOG_SOURCES[number], rows: any[], hash: string, prevHash: string, needsApply: boolean }>} */
    const fetchedSources = [];

    for (const src of HOSTED_CATALOG_SOURCES) {
      let res = null;
      try {
        res = await fetcher(src.url, { cache: force || needsVersionResync ? 'no-cache' : 'default' });
      } catch {
        continue;
      }
      if (!res || res.status !== 200) continue;

      let rawText = '';
      try {
        rawText = await res.text();
      } catch {
        continue;
      }
      if (!rawText || rawText.trim().startsWith('<')) continue;

      let rows;
      try {
        rows = parseJsonRows(rawText);
      } catch {
        continue;
      }
      if (!Array.isArray(rows) || rows.length === 0) continue;

      const hash = await sha256Hex(encoder.encode(rawText));
      const prevHash = await getSetting(src.settingKey, '');
      const categoryEmpty = src.defaultCategory === 'cosmetic' ? !hasActiveCosmetics : !hasActiveDrugs;
      const needsApply = force || needsVersionResync || hasMisclassifiedImported || categoryEmpty || prevHash !== hash;
      fetchedSources.push({ src, rows, hash, prevHash, needsApply });
    }

    const loadedSources = fetchedSources.map((f) => f.src.key);
    if (fetchedSources.length === 0) {
      return { ok: true, seeded: false, added: 0, enriched: 0, sources: [] };
    }

    const anyToApply = fetchedSources.some((f) => f.needsApply);
    if (!anyToApply) {
      return { ok: true, seeded: false, added: 0, enriched: 0, sources: loadedSources };
    }
    opts.onSyncStart?.();

    /** @type {Map<string, any>} */
    const preservedByCode = new Map();
    /** @type {Map<string, any>} */
    const preservedByKey = new Map();

    // Cleanly reset stale v1 imported records (or misclassified MED_/COS_ imported rows) before re-seeding
    const shouldPurgeStale = (needsVersionResync && hasExistingImported) || hasMisclassifiedImported;
    if (shouldPurgeStale) {
      const fetchedCats = new Set(fetchedSources.map((f) => f.src.defaultCategory));
      const removeIds = new Set();
      for (const v of existingVariants) {
        if (v.deletedAt || v.source !== 'import') continue;
        const cat = v.category || 'drug';
        const code = String(v.brandCode || '').trim();
        const matchesFetchedCat = fetchedCats.has(cat) ||
          (/^med[-_]/i.test(code) && fetchedCats.has('drug')) ||
          (/^cos[-_]/i.test(code) && fetchedCats.has('cosmetic'));
        const shouldDrop = (needsVersionResync && matchesFetchedCat) || isMisclassifiedHostedVariant(v);
        if (!shouldDrop) continue;

        removeIds.add(v.id);
        const snap = {
          id: v.id,
          createdAt: v.createdAt,
          bookmarked: Boolean(v.bookmarked),
          ...(v.notes ? { notes: v.notes } : {}),
          ...(v.imageId ? { imageId: v.imageId } : {}),
          ...(v.imageStatus ? { imageStatus: v.imageStatus } : {}),
          ...(v.flagReason ? { flagReason: v.flagReason } : {}),
          ...(v.aiImageStatus ? { aiImageStatus: v.aiImageStatus } : {}),
          ...(v.aiConfidence !== undefined && v.aiConfidence !== null ? { aiConfidence: v.aiConfidence } : {}),
          ...(v.aiDetectedText ? { aiDetectedText: v.aiDetectedText } : {}),
          ...(v.aiReason ? { aiReason: v.aiReason } : {}),
          ...(v.aiAuditedAt ? { aiAuditedAt: v.aiAuditedAt } : {}),
          ...(v.forceComplete ? { forceComplete: true } : {})
        };
        const normCode = code ? normalizeText(code) : '';
        if (normCode && !preservedByCode.has(normCode)) preservedByCode.set(normCode, snap);
        if (v.activeDedupeKey && !preservedByKey.has(v.activeDedupeKey)) preservedByKey.set(v.activeDedupeKey, snap);
      }

      if (removeIds.size > 0) {
        const keptBrandIds = new Set(
          existingVariants.filter((v) => !removeIds.has(v.id)).map((v) => v.brandId)
        );
        /** @type {Array<{ store: string, op: 'delete', key: string }>} */
        const purgeOps = [];
        for (const id of removeIds) {
          purgeOps.push({ store: 'variants', op: 'delete', key: id });
          purgeOps.push({ store: 'drugs', op: 'delete', key: id });
        }
        for (const b of existingBrands) {
          if (!keptBrandIds.has(b.id)) {
            purgeOps.push({ store: 'brands', op: 'delete', key: b.id });
          }
        }
        await runAtomicBatch(['brands', 'variants', 'drugs'], purgeOps);
      }
    }

    let totalAdded = 0;
    let totalEnriched = 0;

    for (const item of fetchedSources) {
      if (!item.needsApply && !shouldPurgeStale) continue;

      const [brands, variants, classes, indications] = await Promise.all([
        getAll('brands'),
        getAll('variants'),
        getAll('drugClasses'),
        getAll('indications')
      ]);
      const plan = planImport(item.rows, { brands, variants, classes, indications }, {
        defaultCategory: item.src.defaultCategory,
        mode: 'merge',
        strictCategory: true,
        allowMultiSkuBrandCodes: true
      });

      if (plan.newVariants.length > 0 || plan.enrichments.length > 0) {
        const resCommit = await commitImportPlan(plan, new Map(), new Set(), undefined, {
          mode: 'merge',
          preservedByCode,
          preservedByKey
        });
        if (resCommit?.ok) {
          totalAdded += resCommit.added || 0;
          totalEnriched += resCommit.enriched || 0;
        }
      }

      await setSetting(item.src.settingKey, item.hash);
    }

    await setSetting(HOSTED_SEED_VERSION_KEY, HOSTED_CATALOG_SEED_VERSION);
    await setSetting('hostedCatalogLastSyncAt', Date.now());

    return {
      ok: true,
      seeded: totalAdded + totalEnriched > 0,
      added: totalAdded,
      enriched: totalEnriched,
      sources: loadedSources
    };
  };

  inFlightHostedSeed = run().finally(() => {
    inFlightHostedSeed = null;
  });
  return inFlightHostedSeed;
}
