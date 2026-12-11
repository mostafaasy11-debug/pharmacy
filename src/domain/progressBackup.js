// @ts-check
import { buildBrandKey, buildVariantDedupeKey } from './identity.js';

export const PROGRESS_BACKUP_TYPE = 'pharmtrainer-progress';
export const PROGRESS_BACKUP_VERSION = 1;

const MAX_ATTEMPTS_EXPORT = 5000;
const newer = (a, b) => (b?.updatedAt || b?.createdAt || 0) > (a?.updatedAt || a?.createdAt || 0);

/**
 * Build a compact, image-free JSON payload containing user study progress:
 * personal notes, bookmarks, image quality flags/audits, Mistakes Bank, SRS cards, and attempts (streak).
 */
export function buildProgressPayload({
  brands = [],
  variants = [],
  mistakes = [],
  cards = [],
  attempts = [],
  appVersion = '8.0.0',
  now = Date.now()
}) {
  const brandById = new Map(brands.map((b) => [b.id, b]));
  const variantById = new Map(variants.map((v) => [v.id, v]));

  const itemAnnotations = [];
  for (const v of variants) {
    if (v.deletedAt) continue;
    const hasNotes = Boolean(v.notes && String(v.notes).trim());
    const hasImgFlag = Boolean(v.imageStatus && v.imageStatus !== 'ok');
    const hasAiAudit = Boolean(v.aiImageStatus && v.aiImageStatus !== 'unchecked');
    if (!v.bookmarked && !hasNotes && !hasImgFlag && !hasAiAudit) continue;

    const brand = brandById.get(v.brandId);
    const brandName = brand?.name || '';
    const brandKey = brand?.nameKey || buildBrandKey(brandName);
    const dedupeKey = v.activeDedupeKey || buildVariantDedupeKey(brandName, v.strength, v.dosageForm);
    itemAnnotations.push({
      dedupeKey,
      brandKey,
      brandCode: v.brandCode || brand?.brandCode || '',
      brandName,
      strength: v.strength || '',
      dosageForm: v.dosageForm || '',
      bookmarked: Boolean(v.bookmarked),
      notes: v.notes || '',
      imageStatus: v.imageStatus || 'ok',
      flagReason: v.flagReason || '',
      aiImageStatus: v.aiImageStatus || 'unchecked',
      aiConfidence: v.aiConfidence ?? null,
      aiDetectedText: v.aiDetectedText || '',
      aiReason: v.aiReason || '',
      aiAuditedAt: v.aiAuditedAt || null,
      updatedAt: v.updatedAt || now
    });
  }

  const exportedMistakes = (mistakes || []).map((m) => {
    const v = variantById.get(m.variantId || m.id);
    const brand = brandById.get(m.brandId || v?.brandId);
    const brandName = brand?.name || m.brandName || '';
    const brandKey = brand?.nameKey || buildBrandKey(brandName);
    const dedupeKey = v?.activeDedupeKey || (brandName ? buildVariantDedupeKey(brandName, v?.strength, v?.dosageForm) : '');
    return {
      dedupeKey,
      brandKey,
      brandCode: v?.brandCode || brand?.brandCode || '',
      brandName,
      strength: v?.strength || '',
      dosageForm: v?.dosageForm || '',
      mistakeCount: m.mistakeCount || 1,
      consecutiveCorrect: m.consecutiveCorrect || 0,
      srsStep: m.srsStep || 0,
      maxSrsStep: m.maxSrsStep || 0,
      intervalDays: m.intervalDays || 1,
      dueAt: m.dueAt || now,
      lastWrongAt: m.lastWrongAt || now,
      updatedAt: m.updatedAt || now
    };
  });

  const exportedCards = (cards || []).map((c) => {
    const brand = brandById.get(c.brandId);
    const brandName = brand?.name || '';
    const brandKey = brand?.nameKey || buildBrandKey(brandName);
    return {
      brandKey,
      brandCode: brand?.brandCode || '',
      brandName,
      facet: c.facet,
      state: c.state || 'new',
      reps: c.reps || 0,
      intervalDays: c.intervalDays || 0,
      ease: c.ease ?? 2.5,
      lapses: c.lapses || 0,
      due: c.due || now,
      updatedAt: c.updatedAt || now
    };
  });

  const exportedAttempts = [...(attempts || [])]
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(0, MAX_ATTEMPTS_EXPORT)
    .map((a) => {
      const brand = brandById.get(a.brandId);
      const brandName = brand?.name || a.brandNameSnapshot || '';
      return {
        id: a.id,
        brandKey: brand?.nameKey || buildBrandKey(brandName),
        brandCode: brand?.brandCode || '',
        brandNameSnapshot: a.brandNameSnapshot || brandName,
        facet: a.facet || 'other',
        mode: a.mode || 'mixed',
        correct: Boolean(a.correct),
        ...(a.partialScore !== undefined ? { partialScore: a.partialScore } : {}),
        responseMs: a.responseMs || 0,
        answerGiven: a.answerGiven || '',
        ts: a.ts || now
      };
    });

  return {
    type: PROGRESS_BACKUP_TYPE,
    formatVersion: PROGRESS_BACKUP_VERSION,
    appVersion,
    exportedAt: new Date(now).toISOString(),
    counts: {
      itemAnnotations: itemAnnotations.length,
      mistakes: exportedMistakes.length,
      cards: exportedCards.length,
      attempts: exportedAttempts.length,
      flaggedImages: itemAnnotations.filter((a) => a.imageStatus === 'flagged' || a.aiImageStatus === 'suspect').length
    },
    itemAnnotations,
    mistakes: exportedMistakes,
    cards: exportedCards,
    attempts: exportedAttempts
  };
}

