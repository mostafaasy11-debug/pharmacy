// @ts-check
import { normalizeText } from './normalize.js';
import { getLookalikesFromIndex } from './lasa.js';
import { extractClassFamilyKey } from './categories.js';
import {
  hasDisplayableImage,
  normalizeIngredientKey,
  extractSpecificClassKey,
  findDistinctBrandEquivalents,
  findTherapeuticAlternatives
} from './search.js';
import { sortMistakesForReview } from './mistakes.js';

export const MODES = [
  { id: 'active_ingredient', label: 'المادة الفعالة (Active Ingredient)', labelEn: 'Active Ingredient', facet: 'ingredient', requires: ['activeIngredient'] },
  { id: 'drug_class', label: 'التصنيف الدوائي (Class)', labelEn: 'Drug Class', facet: 'class', requires: ['drugClassLabel'] },
  { id: 'brand_to_indication', label: 'من الاسم إلى الاستخدام', labelEn: 'Brand -> Indication', facet: 'indication', requires: ['indicationLabel'] },
  { id: 'indication_to_brand', label: 'ذكر اسم تجاري للاستخدام (Recall)', labelEn: 'Indication -> Brand (Recall)', facet: 'reverse-indication', requires: ['indicationLabel'] },
  { id: 'generic_equivalents', label: 'المثائل (نفس المادة الفعالة)', labelEn: 'Generic Equivalents (Same Active)', facet: 'equivalents', requires: ['activeIngredient'] },
  { id: 'therapeutic_alternatives', label: 'البدائل العلاجية (نفس التصنيف)', labelEn: 'Therapeutic Alternatives (Same Class)', facet: 'alternatives', requires: ['drugClassLabel', 'activeIngredient'] },
  { id: 'image', label: 'اختبار صورة العلبة (مادة فعالة / استخدام)', labelEn: 'Package Image Quiz', facet: 'visual', requires: ['imageId'] },
  { id: 'audio', label: 'التعرف السمعي (نطق)', labelEn: 'Audio Recognition', facet: 'audio', requires: [] },
  { id: 'lasa', label: 'تفريق الأسماء المتشابهة (LASA)', labelEn: 'Look-Alike Names (LASA)', facet: 'lasa', requires: ['activeIngredient'] },
  { id: 'refrigerated', label: 'أدوية الثلاجة', labelEn: 'Refrigerated Drugs', facet: 'refrigeration', requires: [] },
  { id: 'weakness', label: 'نقاط الضعف والمراجعة', labelEn: 'Weaknesses & Review', facet: 'mixed', requires: [] },
  { id: 'mistakes', label: 'مراجعة بنك الأخطاء فقط', labelEn: 'Mistakes Bank Review', facet: 'mixed', requires: [] },
  { id: 'flashcards', label: 'البطاقات السريعة (Flashcards)', labelEn: 'Flashcards Swipe Mode', facet: 'flashcard', requires: [] },
  { id: 'mixed', label: 'تدريب مختلط', labelEn: 'Mixed Practice', facet: 'mixed', requires: [] }
];

const REFRIG_OPT_AR = { yes: 'نعم — يحفظ في الثلاجة', no: 'لا — درجة حرارة الغرفة' };
const REFRIG_OPT_EN = { yes: 'Yes — Keep Refrigerated', no: 'No — Room Temperature' };

export function getModeLabel(modeId, lang = 'ar') {
  const m = MODES.find((x) => x.id === modeId);
  if (!m) return modeId || '';
  return lang === 'en' ? m.labelEn : m.label;
}

export function localizeQuizOption(opt, mode, lang = 'ar') {
  if (mode !== 'refrigerated') return opt;
  if (lang === 'en') {
    if (opt === REFRIG_OPT_AR.yes) return REFRIG_OPT_EN.yes;
    if (opt === REFRIG_OPT_AR.no) return REFRIG_OPT_EN.no;
    return opt;
  }
  if (opt === REFRIG_OPT_EN.yes) return REFRIG_OPT_AR.yes;
  if (opt === REFRIG_OPT_EN.no) return REFRIG_OPT_AR.no;
  return opt;
}

