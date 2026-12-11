// @ts-check
import { cleanOptionalField, normalizeText } from './normalize.js';
import { buildScopedBrandKey, buildScopedDedupeKey, validateBrandCode } from './identity.js';
import { isCosmeticCategoryName, normalizeBroadCategory } from './categories.js';

const HEADER_MAP = {
  medicineid: 'brandCode', brandcode: 'brandCode', drugid: 'brandCode', productid: 'brandCode', code: 'brandCode',
  brandname: 'brandName', tradename: 'brandName', name: 'brandName',
  productname: 'productName', itemname: 'productName', cosmeticname: 'productName',
  cosmeticbrand: 'cosmeticBrand', companybrand: 'cosmeticBrand', parentbrand: 'cosmeticBrand',
  subline: 'subLine', productline: 'subLine', range: 'subLine',
  strength: 'strength', concentration: 'strength', sizepack: 'strength', size: 'strength', packsize: 'strength', pack: 'strength', volume: 'strength',
  dosageform: 'dosageForm', form: 'dosageForm', productform: 'dosageForm',
  activeingredient: 'activeIngredient', ingredient: 'activeIngredient', genericname: 'activeIngredient', generic: 'activeIngredient',
  keyactiveingredients: 'activeIngredient', keyactiveingredient: 'activeIngredient', activeingredients: 'activeIngredient', keyingredients: 'activeIngredient',
  drugclass: 'drugClass', drugclasslabel: 'drugClass', pharmacologicalclass: 'drugClass', class: 'drugClass',
  targetskinhairtype: 'targetType', targettype: 'targetType', skinhairtype: 'targetType', skintype: 'targetType', hairtype: 'targetType',
  broadcategory: 'broadCategory', maincategory: 'broadCategory', therapeuticgroup: 'broadCategory', group: 'broadCategory',
  primaryindication: 'indication', indicationlabel: 'indication', indication: 'indication', uses: 'indication', use: 'indication',
  primaryindicationuse: 'indication', indicationuse: 'indication', primaryuse: 'indication',
  pharmacistcounselingtip: 'counselingTip', counselingtip: 'counselingTip', counselingtips: 'counselingTip', pharmacisttip: 'counselingTip', counseling: 'counselingTip',
  manufacturerorigin: 'manufacturer', manufacturer: 'manufacturer', origin: 'manufacturer', countryoforigin: 'manufacturer',
  batch: 'batch', batchno: 'batch', batchnumber: 'batch',
  refrigerationrequired: 'refrigerated', refrigerated: 'refrigerated', isrefrigerated: 'refrigerated', fridge: 'refrigerated', coldchain: 'refrigerated',
  forcecomplete: 'forceComplete', manualcomplete: 'forceComplete', manualcompleteoverride: 'forceComplete',
  imagefilename: 'imageFilename', imagefile: 'imageFilename', packageimage: 'imageFilename', image: 'imageFilename', img: 'imageFilename',
  category: 'rawCategory'
};

function normalizeHeaderKey(k) {
  return normalizeText(k).replace(/[\s_\-/&()+]+/g, '');
}

function mapRowHeaders(rawRow, defaultCategory = 'drug') {
  const out = {};
  let fallbackId;
  let hasProductNameCol = false;
  let rawBrandCol;
  let hasBrandCol = false;

  for (const [k, v] of Object.entries(rawRow)) {
    const compact = normalizeHeaderKey(k);
    if (compact === 'id') {
      fallbackId = v;
      continue;
    }
    if (compact === 'brand') {
      rawBrandCol = v;
      hasBrandCol = true;
      continue;
    }
    if (compact === 'productname' || compact === 'itemname' || compact === 'cosmeticname') {
      hasProductNameCol = true;
    }
    const mapped = HEADER_MAP[compact];
    if (mapped) out[mapped] = v;
  }

  const hasExplicitProductName = hasProductNameCol || out.productName !== undefined;
  const hasSeparateItemName = hasExplicitProductName || out.brandName !== undefined;

  if (out.brandName === undefined && out.productName !== undefined) {
    out.brandName = out.productName;
  }
  if (hasBrandCol) {
    if (hasSeparateItemName) {
      if (out.cosmeticBrand === undefined) out.cosmeticBrand = rawBrandCol;
    } else if (out.brandName === undefined) {
      out.brandName = rawBrandCol;
    }
  }
  if (out.brandCode === undefined && fallbackId !== undefined) {
    out.brandCode = fallbackId;
  }
  out.hasProductNameCol = hasExplicitProductName;
  return out;
}