/**
 * Validate a parsed lightweight progress JSON object.
 * @param {any} raw
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function validateProgressPayload(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'INVALID_PROGRESS_FILE' };
  if (raw.type !== PROGRESS_BACKUP_TYPE) return { ok: false, error: 'INVALID_PROGRESS_FILE' };
  if (typeof raw.formatVersion !== 'number' || raw.formatVersion > PROGRESS_BACKUP_VERSION) {
    return { ok: false, error: 'INVALID_PROGRESS_FILE' };
  }
  return { ok: true };
}

/**
 * Plan atomic restore ops matching imported progress against current catalog by natural keys
 * (`dedupeKey`, `brandCode`, or `brandKey`) so UUID regenerations never orphan progress.
 */
export function planProgressRestore(payload, existing, mode = 'merge', now = Date.now()) {
  const brands = existing?.brands || [];
  const variants = existing?.variants || [];
  const drugs = existing?.drugs || [];
  const existingMistakes = existing?.mistakes || [];
  const existingCards = existing?.cards || [];
  const existingAttempts = existing?.attempts || [];

  const activeBrands = brands.filter((b) => !b.deletedAt);
  const brandById = new Map(activeBrands.map((b) => [b.id, b]));
  const brandByKey = new Map(activeBrands.map((b) => [b.nameKey || buildBrandKey(b.name), b]));
  const brandByCode = new Map(activeBrands.filter((b) => b.brandCode).map((b) => [b.brandCode, b]));

  const activeVariants = variants.filter((v) => !v.deletedAt);
  const drugById = new Map(drugs.map((d) => [d.id, d]));

  const variantByDedupe = new Map();
  const variantByBrandKey = new Map();
  const variantByBrandCode = new Map();
  for (const v of activeVariants) {
    const b = brandById.get(v.brandId);
    if (!b) continue;
    if (v.activeDedupeKey) variantByDedupe.set(v.activeDedupeKey, v);
    const compKey = buildVariantDedupeKey(b.name, v.strength, v.dosageForm);
    if (compKey && !variantByDedupe.has(compKey)) variantByDedupe.set(compKey, v);
    const bKey = b.nameKey || buildBrandKey(b.name);
    if (bKey && !variantByBrandKey.has(bKey)) variantByBrandKey.set(bKey, v);
    const vCode = v.brandCode || b.brandCode;
    if (vCode && !variantByBrandCode.has(vCode)) variantByBrandCode.set(vCode, v);
  }

  const resolveBrand = (rec) =>
    (rec.brandKey && brandByKey.get(rec.brandKey)) ||
    (rec.brandCode && brandByCode.get(rec.brandCode)) ||
    (rec.brandName && brandByKey.get(buildBrandKey(rec.brandName))) ||
    null;

  const resolveVariant = (rec) => {
    if (rec.dedupeKey && variantByDedupe.has(rec.dedupeKey)) return variantByDedupe.get(rec.dedupeKey);
    const comp = rec.brandName ? buildVariantDedupeKey(rec.brandName, rec.strength, rec.dosageForm) : '';
    if (comp && variantByDedupe.has(comp)) return variantByDedupe.get(comp);
    if (rec.brandKey && variantByBrandKey.has(rec.brandKey)) return variantByBrandKey.get(rec.brandKey);
    if (rec.brandCode && variantByBrandCode.has(rec.brandCode)) return variantByBrandCode.get(rec.brandCode);
    if (rec.brandName) {
      const bk = buildBrandKey(rec.brandName);
      if (variantByBrandKey.has(bk)) return variantByBrandKey.get(bk);
    }
    return null;
  };

  /** @type {Array<{ store: string, op: 'put' | 'delete', key?: string, value?: any }>} */
  const ops = [];
  const pendingVariants = new Map();
  const summary = {
    restoredNotes: 0,
    restoredBookmarks: 0,
    restoredFlagged: 0,
    restoredMistakes: 0,
    restoredCards: 0,
    restoredAttempts: 0,
    unmatchedItems: 0
  };

  if (mode === 'replace') {
    for (const m of existingMistakes) if (m.id) ops.push({ store: 'mistakes', op: 'delete', key: m.id });
    for (const c of existingCards) if (c.id) ops.push({ store: 'cards', op: 'delete', key: c.id });
    for (const a of existingAttempts) if (a.id) ops.push({ store: 'attempts', op: 'delete', key: a.id });
    for (const v of activeVariants) {
      if (v.bookmarked || v.notes) {
        const cleaned = { ...v, bookmarked: false, updatedAt: now };
        delete cleaned.notes;
        pendingVariants.set(v.id, cleaned);
      }
    }
  }

  for (const ann of payload.itemAnnotations || []) {
    const target = resolveVariant(ann);
    if (!target) {
      summary.unmatchedItems++;
      continue;
    }
    const base = pendingVariants.get(target.id) || { ...target };
    let changed = false;

    const nextBookmarked = mode === 'replace' ? Boolean(ann.bookmarked) : Boolean(base.bookmarked || ann.bookmarked);
    if (nextBookmarked !== Boolean(target.bookmarked) || (mode === 'merge' && ann.bookmarked && !target.bookmarked)) {
      base.bookmarked = nextBookmarked;
      if (nextBookmarked) summary.restoredBookmarks++;
      changed = true;
    } else {
      base.bookmarked = nextBookmarked;
    }

    const incomingNote = String(ann.notes || '').trim();
    if (mode === 'replace') {
      if (incomingNote) {
        base.notes = incomingNote;
        summary.restoredNotes++;
      } else {
        delete base.notes;
      }
      changed = true;
    } else if (incomingNote && (incomingNote !== (base.notes || '').trim() && (!base.notes || newer(base, ann)))) {
      base.notes = incomingNote;
      summary.restoredNotes++;
      changed = true;
    }

    if (ann.imageStatus && ann.imageStatus !== 'ok' && (mode === 'replace' || !base.imageStatus || base.imageStatus === 'ok' || newer(base, ann))) {
      base.imageStatus = ann.imageStatus;
      if (ann.flagReason) base.flagReason = ann.flagReason;
      summary.restoredFlagged++;
      changed = true;
    }

    if (ann.aiImageStatus && ann.aiImageStatus !== 'unchecked' && (mode === 'replace' || !base.aiImageStatus || base.aiImageStatus === 'unchecked' || newer(base, ann))) {
      base.aiImageStatus = ann.aiImageStatus;
      if (ann.aiConfidence !== undefined) base.aiConfidence = ann.aiConfidence;
      if (ann.aiDetectedText) base.aiDetectedText = ann.aiDetectedText;
      if (ann.aiReason) base.aiReason = ann.aiReason;
      if (ann.aiAuditedAt) base.aiAuditedAt = ann.aiAuditedAt;
      if (ann.aiImageStatus === 'suspect' && (!ann.imageStatus || ann.imageStatus === 'ok')) {
        summary.restoredFlagged++;
      }
      changed = true;
    }

    if (changed) {
      base.updatedAt = Math.max(base.updatedAt || 0, ann.updatedAt || now);
      pendingVariants.set(target.id, base);
    }
  }

  for (const [, vRow] of pendingVariants) {
    ops.push({ store: 'variants', op: 'put', value: vRow });
    const dRow = drugById.get(vRow.id);
    if (dRow) {
      const nextDrug = {
        ...dRow,
        bookmarked: Boolean(vRow.bookmarked),
        ...(vRow.notes ? { notes: vRow.notes } : {}),
        ...(vRow.imageStatus ? { imageStatus: vRow.imageStatus } : {}),
        ...(vRow.flagReason !== undefined ? { flagReason: vRow.flagReason } : {}),
        ...(vRow.aiImageStatus ? { aiImageStatus: vRow.aiImageStatus } : {}),
        ...(vRow.aiConfidence !== undefined ? { aiConfidence: vRow.aiConfidence } : {}),
        ...(vRow.aiDetectedText !== undefined ? { aiDetectedText: vRow.aiDetectedText } : {}),
        ...(vRow.aiReason !== undefined ? { aiReason: vRow.aiReason } : {}),
        ...(vRow.aiAuditedAt !== undefined ? { aiAuditedAt: vRow.aiAuditedAt } : {}),
        updatedAt: vRow.updatedAt
      };
      if (!vRow.notes) delete nextDrug.notes;
      ops.push({ store: 'drugs', op: 'put', value: nextDrug });
    }
  }

  const existMistakeById = new Map(existingMistakes.map((m) => [m.id, m]));
  for (const m of payload.mistakes || []) {
    const target = resolveVariant(m);
    if (!target) {
      summary.unmatchedItems++;
      continue;
    }
    const existingM = mode === 'replace' ? null : existMistakeById.get(target.id);
    const merged = existingM && !newer(existingM, m)
      ? { ...existingM, mistakeCount: Math.max(existingM.mistakeCount || 1, m.mistakeCount || 1) }
      : {
          id: target.id,
          variantId: target.id,
          brandId: target.brandId,
          brandName: m.brandName || brandById.get(target.brandId)?.name || existingM?.brandName || '',
          mistakeCount: Math.max(existingM?.mistakeCount || 0, m.mistakeCount || 1),
          consecutiveCorrect: m.consecutiveCorrect || 0,
          srsStep: m.srsStep || 0,
          maxSrsStep: m.maxSrsStep || 0,
          intervalDays: m.intervalDays || 1,
          dueAt: m.dueAt || now,
          lastWrongAt: m.lastWrongAt || now,
          updatedAt: m.updatedAt || now
        };
    ops.push({ store: 'mistakes', op: 'put', value: merged });
    summary.restoredMistakes++;
  }

  const existCardById = new Map(existingCards.map((c) => [c.id, c]));
  for (const c of payload.cards || []) {
    const localBrand = resolveBrand(c);
    if (!localBrand || !c.facet) continue;
    const id = `${localBrand.id}:${c.facet}`;
    const existC = mode === 'replace' ? null : existCardById.get(id);
    if (existC && !newer(existC, c)) continue;
    ops.push({
      store: 'cards',
      op: 'put',
      value: {
        id,
        brandId: localBrand.id,
        facet: c.facet,
        state: c.state || 'review',
        reps: c.reps || 0,
        intervalDays: c.intervalDays || 0,
        ease: c.ease ?? 2.5,
        lapses: c.lapses || 0,
        due: c.due || now,
        updatedAt: c.updatedAt || now
      }
    });
    summary.restoredCards++;
  }

  const existAttemptIds = mode === 'replace' ? new Set() : new Set(existingAttempts.map((a) => a.id));
  for (const a of payload.attempts || []) {
    if (!a.id || existAttemptIds.has(a.id)) continue;
    const localBrand = resolveBrand(a);
    ops.push({
      store: 'attempts',
      op: 'put',
      value: {
        id: a.id,
        brandId: localBrand?.id || a.brandKey || a.id,
        brandNameSnapshot: a.brandNameSnapshot || localBrand?.name || '',
        facet: a.facet || 'other',
        mode: a.mode || 'mixed',
        correct: Boolean(a.correct),
        ...(a.partialScore !== undefined ? { partialScore: a.partialScore } : {}),
        responseMs: a.responseMs || 0,
        answerGiven: a.answerGiven || '',
        ts: a.ts || now
      }
    });
    summary.restoredAttempts++;
  }

  return { ops, summary };
}