export function getQuestionPrompt(q, lang = 'ar') {
  const isEn = lang === 'en';
  if (!q) return '';
  if (q.mode === 'flashcards') {
    return isEn ? 'Tap the card to flip and review details:' : 'اضغط على البطاقة لقلبها ومراجعة التفاصيل:';
  }
  if (q.mode === 'refrigerated') {
    return isEn ? 'Does this item require refrigeration?' : 'هل يتطلب هذا الصنف الحفظ في الثلاجة؟';
  }
  if (q.mode === 'audio') {
    return isEn ? 'Listen to pronunciation and type the brand name:' : 'استمع للنطق واكتب الاسم التجاري الصحيح:';
  }
  if (q.mode === 'active_ingredient') {
    return isEn ? 'What is the active ingredient of this item?' : 'ما هي المادة الفعالة (Active Ingredient) لهذا الصنف؟';
  }
  if (q.mode === 'generic_equivalents') {
    return isEn
      ? 'Which of the following is a generic equivalent (same active ingredient) for this drug?'
      : 'أي من الأدوية التالية يُعد مثيلاً (نفس المادة الفعالة) لهذا الدواء؟';
  }
  if (q.mode === 'therapeutic_alternatives') {
    return isEn
      ? 'Which of the following is a therapeutic alternative (different active ingredient, same drug class) for this drug?'
      : 'أي من الأدوية التالية يُعد بديلاً علاجياً (مادة فعالة مختلفة من نفس التصنيف الدوائي) لهذا الدواء؟';
  }
  if (q.mode === 'image') {
    const isInd = String(q.id || '').endsWith(':img:ind');
    if (isInd) {
      return isEn
        ? 'From the package image shown: what is the primary indication?'
        : 'من صورة العبوة الظاهرة: ما هو الاستخدام الرئيسي (Primary Indication) لهذا الدواء؟';
    }
    return isEn
      ? 'From the package image shown: what is the active ingredient?'
      : 'من صورة العبوة الظاهرة: ما هي المادة الفعالة (Active Ingredient) لهذا الدواء؟';
  }
  if (q.mode === 'drug_class') {
    if (q.category === 'cosmetic') {
      return isEn ? 'What is the target skin / hair type for this product?' : 'ما هو نوع البشرة أو الشعر المستهدف لهذا المستحضر؟';
    }
    return isEn ? 'What is the drug class of this item?' : 'ما هو التصنيف الدوائي (Drug Class) لهذا الصنف؟';
  }
  if (q.mode === 'brand_to_indication') {
    return isEn ? 'What is the primary indication of this item?' : 'ما هو الاستخدام الرئيسي (Primary Indication) لهذا الصنف؟';
  }
  if (q.mode === 'lasa') {
    const byIngredient = q.clueKind ? q.clueKind === 'ingredient' : Boolean(q.activeIngredient && q.subject === q.activeIngredient);
    if (byIngredient) {
      return isEn
        ? 'Which of these look-alike brand names matches this active ingredient?'
        : 'أي اسم من هذه الأسماء المتشابهة هو الدواء ذو المادة الفعالة التالية؟';
    }
    return isEn
      ? 'Which of these look-alike brand names matches this indication?'
      : 'أي اسم من هذه الأسماء المتشابهة يُستخدم للدلالة التالية؟';
  }
  if (q.mode === 'indication_to_brand') {
    return isEn
      ? 'Name at least one brand in your library used for this indication:'
      : 'اذكر اسماً تجارياً واحداً على الأقل مسجلاً في مكتبتك لهذا الاستخدام:';
  }
  return q.prompt || '';
}