function parseRefrigerated(val) {
  if (typeof val === 'boolean') return { ok: true, value: val, explicit: true };
  if (val === undefined || val === null) return { ok: true, value: false, explicit: false };
  const cleaned = cleanOptionalField(val);
  if (cleaned.value === undefined) return { ok: true, value: false, explicit: false };
  const n = normalizeText(cleaned.value);
  if (['yes', 'y', 'true', '1', 'نعم'].includes(n)) return { ok: true, value: true, explicit: true };
  if (['no', 'n', 'false', '0', 'لا'].includes(n)) return { ok: true, value: false, explicit: true };
  return { ok: false, value: false, explicit: true };
}

function parseOptionalBool(val) {
  if (typeof val === 'boolean') return val;
  const n = normalizeText(val);
  if (!n) return undefined;
  if (['yes', 'y', 'true', '1', 'نعم'].includes(n)) return true;
  if (['no', 'n', 'false', '0', 'لا'].includes(n)) return false;
  return undefined;
}

export function planImport(rawRows, currentDb, opts = {}) {
  const defaultCategory = opts.defaultCategory || 'drug';
  const strictCategory = Boolean(opts.strictCategory);
  const allowMultiSkuBrandCodes = Boolean(opts.allowMultiSkuBrandCodes);
  const availImgs = opts.availableImageNames || new Set();
  const mode = opts.mode === 'replace' ? 'replace' : 'merge';

  const activeBrands = mode === 'replace' ? [] : currentDb.brands.filter((b) => !b.deletedAt);
  const activeVariants = mode === 'replace' ? [] : currentDb.variants.filter((v) => !v.deletedAt);
  const classMap = new Map(currentDb.classes.map((c) => [c.id, c.label]));
  const indMap = new Map(currentDb.indications.map((i) => [i.id, i.label]));

  const brandByKey = new Map(activeBrands.map((b) => [b.nameKey, b]));
  const variantByKey = new Map(activeVariants.map((v) => [v.activeDedupeKey, v]));
  const seenInBatch = new Set();
  const seenDedupeCode = new Map();

  const plan = {
    mode,
    kind: 'catalog',
    newBrands: [], newVariants: [], enrichments: [], conflicts: [],
    duplicatesSkipped: 0, rejected: [], convertedEmptyCount: 0, unmatchedImages: []
  };

  const workingBrands = [...activeBrands];

  rawRows.forEach((raw, idx) => {
    const rowNum = idx + 2;
    const r = mapRowHeaders(raw, defaultCategory);
    const brandName = String(r.brandName ?? '').trim();
    if (!brandName) {
      plan.rejected.push({ rowNum, reason: 'الاسم التجاري أو اسم المنتج (Brand / Product Name) فارغ.' });
      return;
    }

    const refCheck = parseRefrigerated(r.refrigerated);
    if (!refCheck.ok) {
      plan.rejected.push({ rowNum, brandName, reason: 'حقل الثلاجة (Refrigeration Required) يجب أن يكون Yes أو No.' });
      return;
    }

    const rawCatCleaned = cleanOptionalField(r.rawCategory).value;
    const rawCatNorm = normalizeText(rawCatCleaned || '');
    const isLiteralType = ['drug', 'drugs', 'cosmetic', 'cosmetics'].includes(rawCatNorm);
    if (r.broadCategory === undefined && rawCatCleaned && !isLiteralType) {
      r.broadCategory = rawCatCleaned;
    }

    const optFields = [
      'brandCode', 'cosmeticBrand', 'subLine', 'strength', 'dosageForm',
      'activeIngredient', 'drugClass', 'targetType', 'broadCategory',
      'indication', 'counselingTip', 'manufacturer', 'batch', 'imageFilename'
    ];
    const clean = {};
    for (const f of optFields) {
      const res = cleanOptionalField(r[f]);
      clean[f] = res.value;
      if (res.convertedEmpty) plan.convertedEmptyCount++;
    }

    const isMedId = Boolean(clean.brandCode && /^med[-_]/i.test(clean.brandCode));
    const isCosId = Boolean(clean.brandCode && /^cos[-_]/i.test(clean.brandCode));
    const hasCosmeticCols = Boolean(
      r.hasProductNameCol ||
      clean.cosmeticBrand ||
      clean.subLine ||
      clean.targetType
    );
    let category = defaultCategory;
    if (!strictCategory) {
      if (rawCatNorm === 'cosmetic' || rawCatNorm === 'cosmetics') category = 'cosmetic';
      else if (rawCatNorm === 'drug' || rawCatNorm === 'drugs') category = 'drug';
      else if (isCosId) category = 'cosmetic';
      else if (isMedId && defaultCategory !== 'cosmetic') category = 'drug';
      else if (hasCosmeticCols || isCosmeticCategoryName(clean.broadCategory)) category = 'cosmetic';
    }

    if (category === 'drug') {
      clean.cosmeticBrand = undefined;
    }
    if (category === 'cosmetic' && clean.targetType && !clean.drugClass) {
      clean.drugClass = clean.targetType;
    }

    clean.broadCategory = normalizeBroadCategory(clean.broadCategory);
    if (clean.imageFilename) {
      clean.imageFilename = clean.imageFilename.replace(/\\/g, '/').split('/').pop() || clean.imageFilename;
    }
    const forceComplete = parseOptionalBool(r.forceComplete);

    if (clean.imageFilename && availImgs.size > 0 && !availImgs.has(clean.imageFilename.toLowerCase())) {
      plan.unmatchedImages.push({ rowNum, brandName, imageFilename: clean.imageFilename });
    }

    // Hosted catalogs and SKU-level MED_ sheets assign one ID per variant row;
    // keep CODE_ON_OTHER_BRAND protection for manual imports without dropping multi-SKU variants of the same drug brand.
    if (category === 'drug' && !allowMultiSkuBrandCodes) {
      const codeCheck = validateBrandCode(workingBrands, brandName, clean.brandCode);
      if (!codeCheck.ok && !(isMedId && codeCheck.reason === 'BRAND_HAS_OTHER_CODE')) {
        plan.conflicts.push({
          rowNum, type: 'BRAND_CODE', brandName,
          existing: codeCheck.conflictWith, incoming: clean.brandCode,
          reason: codeCheck.reason === 'CODE_ON_OTHER_BRAND' ? 'الكود مستخدم لبراند آخر' : 'البراند له كود آخر مسجل'
        });
        return;
      }
    }

    let bKey = buildScopedBrandKey(brandName, category, clean.cosmeticBrand);
    if (strictCategory && category === 'cosmetic' && !clean.cosmeticBrand) {
      bKey = `cosmetic::${bKey}`;
    }
    if (!brandByKey.has(bKey)) {
      const nb = {
        name: brandName,
        nameKey: bKey,
        ...(clean.brandCode ? { brandCode: clean.brandCode } : {}),
        ...(clean.cosmeticBrand ? { cosmeticBrand: clean.cosmeticBrand } : {})
      };
      brandByKey.set(bKey, nb);
      workingBrands.push(nb);
      plan.newBrands.push(nb);
    }

    let dedupeKey = buildScopedDedupeKey(brandName, clean.strength, clean.dosageForm, category, clean.cosmeticBrand);
    if (strictCategory && category === 'cosmetic' && !clean.cosmeticBrand) {
      dedupeKey = `cosmetic:|${dedupeKey}`;
    }
    const normCode = clean.brandCode ? normalizeText(clean.brandCode) : '';
    if (seenInBatch.has(dedupeKey)) {
      const prevCode = seenDedupeCode.get(dedupeKey) || '';
      if (normCode && normCode !== prevCode) {
        const disambiguated = `${dedupeKey}#${normCode}`;
        if (seenInBatch.has(disambiguated)) {
          plan.duplicatesSkipped++;
          return;
        }
        dedupeKey = disambiguated;
      } else {
        plan.duplicatesSkipped++;
        return;
      }
    }
    seenInBatch.add(dedupeKey);
    seenDedupeCode.set(dedupeKey, normCode);

    let existing = variantByKey.get(dedupeKey);
    if (existing && strictCategory && (existing.category || 'drug') !== category) {
      dedupeKey = `${category}:${dedupeKey}${normCode ? `#${normCode}` : ''}`;
      existing = variantByKey.get(dedupeKey);
    }
    const incomingObj = {
      rowNum,
      brandName,
      brandKey: bKey,
      brandCode: clean.brandCode,
      cosmeticBrand: clean.cosmeticBrand,
      subLine: clean.subLine,
      strength: clean.strength,
      dosageForm: clean.dosageForm,
      activeIngredient: clean.activeIngredient,
      drugClass: clean.drugClass,
      targetType: clean.targetType,
      broadCategory: clean.broadCategory,
      indication: clean.indication,
      counselingTip: clean.counselingTip,
      manufacturer: clean.manufacturer,
      batch: clean.batch,
      refrigerated: refCheck.value,
      ...(forceComplete !== undefined ? { forceComplete } : {}),
      imageFilename: clean.imageFilename,
      category,
      dedupeKey
    };

    if (!existing) {
      plan.newVariants.push(incomingObj);
      return;
    }

    const existingClass = existing.drugClassId ? classMap.get(existing.drugClassId) : undefined;
    const existingInd = existing.indicationId ? indMap.get(existing.indicationId) : undefined;
    const fieldsToCheck = [
      { key: 'brandCode', cur: existing.brandCode, inc: clean.brandCode },
      { key: 'cosmeticBrand', cur: existing.cosmeticBrand, inc: clean.cosmeticBrand },
      { key: 'subLine', cur: existing.subLine, inc: clean.subLine },
      { key: 'activeIngredient', cur: existing.activeIngredient, inc: clean.activeIngredient },
      { key: 'drugClass', cur: existingClass, inc: clean.drugClass },
      { key: 'targetType', cur: existing.targetType, inc: clean.targetType },
      { key: 'broadCategory', cur: existing.broadCategory, inc: clean.broadCategory },
      { key: 'indication', cur: existingInd, inc: clean.indication },
      { key: 'counselingTip', cur: existing.counselingTip, inc: clean.counselingTip },
      { key: 'manufacturer', cur: existing.manufacturer, inc: clean.manufacturer },
      { key: 'batch', cur: existing.batch, inc: clean.batch },
      { key: 'refrigerated', cur: existing.refrigerated, inc: refCheck.explicit ? refCheck.value : undefined }
    ];

    const enrichFields = {};
    const conflictFields = [];

    for (const fc of fieldsToCheck) {
      if (fc.inc === undefined) continue;
      if (fc.cur === undefined) {
        enrichFields[fc.key] = fc.inc;
      } else if (normalizeText(String(fc.cur)) !== normalizeText(String(fc.inc))) {
        conflictFields.push({ field: fc.key, existing: fc.cur, incoming: fc.inc });
      }
    }

    if (clean.imageFilename) {
      if (!existing.imageFilename && !existing.imageId) {
        enrichFields.imageFilename = clean.imageFilename;
      } else if (existing.imageFilename && normalizeText(existing.imageFilename) !== normalizeText(clean.imageFilename)) {
        conflictFields.push({ field: 'imageFilename', existing: existing.imageFilename, incoming: clean.imageFilename });
      } else if (!existing.imageId || !existing.imageFilename) {
        enrichFields.imageFilename = clean.imageFilename;
      }
    }
    if (forceComplete && !existing.forceComplete) enrichFields.forceComplete = true;

    if (conflictFields.length > 0) {
      plan.conflicts.push({ rowNum, type: 'VARIANT_FIELDS', brandName, existingId: existing.id, fields: conflictFields, incoming: incomingObj });
    } else if (Object.keys(enrichFields).length > 0) {
      plan.enrichments.push({ rowNum, brandName, existingId: existing.id, fields: enrichFields });
    } else {
      plan.duplicatesSkipped++;
    }
  });

  return plan;
}
