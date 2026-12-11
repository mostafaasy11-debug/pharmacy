// @ts-check
import { normalizeText } from './normalize.js';
import { editDistance } from './matcher.js';

const MODIFIER_SUFFIXES = new Set([
  'sr', 'xr', 'mr', 'er', 'cr', 'la', 'xl', 'dr', 'ec', 'od', 'ds',
  'plus', 'forte', 'extra', 'advance', 'advanced', 'max', 'junior', 'pediatric',
  'solostar', 'flexpen', 'kwikpen', 'penfill', 'turbuhaler', 'diskus', 'evohaler', 'respimat'
]);

function extractStem(name) {
  const words = normalizeText(name)
    .split(/[^a-z\u0600-\u06ff0-9]+/)
    .filter((w) => w && !MODIFIER_SUFFIXES.has(w) && !/^\d+$/.test(w));
  return words[0] || normalizeText(name);
}

let rowCap = 256;
let rPrev2 = new Int32Array(rowCap);
let rPrev1 = new Int32Array(rowCap);
let rCurr = new Int32Array(rowCap);

function rawOsaDistance(s, t) {
  if (s === t) return 0;
  const n = s.length;
  const m = t.length;
  if (!n) return m;
  if (!m) return n;
  if (m + 1 > rowCap) {
    rowCap = Math.max(rowCap * 2, m + 16);
    rPrev2 = new Int32Array(rowCap);
    rPrev1 = new Int32Array(rowCap);
    rCurr = new Int32Array(rowCap);
  }
  for (let j = 0; j <= m; j++) rPrev1[j] = j;
  for (let i = 1; i <= n; i++) {
    rCurr[0] = i;
    const sPrev = i > 1 ? s.charCodeAt(i - 2) : 0;
    const sCur = s.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      const tCur = t.charCodeAt(j - 1);
      const cost = sCur === tCur ? 0 : 1;
      let val = rPrev1[j] + 1;
      const ins = rCurr[j - 1] + 1;
      const sub = rPrev1[j - 1] + cost;
      if (ins < val) val = ins;
      if (sub < val) val = sub;
      if (i > 1 && j > 1 && sCur === t.charCodeAt(j - 2) && sPrev === tCur) {
        const tr = rPrev2[j - 2] + 1;
        if (tr < val) val = tr;
      }
      rCurr[j] = val;
    }
    const tmp = rPrev2;
    rPrev2 = rPrev1;
    rPrev1 = rCurr;
    rCurr = tmp;
  }
  return rPrev1[m];
}

function charBitMasks(str) {
  let az = 0;
  let num = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 97 && c <= 122) az |= 1 << (c - 97);
    else if (c >= 48 && c <= 57) num |= 1 << (c - 48);
  }
  return { az, num };
}