function shuffle(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Pick diverse distractors from DIFFERENT therapeutic families / broad categories so choices
 * never cluster in the same drug family (e.g. never 3 Macrolide options together).
 */
function pickSmartDistractors(target, pool, getValue, count, rng) {
  const targetVal = getValue(target);
  const targetNorm = normalizeText(targetVal);
  const targetClassNorm = normalizeText(target.drugClassLabel || '');
  const targetFamily = extractClassFamilyKey(target);

  const seenValues = new Set([targetNorm]);
  /** @type {Array<{ val: string, family: string, sameFamily: boolean, sameExactClass: boolean, tie: number }>} */
  const candidates = [];

  for (const item of pool) {
    const val = getValue(item);
    if (!val) continue;
    const norm = normalizeText(val);
    if (seenValues.has(norm)) continue;
    seenValues.add(norm);

    const itemClassNorm = normalizeText(item.drugClassLabel || '');
    const itemFamily = extractClassFamilyKey(item);
    const sameExactClass = Boolean(targetClassNorm && itemClassNorm && targetClassNorm === itemClassNorm);
    const sameFamily = Boolean(targetFamily && itemFamily && targetFamily === itemFamily);

    candidates.push({
      val,
      family: itemFamily || norm,
      sameFamily,
      sameExactClass,
      tie: rng()
    });
  }

  // Sort: completely different family & class first -> different exact class -> fallback
  candidates.sort((a, b) => {
    const rankA = (a.sameExactClass ? 2 : 0) + (a.sameFamily ? 1 : 0);
    const rankB = (b.sameExactClass ? 2 : 0) + (b.sameFamily ? 1 : 0);
    if (rankA !== rankB) return rankA - rankB;
    return a.tie - b.tie;
  });

  // Pass 1: pick at most ONE distractor per pharmacological family (maximum diversity)
  const chosen = [];
  const usedFamilies = new Set(targetFamily ? [targetFamily] : []);
  const deferred = [];

  for (const c of candidates) {
    if (chosen.length >= count) break;
    if (!c.sameExactClass && !usedFamilies.has(c.family)) {
      chosen.push(c.val);
      usedFamilies.add(c.family);
    } else {
      deferred.push(c);
    }
  }

  // Pass 2: if the database has fewer distinct families than `count`, fill remaining slots cleanly
  for (const c of deferred) {
    if (chosen.length >= count) break;
    chosen.push(c.val);
  }

  return chosen;
}

/**
 * Draw smart distractors from `primaryPool` first (e.g. other products in the same selected cosmetic brand),
 * and fall back gracefully to `fallbackPool` (other cosmetic products) if fewer than `count` exist.
 */
function pickDistractorsWithBrandPriority(target, primaryPool, fallbackPool, getValue, count, rng) {
  const safePrimary = primaryPool.filter((x) => normalizeText(x.brandName) !== normalizeText(target.brandName));
  const chosen = pickSmartDistractors(target, safePrimary, getValue, count, rng);
  if (chosen.length >= count || !fallbackPool || fallbackPool === primaryPool) {
    return chosen;
  }
  const taken = new Set([normalizeText(getValue(target)), ...chosen.map(normalizeText)]);
  const safeFallback = fallbackPool.filter((x) => {
    if (normalizeText(x.brandName) === normalizeText(target.brandName)) return false;
    const val = getValue(x);
    return Boolean(val && !taken.has(normalizeText(val)));
  });
  const extra = pickSmartDistractors(target, safeFallback, getValue, count - chosen.length, rng);
  return [...chosen, ...extra];
}

function metaFieldsFor(item) {
  return {
    category: item.category || 'drug',
    cosmeticBrand: item.cosmeticBrand || '',
    subLine: item.subLine || '',
    targetType: item.targetType || item.drugClassLabel || '',
    counselingTip: item.counselingTip || '',
    strength: item.strength || '',
    dosageForm: item.dosageForm || '',
    activeIngredient: item.activeIngredient || '',
    imageStatus: item.imageStatus || 'ok',
    aiImageStatus: item.aiImageStatus || 'unchecked',
    aiReason: item.aiReason || ''
  };
}

function imageFieldsFor(item, hideSuspectImages = true) {
  const rawHasImage = Boolean(item.imageId || item.imageFilename);
  const showImg = hasDisplayableImage(item, { hideSuspectImages });
  const placeholder = (!showImg && rawHasImage)
    ? (item.imageStatus === 'flagged' ? 'flagged' : 'suspect')
    : null;
  return {
    ...(showImg && item.imageId ? { imageId: item.imageId } : {}),
    ...(showImg && item.imageFilename ? { imageFilename: item.imageFilename } : {}),
    ...(placeholder ? { imagePlaceholder: placeholder } : {}),
    ...metaFieldsFor(item)
  };
}

/**
 * Build a single question for a specific mode. Returns null if unambiguous question cannot be built.
 * Note: Package-image questions NEVER ask for the Brand Name (which is printed on the box).
 * Questions about a drug's Class, Indication, Active Ingredient, or Refrigeration attach `imageId`
 * alongside `brandName` so the learner visually associates the package with its clinical info.
 */
function buildQuestion(item, mode, pool, rng, lasaIndex, hideSuspectImages = true, lang = 'ar', fallbackPool = null) {
  if (mode === 'flashcards') {
    return {
      id: `${item.id}:flash`,
      mode: 'flashcards',
      facet: 'flashcard',
      kind: 'flashcard',
      variantId: item.id,
      brandId: item.brandId,
      brandName: item.brandName || '',
      brandCode: item.brandCode || '',
      strength: item.strength || '',
      dosageForm: item.dosageForm || '',
      activeIngredient: item.activeIngredient || '',
      broadCategory: item.broadCategory || '',
      drugClassLabel: item.drugClassLabel || item.targetType || '',
      indicationLabel: item.indicationLabel || '',
      notes: item.notes || '',
      bookmarked: Boolean(item.bookmarked),
      refrigerated: Boolean(item.refrigerated),
      ...imageFieldsFor(item, hideSuspectImages),
      subtitle: [item.strength, item.dosageForm].filter(Boolean).join(' · '),
      prompt: getQuestionPrompt({ mode: 'flashcards' }, lang),
      answer: item.activeIngredient || item.indicationLabel || item.drugClassLabel || item.targetType || item.brandName
    };
  }

  if (mode === 'refrigerated') {
    const yesOpt = lang === 'en' ? REFRIG_OPT_EN.yes : REFRIG_OPT_AR.yes;
    const noOpt = lang === 'en' ? REFRIG_OPT_EN.no : REFRIG_OPT_AR.no;
    return {
      id: `${item.id}:ref`,
      mode,
      facet: 'refrigeration',
      kind: 'mcq',
      variantId: item.id,
      brandId: item.brandId,
      brandName: item.brandName || '',
      refrigerated: Boolean(item.refrigerated),
      ...imageFieldsFor(item, hideSuspectImages),
      subtitle: [item.strength, item.dosageForm].filter(Boolean).join(' · '),
      prompt: getQuestionPrompt({ mode }, lang),
      options: [yesOpt, noOpt],
      answer: item.refrigerated ? yesOpt : noOpt
    };
  }

  if (mode === 'audio') {
    return {
      id: `${item.id}:audio`,
      mode,
      facet: 'audio',
      kind: 'audio_type',
      variantId: item.id,
      brandId: item.brandId,
      brandName: item.brandName || '',
      refrigerated: Boolean(item.refrigerated),
      ...metaFieldsFor(item),
      subtitle: [item.strength, item.dosageForm].filter(Boolean).join(' · '),
      prompt: getQuestionPrompt({ mode }, lang),
      answer: item.brandName
    };
  }

  if (mode === 'active_ingredient') {
    if (!item.activeIngredient) return null;
    const distractors = pickDistractorsWithBrandPriority(item, pool, fallbackPool, (x) => x.activeIngredient, 3, rng);
    if (distractors.length < 1) return null;
    return {
      id: `${item.id}:ing`,
      mode,
      facet: 'ingredient',
      kind: 'mcq',
      variantId: item.id,
      brandId: item.brandId,
      brandName: item.brandName || '',
      refrigerated: Boolean(item.refrigerated),
      ...imageFieldsFor(item, hideSuspectImages),
      subtitle: [item.strength, item.dosageForm].filter(Boolean).join(' · '),
      prompt: getQuestionPrompt({ mode }, lang),
      options: shuffle([item.activeIngredient, ...distractors], rng),
      answer: item.activeIngredient
    };
  }

  if (mode === 'image') {
    if (!hasDisplayableImage(item, { hideSuspectImages })) return null;
    const ingDistractors = item.activeIngredient
      ? pickDistractorsWithBrandPriority(item, pool, fallbackPool, (x) => x.activeIngredient, 3, rng)
      : [];
    const indDistractors = item.indicationLabel
      ? pickDistractorsWithBrandPriority(item, pool, fallbackPool, (x) => x.indicationLabel, 3, rng)
      : [];

    /** @type {Array<'ingredient' | 'indication'>} */
    const choices = [];
    if (item.activeIngredient && ingDistractors.length >= 1) choices.push('ingredient');
    if (item.indicationLabel && indDistractors.length >= 1) choices.push('indication');
    if (choices.length === 0) return null;

    const ask = choices[Math.floor(rng() * choices.length)];
    if (ask === 'ingredient') {
      const qId = `${item.id}:img:ing`;
      return {
        id: qId,
        mode,
        facet: 'visual',
        kind: 'mcq',
        imageOnly: true,
        variantId: item.id,
        brandId: item.brandId,
        brandName: item.brandName || '',
        refrigerated: Boolean(item.refrigerated),
        ...imageFieldsFor(item, hideSuspectImages),
        prompt: getQuestionPrompt({ id: qId, mode }, lang),
        options: shuffle([item.activeIngredient, ...ingDistractors], rng),
        answer: item.activeIngredient
      };
    }
    const qId = `${item.id}:img:ind`;
    return {
      id: qId,
      mode,
      facet: 'visual',
      kind: 'mcq',
      imageOnly: true,
      variantId: item.id,
      brandId: item.brandId,
      brandName: item.brandName || '',
      refrigerated: Boolean(item.refrigerated),
      ...imageFieldsFor(item, hideSuspectImages),
      prompt: getQuestionPrompt({ id: qId, mode }, lang),
      options: shuffle([item.indicationLabel, ...indDistractors], rng),
      answer: item.indicationLabel
    };
  }

  if (mode === 'drug_class') {
    const clsVal = item.drugClassLabel || item.targetType;
    if (!clsVal) return null;
    const distractors = pickDistractorsWithBrandPriority(item, pool, fallbackPool, (x) => x.drugClassLabel || x.targetType, 3, rng);
    if (distractors.length < 1) return null;
    return {
      id: `${item.id}:cls`,
      mode,
      facet: 'class',
      kind: 'mcq',
      variantId: item.id,
      brandId: item.brandId,
      brandName: item.brandName || '',
      refrigerated: Boolean(item.refrigerated),
      ...imageFieldsFor(item, hideSuspectImages),
      subtitle: [item.strength, item.dosageForm].filter(Boolean).join(' · '),
      prompt: getQuestionPrompt({ mode, category: item.category || 'drug' }, lang),
      options: shuffle([clsVal, ...distractors], rng),
      answer: clsVal
    };
  }

  if (mode === 'brand_to_indication') {
    if (!item.indicationLabel) return null;
    const distractors = pickDistractorsWithBrandPriority(item, pool, fallbackPool, (x) => x.indicationLabel, 3, rng);
    if (distractors.length < 1) return null;
    return {
      id: `${item.id}:ind`,
      mode,
      facet: 'indication',
      kind: 'mcq',
      variantId: item.id,
      brandId: item.brandId,
      brandName: item.brandName || '',
      refrigerated: Boolean(item.refrigerated),
      ...imageFieldsFor(item, hideSuspectImages),
      subtitle: [item.strength, item.dosageForm].filter(Boolean).join(' · '),
      prompt: getQuestionPrompt({ mode }, lang),
      options: shuffle([item.indicationLabel, ...distractors], rng),
      answer: item.indicationLabel
    };
  }

  if (mode === 'lasa') {
    let alikes = getLookalikesFromIndex(item, pool, lasaIndex);
    if (alikes.length < 1 && fallbackPool && fallbackPool !== pool) {
      alikes = getLookalikesFromIndex(item, fallbackPool, lasaIndex);
    }
    if (alikes.length < 1) return null;
    const clue = item.activeIngredient || item.indicationLabel;
    const clueKind = item.activeIngredient ? 'ingredient' : 'indication';
    return {
      id: `${item.id}:lasa`,
      mode,
      facet: 'lasa',
      kind: 'mcq',
      variantId: item.id,
      brandId: item.brandId,
      brandName: item.brandName || '',
      refrigerated: Boolean(item.refrigerated),
      ...metaFieldsFor(item),
      clueKind,
      subject: clue,
      subtitle: [item.strength, item.dosageForm].filter(Boolean).join(' · '),
      prompt: getQuestionPrompt({ mode, clueKind }, lang),
      options: shuffle([item.brandName, ...alikes.map((a) => a.item.brandName)], rng),
      answer: item.brandName
    };
  }

  if (mode === 'indication_to_brand') {
    if (!item.indicationLabel) return null;
    const indKey = normalizeText(item.indicationLabel);
    const searchPool = fallbackPool || pool;
    const matchingBrands = Array.from(
      new Set(searchPool.filter((x) => normalizeText(x.indicationLabel) === indKey).map((x) => x.brandName))
    );
    return {
      id: `${indKey}:rev`,
      mode,
      facet: 'reverse-indication',
      kind: 'set_input',
      variantId: item.id,
      brandId: item.brandId,
      brandName: matchingBrands[0] || item.brandName || '',
      ...metaFieldsFor(item),
      indicationLabel: item.indicationLabel,
      prompt: getQuestionPrompt({ mode }, lang),
      expectedBrands: matchingBrands,
      answer: matchingBrands[0] || item.brandName
    };
  }

  if (mode === 'generic_equivalents') {
    if ((item.category || 'drug') !== 'drug') return null;
    const drugPool = (fallbackPool || pool).filter((x) => (x.category || 'drug') === 'drug');
    const equivalents = findDistinctBrandEquivalents(item, drugPool);
    if (equivalents.length < 1) return null;

    const targetIngKey = normalizeIngredientKey(item.activeIngredient);
    const targetBrandKey = normalizeText(item.brandName || '');
    const sameIngBrands = new Set([targetBrandKey]);
    for (const x of drugPool) {
      if (normalizeIngredientKey(x.activeIngredient) === targetIngKey) {
        const bk = normalizeText(x.brandName || '');
        if (bk) sameIngBrands.add(bk);
      }
    }

    const distractorCandidates = drugPool.filter((x) => {
      const bk = normalizeText(x.brandName || '');
      if (!bk || sameIngBrands.has(bk)) return false;
      const ingKey = normalizeIngredientKey(x.activeIngredient);
      return Boolean(ingKey && ingKey !== targetIngKey);
    });
    const distractors = pickSmartDistractors(item, distractorCandidates, (x) => x.brandName, 3, rng);
    if (distractors.length < 3) return null;

    const correctItem = equivalents[Math.floor(rng() * equivalents.length)];
    const correctBrandKey = normalizeText(correctItem.brandName || '');
    const relatedItems = equivalents
      .filter((e) => normalizeText(e.brandName || '') !== correctBrandKey)
      .slice(0, 6)
      .map((e) => e.brandName);

    return {
      id: `${item.id}:equiv`,
      mode,
      facet: 'equivalents',
      kind: 'mcq',
      variantId: item.id,
      brandId: item.brandId,
      brandName: item.brandName || '',
      refrigerated: Boolean(item.refrigerated),
      ...imageFieldsFor(item, hideSuspectImages),
      subtitle: [item.strength, item.dosageForm].filter(Boolean).join(' · '),
      prompt: getQuestionPrompt({ mode }, lang),
      options: shuffle([correctItem.brandName, ...distractors], rng),
      answer: correctItem.brandName,
      relatedItems,
      revealDetail: {
        activeIngredient: item.activeIngredient || '',
        correctBrand: correctItem.brandName
      }
    };
  }

  if (mode === 'therapeutic_alternatives') {
    if ((item.category || 'drug') !== 'drug') return null;
    const drugPool = (fallbackPool || pool).filter((x) => (x.category || 'drug') === 'drug');
    const alternatives = findTherapeuticAlternatives(item, drugPool);
    if (alternatives.length < 1) return null;

    const targetIngKey = normalizeIngredientKey(item.activeIngredient);
    const targetBrandKey = normalizeText(item.brandName || '');
    const targetClassKey = normalizeText(item.drugClassLabel || '');
    const targetFamilyKey = extractClassFamilyKey(item);
    const targetSpecKey = extractSpecificClassKey(item);

    const excludedBrandKeys = new Set([
      targetBrandKey,
      ...alternatives.map((a) => normalizeText(a.brandName || '')).filter(Boolean)
    ]);
    for (const x of drugPool) {
      const bk = normalizeText(x.brandName || '');
      if (!bk || excludedBrandKeys.has(bk)) continue;
      const xIng = normalizeIngredientKey(x.activeIngredient);
      const xClass = normalizeText(x.drugClassLabel || '');
      const xFam = extractClassFamilyKey(x);
      const xSpec = extractSpecificClassKey(x);
      if (
        (targetIngKey && xIng === targetIngKey) ||
        (targetClassKey && xClass === targetClassKey) ||
        (targetFamilyKey && xFam && xFam === targetFamilyKey) ||
        (targetSpecKey && xSpec && xSpec === targetSpecKey)
      ) {
        excludedBrandKeys.add(bk);
      }
    }

    const distractorCandidates = drugPool.filter((x) => {
      const bk = normalizeText(x.brandName || '');
      return Boolean(bk && !excludedBrandKeys.has(bk) && x.drugClassLabel && x.activeIngredient);
    });
    const distractors = pickSmartDistractors(item, distractorCandidates, (x) => x.brandName, 3, rng);
    if (distractors.length < 3) return null;

    const correctItem = alternatives[Math.floor(rng() * alternatives.length)];
    const correctBrandKey = normalizeText(correctItem.brandName || '');
    const relatedItems = alternatives
      .filter((a) => normalizeText(a.brandName || '') !== correctBrandKey)
      .slice(0, 6)
      .map((a) => ({ brandName: a.brandName, activeIngredient: a.activeIngredient || '' }));

    return {
      id: `${item.id}:alt`,
      mode,
      facet: 'alternatives',
      kind: 'mcq',
      variantId: item.id,
      brandId: item.brandId,
      brandName: item.brandName || '',
      refrigerated: Boolean(item.refrigerated),
      ...imageFieldsFor(item, hideSuspectImages),
      subtitle: [item.strength, item.dosageForm].filter(Boolean).join(' · '),
      prompt: getQuestionPrompt({ mode }, lang),
      options: shuffle([correctItem.brandName, ...distractors], rng),
      answer: correctItem.brandName,
      relatedItems,
      revealDetail: {
        drugClassLabel: item.drugClassLabel || '',
        targetBrand: item.brandName || '',
        targetActiveIngredient: item.activeIngredient || '',
        alternativeBrand: correctItem.brandName,
        alternativeActiveIngredient: correctItem.activeIngredient || ''
      }
    };
  }

  return null;
}

/**
 * Build an O(1)-per-item availability check matching `pickSmartDistractors(item, safePool, getValue, ...)`.
 * Avoids O(N^2) eligibility scans when `categoryPool` has thousands of drugs.
 * @param {any[]} pool
 * @param {(x: any) => any} getValue
 */
function createDistractorChecker(pool, getValue) {
  /** @type {Map<string, string>} */
  const valToBrand = new Map();
  /** @type {Map<string, number>} */
  const exclusiveByBrand = new Map();

  for (const it of pool) {
    const raw = getValue(it);
    if (!raw) continue;
    const valNorm = normalizeText(raw);
    const brandNorm = normalizeText(it.brandName);
    const cur = valToBrand.get(valNorm);
    if (cur === undefined) {
      valToBrand.set(valNorm, brandNorm);
      exclusiveByBrand.set(brandNorm, (exclusiveByBrand.get(brandNorm) || 0) + 1);
    } else if (cur !== '__MULTI__' && cur !== brandNorm) {
      valToBrand.set(valNorm, '__MULTI__');
      exclusiveByBrand.set(cur, (exclusiveByBrand.get(cur) || 1) - 1);
    }
  }

  const totalVals = valToBrand.size;
  return (item) => {
    const raw = getValue(item);
    if (!raw) return false;
    const valNorm = normalizeText(raw);
    const brandNorm = normalizeText(item.brandName);
    const otherVals = totalVals - (valToBrand.has(valNorm) ? 1 : 0);
    const exclusiveOthers =
      (exclusiveByBrand.get(brandNorm) || 0) - (valToBrand.get(valNorm) === brandNorm ? 1 : 0);
    return otherVals - exclusiveOthers >= 1;
  };
}

/**
 * O(1)-per-item eligibility checker for `generic_equivalents` (drugs only).
 * Requires >= 1 distinct-brand generic equivalent AND >= 3 distinct-brand non-equivalent distractors.
 * @param {any[]} drugPool
 */
function createGenericEquivalentsChecker(drugPool) {
  /** @type {Map<string, Set<string>>} */
  const brandsByIng = new Map();
  /** @type {Set<string>} */
  const allIngBrands = new Set();

  for (const it of drugPool) {
    if ((it.category || 'drug') !== 'drug') continue;
    const bk = normalizeText(it.brandName || '');
    const ingKey = normalizeIngredientKey(it.activeIngredient);
    if (!bk || !ingKey) continue;
    allIngBrands.add(bk);
    let set = brandsByIng.get(ingKey);
    if (!set) {
      set = new Set();
      brandsByIng.set(ingKey, set);
    }
    set.add(bk);
  }

  return (item) => {
    if ((item.category || 'drug') !== 'drug') return false;
    const bk = normalizeText(item.brandName || '');
    const ingKey = normalizeIngredientKey(item.activeIngredient);
    if (!bk || !ingKey) return false;
    const eqBrands = brandsByIng.get(ingKey);
    if (!eqBrands) return false;
    const eqCount = eqBrands.size - (eqBrands.has(bk) ? 1 : 0);
    if (eqCount < 1) return false;
    const distractorCount = allIngBrands.size - eqBrands.size;
    return distractorCount >= 3;
  };
}

/**
 * O(1)-per-item eligibility checker for `therapeutic_alternatives` (drugs only).
 * Requires >= 1 distinct-brand different-ingredient therapeutic alternative in the same class
 * AND >= 3 distinct-brand distractors outside the same class, family, and active ingredient.
 * @param {any[]} drugPool
 */
function createTherapeuticAlternativesChecker(drugPool) {
  /** @type {Set<string>} */
  const allValidBrands = new Set();
  /** @type {Map<string, Set<string>>} */
  const brandsByIng = new Map();
  /** @type {Map<string, Set<string>>} */
  const brandsByClass = new Map();
  /** @type {Map<string, Set<string>>} */
  const brandsByFamily = new Map();
  /** @type {Map<string, Set<string>>} */
  const brandsBySpec = new Map();
  /** @type {Map<string, Map<string, Set<string>>>} */
  const classBrandIngs = new Map();
  /** @type {Map<string, Map<string, Set<string>>>} */
  const specBrandIngs = new Map();

  const addToSetMap = (map, key, val) => {
    if (!key) return;
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(val);
  };
  const addToNested = (map, outerKey, bk, ingKey) => {
    if (!outerKey) return;
    let inner = map.get(outerKey);
    if (!inner) {
      inner = new Map();
      map.set(outerKey, inner);
    }
    let ings = inner.get(bk);
    if (!ings) {
      ings = new Set();
      inner.set(bk, ings);
    }
    ings.add(ingKey);
  };

  for (const it of drugPool) {
    if ((it.category || 'drug') !== 'drug') continue;
    const bk = normalizeText(it.brandName || '');
    if (!bk) continue;
    const ingKey = normalizeIngredientKey(it.activeIngredient);
    const clsKey = normalizeText(it.drugClassLabel || '');
    const famKey = extractClassFamilyKey(it);
    const specKey = extractSpecificClassKey(it);

    addToSetMap(brandsByIng, ingKey, bk);
    addToSetMap(brandsByClass, clsKey, bk);
    addToSetMap(brandsByFamily, famKey, bk);
    addToSetMap(brandsBySpec, specKey, bk);

    if (ingKey && clsKey) {
      allValidBrands.add(bk);
      addToNested(classBrandIngs, clsKey, bk, ingKey);
      addToNested(specBrandIngs, specKey, bk, ingKey);
    }
  }

  const hasDiffIngBrand = (nestedMap, key, targetBrandKey, targetIngKey) => {
    if (!key) return false;
    const inner = nestedMap.get(key);
    if (!inner) return false;
    for (const [bk, ings] of inner.entries()) {
      if (bk === targetBrandKey) continue;
      for (const ing of ings) {
        if (ing !== targetIngKey) return true;
      }
    }
    return false;
  };

  return (item) => {
    if ((item.category || 'drug') !== 'drug') return false;
    const bk = normalizeText(item.brandName || '');
    const ingKey = normalizeIngredientKey(item.activeIngredient);
    const clsKey = normalizeText(item.drugClassLabel || '');
    if (!bk || !ingKey || !clsKey) return false;

    const specKey = extractSpecificClassKey(item);
    const hasAlt =
      hasDiffIngBrand(classBrandIngs, clsKey, bk, ingKey) ||
      hasDiffIngBrand(specBrandIngs, specKey, bk, ingKey);
    if (!hasAlt) return false;

    const famKey = extractClassFamilyKey(item);
    const sIng = brandsByIng.get(ingKey);
    const sCls = brandsByClass.get(clsKey);
    const sFam = famKey ? brandsByFamily.get(famKey) : undefined;
    const sSpec = specKey ? brandsBySpec.get(specKey) : undefined;

    const roughLowerBound =
      allValidBrands.size -
      (sIng?.size || 0) -
      (sCls?.size || 0) -
      (sFam?.size || 0) -
      (sSpec?.size || 0) -
      1;
    if (roughLowerBound >= 3) return true;

    let validDistractors = 0;
    for (const candBrand of allValidBrands) {
      if (candBrand === bk) continue;
      if (sIng?.has(candBrand)) continue;
      if (sCls?.has(candBrand)) continue;
      if (sFam?.has(candBrand)) continue;
      if (sSpec?.has(candBrand)) continue;
      validDistractors++;
      if (validDistractors >= 3) return true;
    }
    return false;
  };
}

/**
 * Check eligibility of items for a given mode (Rule 4A).
 * Distractors and LASA look-alikes draw from same cosmetic brand first (if filtered),
 * falling back to `categoryPool` so filtering by `broadCategory` or `cosmeticBrand` never breaks MCQs.
 */
export function checkEligibility(items, mode, opts = {}) {
  const category = opts.category || 'drug';
  const classFilter = opts.classFilter || '';
  const cosmeticBrand = String(opts.cosmeticBrand || opts.cosmeticBrandFilter || '').trim();
  const normCosmeticBrand = normalizeText(cosmeticBrand);
  const bookmarksOnly = Boolean(opts.bookmarksOnly);
  const mistakes = Array.isArray(opts.mistakes) ? opts.mistakes : [];
  const mistakeIds = new Set(mistakes.map((m) => m.variantId || m.id));
  const lasaIndex = opts.lasaIndex;
  const hideSuspectImages = opts.hideSuspectImages !== false;

  const categoryPool = items.filter((it) => (it.category || 'drug') === category);
  const brandPool = normCosmeticBrand
    ? categoryPool.filter((it) => normalizeText(it.cosmeticBrand || '') === normCosmeticBrand)
    : categoryPool;

  const scoped = brandPool.filter((it) => {
    if (classFilter && it.broadCategory !== classFilter && it.drugClassLabel !== classFilter && it.targetType !== classFilter) return false;
    if (bookmarksOnly && !it.bookmarked) return false;
    return true;
  });

  if (category === 'cosmetic' && (mode === 'generic_equivalents' || mode === 'therapeutic_alternatives')) {
    return {
      totalInScope: scoped.length,
      categoryPool,
      brandPool,
      scoped,
      eligible: [],
      excludedCount: scoped.length
    };
  }

  const hasIngDist =
    mode === 'active_ingredient' || mode === 'image'
      ? createDistractorChecker(categoryPool, (x) => x.activeIngredient)
      : null;
  const hasIndDist =
    mode === 'brand_to_indication' || mode === 'image'
      ? createDistractorChecker(categoryPool, (x) => x.indicationLabel)
      : null;
  const hasClsDist =
    mode === 'drug_class'
      ? createDistractorChecker(categoryPool, (x) => x.drugClassLabel || x.targetType)
      : null;
  const hasEquivElig =
    mode === 'generic_equivalents'
      ? createGenericEquivalentsChecker(categoryPool)
      : null;
  const hasAltElig =
    mode === 'therapeutic_alternatives'
      ? createTherapeuticAlternativesChecker(categoryPool)
      : null;

  const eligible = scoped.filter((it) => {
    if (mode === 'active_ingredient') return Boolean(hasIngDist && hasIngDist(it));
    if (mode === 'generic_equivalents') return Boolean(hasEquivElig && hasEquivElig(it));
    if (mode === 'therapeutic_alternatives') return Boolean(hasAltElig && hasAltElig(it));
    if (mode === 'image') {
      return Boolean(
        hasDisplayableImage(it, { hideSuspectImages }) &&
        ((hasIngDist && hasIngDist(it)) || (hasIndDist && hasIndDist(it)))
      );
    }
    if (mode === 'brand_to_indication') return Boolean(hasIndDist && hasIndDist(it));
    if (mode === 'indication_to_brand') return Boolean(it.indicationLabel);
    if (mode === 'drug_class') return Boolean(hasClsDist && hasClsDist(it));
    if (mode === 'lasa') return getLookalikesFromIndex(it, categoryPool, lasaIndex, { limit: 1 }).length > 0;
    if (mode === 'mistakes') return mistakeIds.has(it.id);
    return true; // audio, refrigerated, weakness, flashcards, mixed
  });

  return {
    totalInScope: scoped.length,
    categoryPool,
    brandPool,
    scoped,
    eligible,
    excludedCount: scoped.length - eligible.length
  };
}

/**
 * Generate a deterministic batch of quiz questions.
 */
export function generateQuizBatch(items, opts = {}) {
  const category = opts.category || 'drug';
  const mode = opts.mode || 'drug_class';
  const batchSize = opts.batchSize || 10;
  const rng = opts.rng || Math.random;
  const cards = opts.cards || [];
  const mistakes = opts.mistakes || [];
  const now = opts.now || Date.now();
  const lasaIndex = opts.lasaIndex;
  const hideSuspectImages = opts.hideSuspectImages !== false;
  const lang = opts.lang === 'en' ? 'en' : 'ar';

  const { eligible, categoryPool, brandPool, excludedCount, totalInScope } = checkEligibility(items, mode, opts);
  if (eligible.length === 0) {
    return { questions: [], excludedCount, totalInScope, skippedCount: 0 };
  }

  let ordered = shuffle(eligible, rng);

  // For weakness mode, prioritize due cards and cards with highest lapses
  if (mode === 'weakness') {
    const dueMap = new Map();
    for (const c of cards) {
      const score = (c.due <= now ? 100 : 0) + (c.lapses || 0) * 10;
      dueMap.set(c.brandId, Math.max(dueMap.get(c.brandId) || 0, score));
    }
    ordered.sort((a, b) => (dueMap.get(b.brandId) || 0) - (dueMap.get(a.brandId) || 0));
  } else if (mode === 'mistakes') {
    const sortedMistakes = sortMistakesForReview(mistakes, now);
    const rankMap = new Map(sortedMistakes.map((m, idx) => [m.variantId || m.id, idx]));
    ordered.sort((a, b) => (rankMap.get(a.id) ?? 999999) - (rankMap.get(b.id) ?? 999999));
  }

  const questions = [];
  const seenKeys = new Set();
  let skippedCount = 0;
  const primaryPool = brandPool.length > 0 ? brandPool : categoryPool;
  const includeRefrigInMixed = category !== 'cosmetic' || categoryPool.some((x) => Boolean(x.refrigerated));
  const isMixedMulti = mode === 'mixed' || mode === 'weakness' || mode === 'mistakes';
  const mixedEquivChecker = isMixedMulti && category !== 'cosmetic' ? createGenericEquivalentsChecker(categoryPool) : null;
  const mixedAltChecker = isMixedMulti && category !== 'cosmetic' ? createTherapeuticAlternativesChecker(categoryPool) : null;

  for (const item of ordered) {
    if (questions.length >= batchSize) break;
    if (isMixedMulti) {
      const availModes = shuffle([
        'audio',
        ...(includeRefrigInMixed ? ['refrigerated'] : []),
        ...(item.activeIngredient ? ['active_ingredient'] : []),
        ...(item.drugClassLabel || item.targetType ? ['drug_class'] : []),
        ...(item.indicationLabel ? ['brand_to_indication'] : []),
        ...(mixedEquivChecker && mixedEquivChecker(item) ? ['generic_equivalents'] : []),
        ...(mixedAltChecker && mixedAltChecker(item) ? ['therapeutic_alternatives'] : []),
        ...(hasDisplayableImage(item, { hideSuspectImages }) && (item.activeIngredient || item.indicationLabel) ? ['image'] : []),
        ...(getLookalikesFromIndex(item, categoryPool, lasaIndex, { limit: 1 }).length > 0 ? ['lasa'] : [])
      ], rng);
      let q = null;
      for (const m of availModes) {
        const cand = buildQuestion(item, m, primaryPool, rng, lasaIndex, hideSuspectImages, lang, categoryPool);
        if (cand && !seenKeys.has(cand.id)) { q = cand; break; }
      }
      if (!q) { skippedCount++; continue; }
      seenKeys.add(q.id);
      questions.push(q);
      continue;
    }

    const q = buildQuestion(item, mode, primaryPool, rng, lasaIndex, hideSuspectImages, lang, categoryPool);
    if (!q || seenKeys.has(q.id)) {
      skippedCount++;
      continue;
    }
    seenKeys.add(q.id);
    questions.push(q);
  }

  return { questions, excludedCount, totalInScope, skippedCount };
}
