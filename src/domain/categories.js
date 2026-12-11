// @ts-check
import { normalizeText } from './normalize.js';

/**
 * The 12 practical pharmacy groups used in the "Filter by Category" selector.
 * Detailed `drugClassLabel` (e.g. "Antibiotic (Lincosamides)") remains intact on cards and in Drug Class quizzes.
 */
export const BROAD_CATEGORIES = [
  'Antibiotics & Anti-infectives',
  'GIT',
  'Respiratory',
  'Cardiovascular & Blood',
  'CNS & Psychiatry',
  'Analgesics, NSAIDs & Musculoskeletal',
  'Endocrine & Diabetes',
  'Allergy & Immunity',
  'Vitamins & Supplements',
  'Topicals & Dermatology',
  'Eye, Ear & Nasal Drops',
  'Urology & Gynecology'
];

export const COSMETIC_CATEGORIES = [
  'Skin Care',
  'Hair Care',
  'Sun Protection',
  'Body & Deodorant',
  'Lashes, Nails & Intimate'
];

const COSMETIC_ALIASES = [
  ['skincare', 'Skin Care'],
  ['skin care', 'Skin Care'],
  ['facial care', 'Skin Care'],
  ['face care', 'Skin Care'],
  ['haircare', 'Hair Care'],
  ['hair care', 'Hair Care'],
  ['scalp care', 'Hair Care'],
  ['suncare', 'Sun Protection'],
  ['sun care', 'Sun Protection'],
  ['sunscreen', 'Sun Protection'],
  ['spf', 'Sun Protection'],
  ['bodycare', 'Body & Deodorant'],
  ['body care', 'Body & Deodorant'],
  ['deodorant', 'Body & Deodorant'],
  ['deodorants', 'Body & Deodorant'],
  ['lashes & nails', 'Lashes, Nails & Intimate'],
  ['intimate care', 'Lashes, Nails & Intimate'],
  ['lash & brow', 'Lashes, Nails & Intimate']
];

const COSMETIC_NORM_SET = new Set([
  ...COSMETIC_CATEGORIES.map((c) => normalizeText(c)),
  ...COSMETIC_ALIASES.map(([k]) => normalizeText(k))
]);

const CANONICAL_BY_NORM = new Map([
  ...BROAD_CATEGORIES.map((c) => [normalizeText(c), c]),
  ...COSMETIC_CATEGORIES.map((c) => [normalizeText(c), c]),
  ...COSMETIC_ALIASES.map(([k, v]) => [normalizeText(k), v])
]);

