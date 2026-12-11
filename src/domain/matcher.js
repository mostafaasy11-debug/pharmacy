// @ts-check
import { normalizeText } from './normalize.js';

/**
 * Edit distance (Levenshtein + adjacent transposition, a.k.a. optimal string alignment),
 * so swapping two neighbouring letters ("Catafalm" vs "Cataflam") costs 1, not 2.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function editDistance(a, b) {
  const s = normalizeText(a);
  const t = normalizeText(b);
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;

  const d = Array.from({ length: s.length + 1 }, (_, i) => {
    const row = new Array(t.length + 1).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j <= t.length; j++) d[0][j] = j;

  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[s.length][t.length];
}

/**
 * Match a typed brand name against targetBrand while ensuring no other real brand is closer (Rule 5.4).
 * @param {string} typed
 * @param {string} targetBrand
 * @param {string[]} allBrandNames
 * @returns {{ status: 'exact' | 'almost' | 'wrong', distance: number, closerBrand?: string }}
 */
export function matchBrandAnswer(typed, targetBrand, allBrandNames) {
  const normTyped = normalizeText(typed);
  const normTarget = normalizeText(targetBrand);
  if (!normTyped) return { status: 'wrong', distance: normTarget.length };
  if (normTyped === normTarget) return { status: 'exact', distance: 0 };

  const dist = editDistance(normTyped, normTarget);
  const maxAllowed = normTarget.length <= 4 ? 1 : normTarget.length <= 8 ? 2 : 3;

  if (dist > maxAllowed) return { status: 'wrong', distance: dist };

  // Ensure no other real brand in DB is closer or equally close to what the user typed
  for (const other of allBrandNames) {
    const normOther = normalizeText(other);
    if (!normOther || normOther === normTarget) continue;
    const otherDist = editDistance(normTyped, normOther);
    if (otherDist <= dist) {
      return { status: 'wrong', distance: dist, closerBrand: other };
    }
  }

  return { status: 'almost', distance: dist };
}

/**
 * Grade set-based answers for "Indication to Brand" mode.
 * @param {string[]} givenBrands
 * @param {string[]} expectedBrands
 * @returns {{ correct: boolean, partialScore: number, matched: string[], missed: string[], extra: string[] }}
 */
export function gradeBrandSet(givenBrands, expectedBrands) {
  const expMap = new Map(expectedBrands.map((b) => [normalizeText(b), b]));
  const givenMap = new Map(givenBrands.map((b) => [normalizeText(b), b]));

  const matched = [];
  const missed = [];
  const extra = [];

  for (const [k, label] of expMap) {
    if (givenMap.has(k)) matched.push(label);
    else missed.push(label);
  }
  for (const [k, label] of givenMap) {
    if (!expMap.has(k)) extra.push(label);
  }

  const total = expMap.size || 1;
  const rawScore = Math.max(0, (matched.length - extra.length * 0.5) / total);
  const partialScore = Math.round(rawScore * 100) / 100;
  const correct = missed.length === 0 && extra.length === 0 && matched.length > 0;

  return { correct, partialScore, matched, missed, extra };
}

/**
 * Grade "Indication / Active Recall" by accepting ANY single valid brand from `expectedBrands`
 * with fuzzy typo tolerance, and returning all remaining sibling brands in the library as extra info.
 * @param {string | string[]} typedInput
 * @param {string[]} expectedBrands
 * @param {string[]} [allBrandNames]
 * @returns {{ correct: boolean, status: 'exact' | 'almost' | 'wrong', matchedBrand: string, otherBrands: string[] }}
 */
export function matchAnyBrandRecall(typedInput, expectedBrands, allBrandNames = []) {
  const candidates = (Array.isArray(typedInput) ? typedInput : String(typedInput || '').split(/[,،;/\n]+/))
    .map((s) => s.trim())
    .filter(Boolean);

  if (!candidates.length || !expectedBrands.length) {
    return { correct: false, status: 'wrong', matchedBrand: '', otherBrands: expectedBrands };
  }

  const expectedNormSet = new Set(expectedBrands.map((b) => normalizeText(b)));
  const nonExpectedPool = allBrandNames.filter((b) => !expectedNormSet.has(normalizeText(b)));

  // 1. Check exact match first across any entered candidate
  for (const cand of candidates) {
    const cNorm = normalizeText(cand);
    const exact = expectedBrands.find((exp) => normalizeText(exp) === cNorm);
    if (exact) {
      return {
        correct: true,
        status: 'exact',
        matchedBrand: exact,
        otherBrands: expectedBrands.filter((b) => normalizeText(b) !== normalizeText(exact))
      };
    }
  }

  // 2. Check fuzzy match ("almost") against expected brands while rejecting closer unrelated brands
  for (const cand of candidates) {
    let bestExp = '';
    let bestDist = Infinity;
    for (const exp of expectedBrands) {
      const m = matchBrandAnswer(cand, exp, [...nonExpectedPool, exp]);
      if ((m.status === 'exact' || m.status === 'almost') && m.distance < bestDist) {
        bestDist = m.distance;
        bestExp = exp;
      }
    }
    if (bestExp) {
      return {
        correct: true,
        status: 'almost',
        matchedBrand: bestExp,
        otherBrands: expectedBrands.filter((b) => normalizeText(b) !== normalizeText(bestExp))
      };
    }
  }

  return { correct: false, status: 'wrong', matchedBrand: '', otherBrands: expectedBrands };
}
