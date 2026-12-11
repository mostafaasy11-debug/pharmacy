// @ts-check
import { normalizeText, normalizeSearch } from './normalize.js';

export const ROUTINE_PROFILES = [
  { id: 'oily_combo', en: 'Oily / Combination Skin', ar: 'بشرة دهنية / مختلطة' },
  { id: 'acne_prone', en: 'Acne-Prone Skin', ar: 'بشرة معرضة لحب الشباب' },
  { id: 'dry_sensitive', en: 'Dry / Sensitive Skin', ar: 'بشرة جافة / حساسة' },
  { id: 'pigmentation', en: 'Dark Spots / Melasma / Brightening', ar: 'تصبغات وبقع وتفتيح' },
  { id: 'anti_aging', en: 'Anti-Aging / Wrinkles', ar: 'مقاومة التجاعيد' },
  { id: 'hair_loss', en: 'Hair Loss / Thinning', ar: 'تساقط الشعر' },
  { id: 'dry_curly_hair', en: 'Dry / Frizzy / Curly Hair', ar: 'شعر جاف / هايش / كيرلي' }
];

export const ROUTINE_SCOPES = [
  { id: 'full_routine', en: 'Full AM / PM Routine', ar: 'روتين كامل صباحي ومسائي' },
  { id: 'cleanser', en: 'Cleanser Only', ar: 'غسول فقط' },
  { id: 'moisturizer', en: 'Moisturizer Only', ar: 'مرطب فقط' },
  { id: 'sunscreen', en: 'Sunscreen Only', ar: 'واقي شمس فقط' },
  { id: 'serum_treatment', en: 'Serum / Treatment Only', ar: 'سيروم أو علاج فقط' },
  { id: 'eye_care', en: 'Eye Contour Only', ar: 'كريم عين فقط' },
  { id: 'shampoo_hair', en: 'Shampoo / Hair Product Only', ar: 'شامبو أو منتج شعر فقط' }
];

export const MAX_ROUTINE_CANDIDATES = 45;

const HAIR_PROFILES = new Set(['hair_loss', 'dry_curly_hair']);