/** @type {Array<{ group: string, patterns: RegExp }>} */
const INFERENCE_RULES = [
  {
    group: 'Eye, Ear & Nasal Drops',
    patterns: /\b(eye\s*drops?|ear\s*drops?|nasal\s*(drops?|sprays?)|ophthalm\w*|ocular\w*|otic\b|artificial\s*tears|glaucoma|mydriatic|miotic)\b/i
  },
  {
    group: 'Topicals & Dermatology',
    patterns: /\b(dermat\w*|topical\w*|acne|eczema|psoriasis|emollient|keratolytic|scabicid\w*|pedicul\w*|sunscreen|depigment\w*|burn\s*cream|wound\s*healing|antiseptic\s*cream)\b/i
  },
  {
    group: 'Antibiotics & Anti-infectives',
    patterns: /\b(antibiotic\w*|anti[\s-]?infect\w*|antimicrobial\w*|penicillin\w*|amoxicillin|ampicillin|cephalosporin\w*|macrolid\w*|fluoroquinolon\w*|quinolon\w*|tetracyclin\w*|aminoglycosid\w*|lincosamid\w*|carbapenem\w*|sulfonamid\w*|glycopeptid\w*|oxazolidinon\w*|nitroimidazol\w*|metronidazole|antifungal\w*|antimycotic\w*|antiviral\w*|antiparasit\w*|anthelmint\w*|antiprotozo\w*|amoebicid\w*|antimalar\w*|antitubercul\w*|beta[\s-]?lactam\w*)\b/i
  },
  {
    group: 'GIT',
    patterns: /\b(git\b|gastro\w*|proton\s*pump|ppi\b|h2\s*(receptor|blocker|antagonist)|antacid\w*|anti[\s-]?ulcer|ulcer|gerd|antiemetic\w*|antispasmodic\w*|spasmolytic\w*|laxativ\w*|purgativ\w*|antidiarrh\w*|prokinetic\w*|antiflatulent|simethicone|digest\w*|hepat\w*|choleretic|ibs\b|inflammatory\s*bowel|5[\s-]?asa|mesalazine)\b/i
  },
  {
    group: 'Respiratory',
    patterns: /\b(respirat\w*|asthma\w*|copd\b|bronchodilat\w*|beta[\s-]?2\s*agonist|antimuscarinic\s*inhal\w*|inhaled\s*corticosteroid|mucolytic\w*|expectorant\w*|antitussiv\w*|cough|xanthin\w*|theophylline|leukotrien\w*|montelukast)\b/i
  },
  {
    group: 'Cardiovascular & Blood',
    patterns: /\b(cardio\w*|antihypertens\w*|hypertension|beta[\s-]?blocker\w*|ace\s*inhibitor\w*|angiotensin|arb\b|calcium\s*channel|diuretic\w*|antiarrhythm\w*|antiangin\w*|angina|nitrat\w*|heart\s*failure|vasodilat\w*|statin\w*|antihyperlipid\w*|lipid[\s-]?lowering|cholesterol|fibrat\w*|anticoagulant\w*|antiplatelet\w*|antithrombot\w*|thrombolyt\w*|hemostat\w*|antifibrinolyt\w*|venotonic\w*|hemorrhoid\w*|varicose)\b/i
  },
  {
    group: 'CNS & Psychiatry',
    patterns: /\b(cns\b|psychiatr\w*|antidepress\w*|ssri\b|snri\b|tricyclic|maoi\b|antipsychot\w*|neurolept\w*|anxiolyt\w*|benzodiazepin\w*|hypnotic\w*|sedativ\w*|antiepilept\w*|anticonvuls\w*|epilepsy|antiparkinson\w*|parkinson|alzheimer|dementia|nootropic\w*|adhd\b|antimigrain\w*|triptan\w*|antivertigo|vertigo|betahistine|neuropath\w*|gabapentinoid)\b/i
  },
  {
    group: 'Analgesics, NSAIDs & Musculoskeletal',
    patterns: /\b(analges\w*|antipyret\w*|nsaid\w*|non[\s-]?steroidal\s*anti[\s-]?inflammatory|anti[\s-]?inflammatory|cox[\s-]?2|opioid\w*|muscle\s*relax\w*|musculoskeletal|antigout|gout|urate|uric\s*acid|allopurinol|febuxostat|colchicine|antirheumat\w*|dmard\w*|osteoarthrit\w*|chymotrypsin|anti[\s-]?edematous)\b/i
  },
  {
    group: 'Endocrine & Diabetes',
    patterns: /\b(endocrin\w*|antidiabet\w*|diabet\w*|insulin\w*|hypoglycem\w*|biguanid\w*|metformin|sulfonylurea\w*|dpp[\s-]?4|sglt[\s-]?2|glp[\s-]?1|thiazolidinedion\w*|thyroid\w*|antithyroid\w*|levothyroxine|carbimazole|corticosteroid\w*|glucocorticoid\w*|systemic\s*steroid|pituitary|osteoporos\w*|bisphosphonat\w*|calcitonin)\b/i
  },
  {
    group: 'Allergy & Immunity',
    patterns: /\b(allerg\w*|antihistamin\w*|h1\s*(blocker|antagonist)|mast\s*cell|immunosuppress\w*|immunomodulat\w*|immunoglob\w*|vaccin\w*|anaphylax\w*)\b/i
  },
  {
    group: 'Vitamins & Supplements',
    patterns: /\b(vitamin\w*|multivitamin\w*|supplement\w*|mineral\w*|hematinic\w*|iron\s*(supplement|preparat)|ferrous|ferric|lactoferrin|calcium\s*supplement|magnesium|zinc\b|folic\s*acid|folate|cobalamin|mecobalamin|omega[\s-]?3|fish\s*oil|amino\s*acid\w*|antioxidant\w*|probiotic\w*|electrolyt\w*|oral\s*rehydration)\b/i
  },
  {
    group: 'Urology & Gynecology',
    patterns: /\b(urol\w*|gynec\w*|obstet\w*|bph\b|prostat\w*|alpha[\s-]?1\s*blocker|tamsulosin|5[\s-]?alpha\s*reductase|overactive\s*bladder|urinary\s*(antispasmodic|alkalin\w*|antiseptic)|contracept\w*|progest\w*|estrogen\w*|ovulat\w*|fertility|oxytoc\w*|tocolyt\w*|vaginal\w*|erectile|pde[\s-]?5)\b/i
  }
];