function popcnt32(x) {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function pairSimilarityFast(x, xm, y, ym, minThreshold) {
  const xl = x.length;
  const yl = y.length;
  const max = xl > yl ? xl : yl;
  if (!max) return 0;

  let p = 0;
  while (p < xl && p < yl && x.charCodeAt(p) === y.charCodeAt(p)) p++;

  if (p < 3 && minThreshold > 0) {
    const lenDiff = xl > yl ? xl - yl : yl - xl;
    const missXY = popcnt32(xm.az & ~ym.az) + popcnt32(xm.num & ~ym.num);
    const missYX = popcnt32(ym.az & ~xm.az) + popcnt32(ym.num & ~xm.num);
    const lb = Math.max(lenDiff, missXY, missYX);
    if ((max < 5 || lb > 2) && lb > max * (1.05 - minThreshold) + 1e-9) {
      return 0;
    }
  }

  const dist = rawOsaDistance(x, y);
  let s = 1 - dist / max;
  let q = 0;
  while (q < xl - p && q < yl - p && x.charCodeAt(xl - 1 - q) === y.charCodeAt(yl - 1 - q)) q++;
  if (p >= 4) s = Math.max(s + 0.14, 0.58);
  else if (p >= 3) {
    s += 0.12;
    if (dist <= Math.ceil(max * 0.65)) s = Math.max(s, 0.52);
  }
  if (q >= 3) s += 0.05;
  if (max >= 5 && dist <= 2) s = Math.max(s, 0.55);
  return Math.min(1, s);
}

function pairSimilarity(x, y) {
  const max = Math.max(x.length, y.length);
  if (!max) return 0;
  const dist = editDistance(x, y);
  let s = 1 - dist / max;
  let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let q = 0;
  while (q < x.length - p && q < y.length - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
  if (p >= 4) s = Math.max(s + 0.14, 0.58);
  else if (p >= 3) {
    s += 0.12;
    if (dist <= Math.ceil(max * 0.65)) s = Math.max(s, 0.52);
  }
  if (q >= 3) s += 0.05;
  if (max >= 5 && dist <= 2) s = Math.max(s, 0.55);
  return Math.min(1, s);
}

/**
 * Look-alike similarity of two brand names in [0, 1] (edit-distance ratio + shared prefix/suffix bonus,
 * evaluated on both the full name and primary brand stem).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function nameSimilarity(a, b) {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (!x || !y) return 0;
  const full = pairSimilarity(x, y);
  const sx = extractStem(a);
  const sy = extractStem(b);
  const stem = sx && sy && sx !== sy && sx.length >= 4 && sy.length >= 4 ? pairSimilarity(sx, sy) : 0;
  return Math.max(full, stem);
}

const ingredientTokens = (v) => normalizeText(v).split(/[^a-z\u0600-\u06ff0-9]+/).filter((t) => t.length > 2);

/**
 * True when two active-ingredient strings could be the same molecule
 * (e.g. "Diclofenac" vs "Diclofenac potassium"). Used to avoid offering a valid answer as a distractor.
 */
export function mayShareIngredient(a, b) {
  const ta = ingredientTokens(a);
  const tb = ingredientTokens(b);
  if (!ta.length || !tb.length) return true; // unknown ingredient: cannot prove they differ via ingredient alone
  return ta.some((t) => tb.includes(t));
}

function areProvablyDifferentDrugs(a, b) {
  if (a.activeIngredient && b.activeIngredient) {
    return !mayShareIngredient(a.activeIngredient, b.activeIngredient);
  }
  // Fallback when activeIngredient was omitted (e.g. forceComplete multi-component brand) but both have distinct class/indication
  if (a.indicationLabel && b.indicationLabel && a.drugClassLabel && b.drugClassLabel) {
    return (
      normalizeText(a.indicationLabel) !== normalizeText(b.indicationLabel) &&
      normalizeText(a.drugClassLabel) !== normalizeText(b.drugClassLabel)
    );
  }
  return false;
}

/**
 * Brands whose names look/sound like the target but are PROVABLY different drugs.
 * Automatically generates look-alike pairs from brand names in the DB even when no LASA column is filled.
 * @param {any} target
 * @param {any[]} pool
 * @param {{ min?: number, limit?: number }} [opts]
 * @returns {Array<{ item: any, score: number }>}
 */
export function findLookalikes(target, pool, opts = {}) {
  const min = opts.min ?? 0.5;
  const limit = opts.limit ?? 3;
  if (!target.activeIngredient && !(target.indicationLabel && target.drugClassLabel)) return [];
  const targetName = normalizeText(target.brandName);
  const targetStem = extractStem(target.brandName);
  const bestByBrand = new Map();
  for (const it of pool) {
    const name = normalizeText(it.brandName);
    if (!name || name === targetName) continue;
    // Never pair two strengths/forms of the same root brand (e.g. "Augmentin" vs "Augmentin ES")
    if (targetStem.length >= 4 && extractStem(it.brandName) === targetStem) continue;
    if (!areProvablyDifferentDrugs(target, it)) continue;
    const score = nameSimilarity(target.brandName, it.brandName);
    if (score < min) continue;
    const cur = bestByBrand.get(name);
    if (!cur || score > cur.score) bestByBrand.set(name, { item: it, score });
  }
  return Array.from(bestByBrand.values()).sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Compute a deterministic fingerprint of the current drug catalog for cache validation.
 * @param {any[]} items
 * @returns {string}
 */
export function computeDrugsRevision(items) {
  const rows = items
    .map((it) => `${it.id}|${it.brandName || ''}|${it.activeIngredient || ''}|${it.drugClassLabel || ''}|${it.indicationLabel || ''}|${it.category || 'drug'}`)
    .sort();
  let h = 2166136261;
  for (const r of rows) {
    for (let i = 0; i < r.length; i++) {
      h ^= r.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= 10;
    h = Math.imul(h, 16777619);
  }
  return `${rows.length}:${(h >>> 0).toString(16)}`;
}

/**
 * Precompute LASA look-alike pairs once per catalog revision for O(1) training setup and quiz generation.
 * @param {any[]} items
 * @param {{ min?: number, limit?: number }} [opts]
 * @returns {{ revision: string, pairsById: Record<string, Array<{ id: string, brandName: string, score: number }>> }}
 */
export function buildLasaIndex(items, opts = {}) {
  const min = opts.min ?? 0.5;
  const limit = opts.limit ?? 3;
  /** @type {Record<string, Array<{ id: string, brandName: string, score: number }>>} */
  const pairsById = {};
  if (!items || items.length === 0) return { revision: computeDrugsRevision([]), pairsById };

  /** @type {Map<string, any[]>} */
  const byCategory = new Map();
  for (const it of items) {
    const cat = it.category || 'drug';
    let arr = byCategory.get(cat);
    if (!arr) { arr = []; byCategory.set(cat, arr); }
    arr.push(it);
  }

  for (const catItems of byCategory.values()) {
    /** @type {Map<string, any>} */
    const sigGroups = new Map();
    for (const it of catItems) {
      const normName = normalizeText(it.brandName);
      if (!normName) continue;
      const ingNorm = it.activeIngredient ? normalizeText(it.activeIngredient) : '';
      const indNorm = it.indicationLabel ? normalizeText(it.indicationLabel) : '';
      const clsNorm = it.drugClassLabel ? normalizeText(it.drugClassLabel) : '';
      const sig = `${normName}\0${ingNorm}\0${indNorm}\0${clsNorm}`;
      let grp = sigGroups.get(sig);
      if (!grp) {
        const stem = extractStem(it.brandName);
        const ingTokens = it.activeIngredient ? ingredientTokens(it.activeIngredient) : [];
        grp = {
          repId: it.id,
          brandName: it.brandName,
          normName,
          nameMasks: charBitMasks(normName),
          stem,
          stemMasks: charBitMasks(stem),
          ingTokens,
          ingSet: ingTokens.length ? new Set(ingTokens) : null,
          indNorm,
          clsNorm,
          eligible: Boolean(ingTokens.length > 0 || (indNorm && clsNorm)),
          ids: [it.id],
          bestByBrand: new Map()
        };
        sigGroups.set(sig, grp);
      } else {
        grp.ids.push(it.id);
      }
    }

    const groups = Array.from(sigGroups.values());
    const n = groups.length;
    for (let i = 0; i < n; i++) {
      const a = groups[i];
      if (!a.eligible) continue;
      for (let j = i + 1; j < n; j++) {
        const b = groups[j];
        if (!b.eligible || a.normName === b.normName) continue;
        if (a.stem.length >= 4 && a.stem === b.stem) continue;

        let different = false;
        if (a.ingSet && b.ingSet) {
          different = !a.ingTokens.some((tok) => b.ingSet.has(tok));
        } else if (a.ingTokens.length === 0 && b.ingTokens.length === 0 && a.indNorm && b.indNorm && a.clsNorm && b.clsNorm) {
          different = a.indNorm !== b.indNorm && a.clsNorm !== b.clsNorm;
        }
        if (!different) continue;

        const full = pairSimilarityFast(a.normName, a.nameMasks, b.normName, b.nameMasks, min);
        const stemScore =
          a.stem && b.stem && a.stem !== b.stem && a.stem.length >= 4 && b.stem.length >= 4
            ? pairSimilarityFast(a.stem, a.stemMasks, b.stem, b.stemMasks, min)
            : 0;
        const score = full > stemScore ? full : stemScore;
        if (score < min) continue;

        const curA = a.bestByBrand.get(b.normName);
        if (!curA || score > curA.score) a.bestByBrand.set(b.normName, { id: b.repId, brandName: b.brandName, score });
        const curB = b.bestByBrand.get(a.normName);
        if (!curB || score > curB.score) b.bestByBrand.set(a.normName, { id: a.repId, brandName: a.brandName, score });
      }
    }

    for (const g of groups) {
      if (g.bestByBrand.size === 0) continue;
      const top = Array.from(g.bestByBrand.values()).sort((x, y) => y.score - x.score).slice(0, limit);
      for (const id of g.ids) pairsById[id] = top;
    }
  }

  return { revision: computeDrugsRevision(items), pairsById };
}

/**
 * Lookup precomputed LASA pairs when available, falling back cleanly to `findLookalikes`.
 * @param {any} target
 * @param {any[]} pool
 * @param {{ pairsById?: Record<string, Array<{ id: string, brandName: string, score: number }>> } | null | undefined} lasaIndex
 * @param {{ min?: number, limit?: number }} [opts]
 * @returns {Array<{ item: any, score: number }>}
 */
export function getLookalikesFromIndex(target, pool, lasaIndex, opts = {}) {
  const limit = opts.limit ?? 3;
  if (lasaIndex && lasaIndex.pairsById && target && target.id) {
    const cached = lasaIndex.pairsById[target.id];
    if (!cached || cached.length === 0) return [];
    const out = cached.slice(0, limit).map((p) => ({ item: { id: p.id, brandName: p.brandName }, score: p.score }));
    return opts.min !== undefined ? out.filter((x) => x.score >= opts.min) : out;
  }
  return findLookalikes(target, pool, opts);
}