const STEP_RULES = {
  sunscreen: {
    broad: /sun protection|sunscreen|spf/i,
    primary: /\b(sunscreen|sunblock|spf\s*\d*|sun\s*(fluid|gel|cream|lotion|mist|spray|stick|oil|milk)|anthelios|uv\s*(fluid|mune|defense|protect)|photoderm|solar|sun\s*care)\b/i,
    secondary: /\b(uva|uvb|broad[\s-]?spectrum|photoaging|sun\s*protection|tinted\s*spf)\b/i
  },
  eye_care: {
    broad: /eye/i,
    primary: /\b(eye\s*(contour|cream|gel|serum|roll[\s-]?on|patch|care|balm)|under[\s-]?eye|dark\s*circles?|puffiness|peri[\s-]?orbital|contour\s*des\s*yeux)\b/i,
    secondary: /\b(eye\s*area|crow'?s\s*feet)\b/i
  },
  shampoo_hair: {
    broad: /hair care/i,
    primary: /\b(shampoo|conditioner|hair\s*(mask|serum|oil|lotion|spray|mist|cream|ampoule|tonic|foam|balm)|leave[\s-]?in|scalp|anti[\s-]?hair\s*loss|anti[\s-]?dandruff|dercos|capixy|clary|anaphase|follicle|hair\s*fall)\b/i,
    secondary: /\b(hair|curly|frizzy|split\s*ends|keratin|biotin|procapil|redensyl|caffeine\s*scalp)\b/i
  },
  cleanser: {
    broad: /cleanser/i,
    primary: /\b(cleanser|cleansing|face\s*wash|facial\s*wash|gel\s*wash|foam(ing)?\s*(wash|cleanser|gel)?|micellar|moussant|scrub|exfoliating\s*wash|soap[\s-]?free|wash\s*gel|bar\s*soap|cleansing\s*bar)\b/i,
    secondary: /\b(wash|rinse[\s-]?off|makeup\s*remover|purifying\s*gel|foaming)\b/i
  },
  moisturizer: {
    broad: /moistur/i,
    primary: /\b(moisturi[sz](er|ing)|hydrat(ing|ion)\s*(cream|gel|lotion|balm|emulsion)|hydra\s*(cream|gel|balm)|barrier\s*(cream|balm|repair)|soothing\s*(cream|balm)|repair\s*(cream|balm)|baume|emollient|gel[\s-]?cream|lotion|cream)\b/i,
    secondary: /\b(ceramide|panthenol|shea\s*butter|glycerin|squalane|cicaplast|lipikar|atoderm|hydrabio|sensibio)\b/i
  },
  serum_treatment: {
    broad: /serum|treatment/i,
    primary: /\b(serum|ampoule|concentrate|booster|essence|treatment|spot\s*(gel|cream|corrector|treatment)|corrector|peel(ing)?|retinol|retinal|adapalene|azelaic|niacinamide|vitamin\s*c|ascorbic|glycolic|salicylic|alpha\s*arbutin|kojic|tranexamic|hydroquinone|lightening|whitening|brightening|depigment|anti[\s-]?blemish|effaclar\s*duo|melatex)\b/i,
    secondary: /\b(bha|aha|pha|peptide|collagen|hyaluronic|bakuchiol|resveratrol|anti[\s-]?aging|wrinkle|melasma|hyperpigmentation)\b/i
  }
};

const PROFILE_RULES = {
  oily_combo: {
    positive: /\b(oily|combination|combo|sebum|shine|mattify|matte|pore|non[\s-]?comedogenic|oil[\s-]?free|oil[\s-]?control|sebaclar|effaclar|sebium|normaderm|zinc|niacinamide|salicylic|gel[\s-]?cream|fluid|lightweight|all\s*skin)\b/i,
    negative: /\b(very\s*dry|atopic|extra\s*rich|heavy\s*ointment|hair\s*care|shampoo|conditioner)\b/i
  },
  acne_prone: {
    positive: /\b(acne|blemish|pimple|comedon|blackhead|whitehead|breakout|oily|sebaclar|effaclar|sebium|normaderm|starville\s*acne|salicylic|benzoyl|niacinamide|zinc|tea\s*tree|azelaic|retinol|adapalene|non[\s-]?comedogenic|oil[\s-]?free|purifying|soothing\s*moisturizer\s*during\s*acne)\b/i,
    negative: /\b(hair\s*care|shampoo|conditioner|curly\s*hair|hair\s*loss|very\s*dry\s*body)\b/i
  },
  dry_sensitive: {
    positive: /\b(dry|very\s*dry|sensitive|reactive|atopic|eczema|redness|rosacea|irritat|sooth|calm|barrier|ceramide|panthenol|shea|glycerin|hyaluronic|thermal|fragrance[\s-]?free|gentle|hydrat|atoderm|lipikar|cicaplast|sensibio|toleriane|cerave|eucerin\s*urea|all\s*skin)\b/i,
    negative: /\b(hair\s*care|shampoo|conditioner|scrub|strong\s*peel|high\s*alcohol)\b/i
  },
  pigmentation: {
    positive: /\b(pigment|hyperpigment|dark\s*spot|melasma|post[\s-]?acne\s*marks?|brighten|whiten|lighten|even\s*tone|radiance|glow|melatex|pigmentbio|thiamidol|alpha\s*arbutin|arbutin|kojic|tranexamic|vitamin\s*c|ascorbic|niacinamide|azelaic|glycolic|licorice|spf|sun\s*protection|sunscreen)\b/i,
    negative: /\b(hair\s*care|shampoo|conditioner|hair\s*loss)\b/i
  },
  anti_aging: {
    positive: /\b(anti[\s-]?ag(e|ing)|wrinkle|fine\s*line|firm(ing)?|elasticity|lift(ing)?|collagen|retinol|retinal|peptide|hyaluronic|vitamin\s*c|antioxidant|resveratrol|bakuchiol|niacinamide|liftactiv|hyalu\s*b5|redermic|photoaging|spf|sunscreen|eye\s*contour)\b/i,
    negative: /\b(hair\s*care|shampoo|conditioner|hair\s*loss)\b/i
  },
  hair_loss: {
    positive: /\b(hair\s*loss|hair\s*fall|thinning|alopecia|shedding|weak\s*hair|scalp|follicle|growth|density|anti[\s-]?hair\s*loss|procapil|redensyl|anagain|biotin|caffeine|aminexil|rosemary|saw\s*palmetto|dercos|capixy|clary|anaphase|hair\s*care|shampoo|ampoule|hair\s*lotion|hair\s*spray)\b/i,
    negative: /\b(sunscreen|sun\s*protection|eye\s*contour|micellar|face\s*wash|facial\s*cleanser|body\s*deodorant|intimate)\b/i
  },
  dry_curly_hair: {
    positive: /\b(dry\s*hair|frizzy|frizz|curly|coily|wavy|damaged\s*hair|split\s*ends|breakage|brittle|moisturizing\s*shampoo|sulfate[\s-]?free|leave[\s-]?in|hair\s*mask|conditioner|hair\s*cream|hair\s*oil|hair\s*serum|keratin|argan|shea|coconut|panthenol|hyaluronic|clary|hair\s*care)\b/i,
    negative: /\b(sunscreen|sun\s*protection|eye\s*contour|micellar|face\s*wash|facial\s*cleanser|body\s*deodorant|intimate)\b/i
  }
};

function buildItemText(item) {
  return [
    item.brandName,
    item.cosmeticBrand,
    item.subLine,
    item.dosageForm,
    item.broadCategory,
    item.targetType,
    item.drugClassLabel,
    item.activeIngredient,
    item.indicationLabel,
    item.counselingTip
  ]
    .filter(Boolean)
    .join(' ');
}

function scoreStepMatch(item, step) {
  const rule = STEP_RULES[step];
  if (!rule) return 0;
  const broad = String(item.broadCategory || '');
  const formAndName = [item.brandName, item.subLine, item.dosageForm].filter(Boolean).join(' ');
  const rest = [item.activeIngredient, item.indicationLabel, item.targetType, item.counselingTip].filter(Boolean).join(' ');

  let score = 0;
  if (rule.broad.test(broad)) score += 6;
  if (rule.primary.test(formAndName)) score += 8;
  else if (rule.primary.test(rest)) score += 4;
  if (rule.secondary.test(formAndName)) score += 3;
  else if (rule.secondary.test(rest)) score += 1.5;

  // Disambiguate overlapping terms (e.g., SPF lotion is sunscreen, not plain moisturizer; eye cream is eye_care)
  if (step === 'moisturizer' && STEP_RULES.sunscreen.primary.test(formAndName)) score -= 6;
  if (step === 'moisturizer' && STEP_RULES.eye_care.primary.test(formAndName)) score -= 4;
  if (step === 'moisturizer' && STEP_RULES.cleanser.primary.test(formAndName)) score -= 6;
  if (step === 'moisturizer' && STEP_RULES.shampoo_hair.broad.test(broad)) score -= 8;
  if (step === 'cleanser' && STEP_RULES.shampoo_hair.broad.test(broad)) score -= 8;
  if (step === 'serum_treatment' && STEP_RULES.cleanser.primary.test(formAndName)) score -= 4;
  if (step === 'serum_treatment' && STEP_RULES.sunscreen.primary.test(formAndName)) score -= 4;

  return Math.max(0, score);
}

function classifyPrimaryStep(item) {
  const order = ['sunscreen', 'eye_care', 'shampoo_hair', 'cleanser', 'serum_treatment', 'moisturizer'];
  let bestStep = 'other';
  let bestScore = 0;
  for (const s of order) {
    const sc = scoreStepMatch(item, s);
    if (sc > bestScore) {
      bestScore = sc;
      bestStep = s;
    }
  }
  return bestScore >= 4 ? bestStep : 'other';
}

function scoreItemForProfile(item, profile) {
  const rule = PROFILE_RULES[profile];
  if (!rule) return 0;
  const target = [item.targetType, item.drugClassLabel].filter(Boolean).join(' ');
  const ind = [item.indicationLabel, item.activeIngredient].filter(Boolean).join(' ');
  const full = buildItemText(item);
  const broad = String(item.broadCategory || '');

  let score = 0;
  if (rule.positive.test(target)) score += 8;
  if (rule.positive.test(ind)) score += 5;
  if (rule.positive.test(full)) score += 2;
  if (rule.negative.test(full)) score -= 10;

  const isHairProfile = HAIR_PROFILES.has(profile);
  const isHairItem = /hair\s*care/i.test(broad) || scoreStepMatch(item, 'shampoo_hair') >= 6;
  if (isHairProfile && isHairItem) score += 8;
  if (isHairProfile && !isHairItem) score -= 8;
  if (!isHairProfile && isHairItem) score -= 10;
  if (!isHairProfile && /skin\s*care|sun\s*protection/i.test(broad)) score += 3;

  // Slightly reward records with richer clinical info for better AI counseling
  if (item.activeIngredient) score += 1;
  if (item.indicationLabel) score += 1;
  if (item.counselingTip) score += 0.5;

  return score;
}

/**
 * Pre-filter and rank local Cosmetics items (`category === 'cosmetic'`) before sending to Gemini.
 * Keeps prompt compact (<= limit, default 45) while maximizing clinical relevance across routine steps.
 *
 * @param {any[]} allItems
 * @param {{ profile?: string, scope?: string, cosmeticBrand?: string, limit?: number }} [opts]
 * @returns {any[]}
 */
export function filterCosmeticCandidates(allItems, opts = {}) {
  const profile = String(opts.profile || 'oily_combo');
  const scope = String(opts.scope || 'full_routine');
  const cosmeticBrand = String(opts.cosmeticBrand || '').trim();
  const normBrand = normalizeText(cosmeticBrand);
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || MAX_ROUTINE_CANDIDATES));

  const pool = (allItems || []).filter((it) => {
    if (!it || (it.category || 'drug') !== 'cosmetic') return false;
    if (normBrand && normalizeText(it.cosmeticBrand || '') !== normBrand) return false;
    return true;
  });

  if (pool.length === 0) return [];

  const scored = pool.map((item) => ({
    item,
    step: classifyPrimaryStep(item),
    profileScore: scoreItemForProfile(item, profile),
    scopeScore: scope === 'full_routine' ? 0 : scoreStepMatch(item, scope)
  }));

  const byScoreDesc = (a, b) => {
    const diff = (b.scopeScore * 2 + b.profileScore) - (a.scopeScore * 2 + a.profileScore);
    if (diff !== 0) return diff;
    return String(a.item.brandName || '').localeCompare(String(b.item.brandName || ''), 'en', { sensitivity: 'base' });
  };

  if (scope !== 'full_routine') {
    const directMatches = scored.filter((s) => s.scopeScore >= 4).sort(byScoreDesc);
    if (directMatches.length > 0) {
      return directMatches.slice(0, limit).map((s) => s.item);
    }
    // Fallback if strict step match yielded none (e.g., narrow single-brand catalog)
    const fallbackMatches = scored
      .filter((s) => s.scopeScore > 0 || s.profileScore > 0)
      .sort(byScoreDesc);
    const chosen = fallbackMatches.length > 0 ? fallbackMatches : [...scored].sort(byScoreDesc);
    return chosen.slice(0, Math.min(limit, 20)).map((s) => s.item);
  }

  // Full routine: build a balanced multi-step candidate set
  const selected = [];
  const seenIds = new Set();
  const pushItem = (entry) => {
    if (!entry || selected.length >= limit || seenIds.has(entry.item.id)) return;
    seenIds.add(entry.item.id);
    selected.push(entry.item);
  };

  if (HAIR_PROFILES.has(profile)) {
    const hairSorted = scored
      .filter((s) => s.step === 'shampoo_hair' || s.profileScore > 0)
      .sort((a, b) => b.profileScore - a.profileScore);
    for (const s of hairSorted) pushItem(s);
    if (selected.length < limit) {
      for (const s of [...scored].sort((a, b) => b.profileScore - a.profileScore)) pushItem(s);
    }
    return selected.slice(0, limit);
  }

  // Skin full routine: ensure top representation from cleanser, serum_treatment, moisturizer, sunscreen, eye_care
  const quotas = [
    { step: 'cleanser', max: 10 },
    { step: 'serum_treatment', max: 14 },
    { step: 'moisturizer', max: 10 },
    { step: 'sunscreen', max: 9 },
    { step: 'eye_care', max: 4 }
  ];

  for (const { step, max } of quotas) {
    const bucket = scored
      .filter((s) => s.step === step && s.profileScore > -8)
      .sort((a, b) => (b.profileScore + scoreStepMatch(b.item, step)) - (a.profileScore + scoreStepMatch(a.item, step)));
    for (const entry of bucket.slice(0, max)) {
      pushItem(entry);
    }
  }

  if (selected.length < limit) {
    const remaining = scored
      .filter((s) => !seenIds.has(s.item.id) && s.step !== 'shampoo_hair' && s.profileScore > -6)
      .sort((a, b) => b.profileScore - a.profileScore);
    for (const entry of remaining) pushItem(entry);
  }

  if (selected.length === 0) {
    for (const entry of [...scored].sort((a, b) => b.profileScore - a.profileScore)) pushItem(entry);
  }

  return selected.slice(0, limit);
}