/** @type {Array<{ group: string, patterns: RegExp }>} */
const COSMETIC_INFERENCE_RULES = [
  {
    group: 'Sun Protection',
    patterns: /\b(sunscreen|sunblock|spf\s*\d*|uv\s*protect\w*|sun\s*protect\w*|anthelios|photoderm|sun\s*fluid|after\s*sun)\b/i
  },
  {
    group: 'Hair Care',
    patterns: /\b(hair|scalp|shampoo|conditioner|anti[\s-]?hair\s*loss|dandruff|follicle|alopecia|dercos|capixy|clary)\b/i
  },
  {
    group: 'Body & Deodorant',
    patterns: /\b(body\s*(lotion|wash|butter|milk|mist|cream|scrub)|deodorant|antiperspirant|roll[\s-]?on|underarm|stretch\s*mark)\b/i
  },
  {
    group: 'Lashes, Nails & Intimate',
    patterns: /\b(lash\w*|eyelash|eyebrow|nail\w*|cuticle|intimate|feminine\s*wash|vaginal\s*wash)\b/i
  },
  {
    group: 'Skin Care',
    patterns: /\b(skin|face|facial|cleanser|moisturiz\w*|serum|acne|oily|dry\s*skin|sensitive|pigment|dark\s*spot|eye\s*contour|anti[\s-]?aging|wrinkle|lip\s*balm|micellar)\b/i
  }
];

/**
 * Return true if the category string matches one of the cosmetic categories or aliases.
 * @param {string | undefined | null} raw
 * @returns {boolean}
 */
export function isCosmeticCategoryName(raw) {
  const n = normalizeText(raw);
  return Boolean(n && COSMETIC_NORM_SET.has(n));
}

/**
 * Normalize an explicit broadCategory value if it matches a canonical drug or cosmetic group.
 * Non-matching explicit labels (e.g. custom cosmetic categories) are preserved verbatim.
 * @param {string | undefined | null} raw
 * @returns {string | undefined}
 */
export function normalizeBroadCategory(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return undefined;
  return CANONICAL_BY_NORM.get(normalizeText(trimmed)) || trimmed;
}

/**
 * Resolve the item's `broadCategory`: uses the explicit value if set, otherwise infers either a
 * cosmetic category (when `category === 'cosmetic'`) or one of the 12 drug groups.
 * @param {{ category?: string, broadCategory?: string, drugClassLabel?: string, targetType?: string, dosageForm?: string, indicationLabel?: string, activeIngredient?: string }} fields
 * @returns {string | undefined}
 */
export function resolveBroadCategory(fields) {
  const explicit = normalizeBroadCategory(fields.broadCategory);
  if (explicit) return explicit;

  const rules = fields.category === 'cosmetic' ? COSMETIC_INFERENCE_RULES : INFERENCE_RULES;
  const primaryText = [fields.drugClassLabel || '', fields.targetType || '', fields.dosageForm || ''].join(' ');
  for (const rule of rules) {
    if (rule.patterns.test(primaryText)) return rule.group;
  }

  const secondaryText = [fields.indicationLabel || '', fields.activeIngredient || ''].join(' ');
  for (const rule of rules) {
    if (rule.patterns.test(secondaryText)) return rule.group;
  }

  return undefined;
}

/**
 * Extract the primary pharmacological family key from a detailed Drug Class label
 * such as "Antibiotic (Macrolides)" -> "antibiotic", so distractors never cluster in one family.
 * @param {{ broadCategory?: string, drugClassLabel?: string }} item
 * @returns {string}
 */
export function extractClassFamilyKey(item) {
  if (item.broadCategory) return normalizeText(item.broadCategory);
  const raw = String(item.drugClassLabel || '');
  const beforeParen = raw.split('(')[0].trim();
  return normalizeText(beforeParen || raw);
}