function toCompactCandidate(item) {
  const out = {
    id: String(item.id || ''),
    brandName: String(item.brandName || '')
  };
  if (item.cosmeticBrand) out.cosmeticBrand = String(item.cosmeticBrand);
  if (item.subLine) out.subLine = String(item.subLine);
  if (item.dosageForm) out.dosageForm = String(item.dosageForm);
  if (item.broadCategory) out.broadCategory = String(item.broadCategory);
  if (item.targetType || item.drugClassLabel) out.targetType = String(item.targetType || item.drugClassLabel);
  if (item.activeIngredient) out.activeIngredient = String(item.activeIngredient);
  if (item.indicationLabel) out.indicationLabel = String(item.indicationLabel);
  if (item.counselingTip) out.counselingTip = String(item.counselingTip);
  return out;
}

/**
 * Build grounded system instruction and user prompt for Gemini Cosmetics Routine recommendation.
 *
 * @param {{ profile: string, scope: string, cosmeticBrand?: string, notes?: string, candidates: any[], lang?: 'ar' | 'en' }} opts
 * @returns {{ systemInstruction: string, userPrompt: string }}
 */
export function buildCosmeticsRoutinePrompt({
  profile,
  scope,
  cosmeticBrand = '',
  notes = '',
  candidates = [],
  lang = 'ar'
}) {
  const isEn = lang === 'en';
  const profileObj = ROUTINE_PROFILES.find((p) => p.id === profile) || ROUTINE_PROFILES[0];
  const scopeObj = ROUTINE_SCOPES.find((s) => s.id === scope) || ROUTINE_SCOPES[0];
  const compact = candidates.map(toCompactCandidate);

  const systemInstruction = [
    'You are an experienced community pharmacist specializing in dermocosmetics and cosmeceuticals.',
    'STRICT GROUNDING RULES (NON-NEGOTIABLE):',
    '1. ONLY recommend products that exist in the provided CANDIDATES JSON array.',
    '2. Every recommended item MUST copy the EXACT "id" and EXACT "brandName" from CANDIDATES.',
    '3. NEVER invent, rename, or recommend any external product outside CANDIDATES.',
    '4. If a routine step has no suitable product in CANDIDATES, skip that step and briefly note it in "generalNote" rather than inventing one.',
    scope === 'full_routine'
      ? (HAIR_PROFILES.has(profile)
          ? '5. Since a full hair routine was requested, organize sections clearly (e.g., Wash & Cleansing, Scalp / Hair Treatment, Conditioning & Styling) using ONLY suitable items from CANDIDATES.'
          : '5. Since a full routine was requested, organize sections into Morning Routine (AM: e.g., Cleanser -> Serum/Treatment -> Moisturizer -> Sunscreen) and Evening Routine (PM: e.g., Cleanser -> Treatment/Serum -> Moisturizer / Eye Care) using ONLY suitable items from CANDIDATES.')
      : '5. Since a single product step was requested, return the best 2 to 4 matching options from CANDIDATES in one section and clearly highlight the practical differences between them in "why" and "tip".',
    isEn
      ? '6. Write all headings, explanations, and pharmacist counseling tips in clear, concise clinical English.'
      : '6. Write all headings, summaries, clinical reasons, and pharmacist counseling tips in clear Arabic, while keeping exact product names, brands, and active ingredient names in English.',
    '7. Output STRICT valid JSON ONLY (no markdown fences, no extra prose outside JSON) matching this exact schema:',
    '{"title":"string","summary":"string","sections":[{"heading":"string","items":[{"id":"exact candidate id","brandName":"exact candidate brandName","step":"string","why":"concise clinical reason based on active ingredients","tip":"practical pharmacist counseling tip"}]}],"generalNote":"optional brief pharmacist note"}'
  ].join('\n');

  const userLines = [
    `Patient Skin/Hair Concern: ${profileObj.en} (${profileObj.ar})`,
    `Requested Scope: ${scopeObj.en} (${scopeObj.ar})`,
    cosmeticBrand ? `Brand Restriction: ${cosmeticBrand} ONLY` : 'Brand Restriction: Any brand from CANDIDATES',
    notes && notes.trim() ? `Extra Pharmacist / Patient Notes: ${notes.trim()}` : 'Extra Notes: None',
    '',
    `CANDIDATES (${compact.length} local catalog items):`,
    JSON.stringify(compact)
  ];

  return {
    systemInstruction,
    userPrompt: userLines.join('\n')
  };
}

/**
 * Safely parse Gemini JSON output and validate every recommended item strictly against `candidates`.
 * Hallucinated products not present in `candidates` are stripped and counted in `rejectedCount`.
 *
 * @param {string} rawText
 * @param {any[]} candidates
 * @returns {{ ok: true, routine: { title: string, summary: string, sections: Array<{ heading: string, items: any[] }>, generalNote: string }, matchedCount: number, rejectedCount: number } | { ok: false, error: string, rejectedCount?: number }}
 */
export function parseCosmeticsRoutineResponse(rawText, candidates = []) {
  let cleaned = String(rawText || '').trim();
  if (!cleaned) {
    return { ok: false, error: 'Empty AI response.' };
  }

  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        parsed = null;
      }
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Invalid JSON structure from AI.' };
  }

  const byId = new Map();
  const byName = new Map();
  const bySearchName = new Map();
  for (const c of candidates || []) {
    if (!c) continue;
    if (c.id) byId.set(String(c.id).trim(), c);
    if (c.brandName) {
      const nKey = normalizeText(c.brandName);
      if (nKey && !byName.has(nKey)) byName.set(nKey, c);
      const sKey = normalizeSearch(c.brandName);
      if (sKey && !bySearchName.has(sKey)) bySearchName.set(sKey, c);
    }
  }

  const rawSections = Array.isArray(parsed.sections) ? parsed.sections : [];
  const validSections = [];
  let matchedCount = 0;
  let rejectedCount = 0;

  for (const sec of rawSections) {
    if (!sec || typeof sec !== 'object') continue;
    const heading = String(sec.heading || '').trim();
    const rawItems = Array.isArray(sec.items) ? sec.items : [];
    const validItems = [];
    const seenInSection = new Set();

    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const idStr = String(item.id || '').trim();
      const nameStr = String(item.brandName || '').trim();

      let matched = idStr ? byId.get(idStr) : undefined;
      if (!matched && nameStr) {
        matched = byName.get(normalizeText(nameStr)) || bySearchName.get(normalizeSearch(nameStr));
      }

      if (!matched) {
        rejectedCount++;
        continue;
      }

      if (seenInSection.has(matched.id)) continue;
      seenInSection.add(matched.id);
      matchedCount++;

      validItems.push({
        id: matched.id,
        brandName: matched.brandName,
        cosmeticBrand: matched.cosmeticBrand || '',
        subLine: matched.subLine || '',
        dosageForm: matched.dosageForm || '',
        activeIngredient: matched.activeIngredient || '',
        step: String(item.step || matched.dosageForm || '').trim(),
        why: String(item.why || matched.indicationLabel || '').trim(),
        tip: String(item.tip || matched.counselingTip || '').trim()
      });
    }

    if (validItems.length > 0) {
      validSections.push({
        heading: heading || 'Recommended Products',
        items: validItems
      });
    }
  }

  if (matchedCount === 0) {
    return {
      ok: false,
      error: 'No valid products from your local Cosmetics catalog were returned.',
      rejectedCount
    };
  }

  return {
    ok: true,
    routine: {
      title: String(parsed.title || '').trim(),
      summary: String(parsed.summary || '').trim(),
      sections: validSections,
      generalNote: String(parsed.generalNote || '').trim()
    },
    matchedCount,
    rejectedCount
  };
}
