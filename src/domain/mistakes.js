// @ts-check

const DAY_MS = 24 * 60 * 60 * 1000;
export const MISTAKE_INTERVALS_DAYS = [1, 3, 7];

/**
 * Return the spaced-repetition review interval (1d -> 3d -> 7d) for a mistake step.
 * @param {number} step
 * @returns {number}
 */
export function getMistakeIntervalDays(step) {
  if (step <= 0) return MISTAKE_INTERVALS_DAYS[0];
  if (step === 1) return MISTAKE_INTERVALS_DAYS[1];
  return MISTAKE_INTERVALS_DAYS[2];
}

/**
 * Apply an evaluation attempt against a Mistakes Bank record.
 * - Incorrect answer: adds/updates entry with mistakeCount+1, resets consecutiveCorrect=0, due in 1 day.
 * - Correct answer on existing mistake: increments consecutiveCorrect; on 1st correct schedules 3d (or 7d if previously stepped);
 *   on 2nd consecutive correct returns `{ action: 'delete', key }` for automatic removal.
 * @param {any} existing
 * @param {{ id?: string, variantId?: string, brandId?: string, brandName?: string }} itemMeta
 * @param {boolean} isCorrect
 * @param {number} [now]
 * @returns {{ action: 'noop' } | { action: 'put', record: any } | { action: 'delete', key: string }}
 */
export function applyMistakeAttempt(existing, itemMeta, isCorrect, now = Date.now()) {
  const key = itemMeta?.variantId || itemMeta?.id || itemMeta?.brandId;
  if (!key) return { action: 'noop' };

  if (!isCorrect) {
    const mistakeCount = (existing?.mistakeCount || 0) + 1;
    const maxSrsStep = existing?.maxSrsStep || 0;
    const intervalDays = getMistakeIntervalDays(0);
    return {
      action: 'put',
      record: {
        id: key,
        variantId: itemMeta.variantId || key,
        brandId: itemMeta.brandId || '',
        brandName: itemMeta.brandName || existing?.brandName || '',
        mistakeCount,
        consecutiveCorrect: 0,
        srsStep: 0,
        maxSrsStep,
        intervalDays,
        dueAt: now + intervalDays * DAY_MS,
        lastWrongAt: now,
        updatedAt: now
      }
    };
  }

  if (!existing) return { action: 'noop' };

  const consecutiveCorrect = (existing.consecutiveCorrect || 0) + 1;
  if (consecutiveCorrect >= 2) {
    return { action: 'delete', key };
  }

  const nextStep = Math.min(2, (existing.maxSrsStep || 0) + 1);
  const intervalDays = getMistakeIntervalDays(nextStep);
  return {
    action: 'put',
    record: {
      ...existing,
      id: key,
      consecutiveCorrect,
      srsStep: nextStep,
      maxSrsStep: Math.max(existing.maxSrsStep || 0, nextStep),
      intervalDays,
      dueAt: now + intervalDays * DAY_MS,
      updatedAt: now
    }
  };
}

/**
 * Sort Mistakes Bank items: due first, then highest mistakeCount, then earliest dueAt.
 * @param {any[]} mistakes
 * @param {number} [now]
 */
export function sortMistakesForReview(mistakes, now = Date.now()) {
  return [...(mistakes || [])].sort((a, b) => {
    const aDue = (a.dueAt || 0) <= now ? 1 : 0;
    const bDue = (b.dueAt || 0) <= now ? 1 : 0;
    if (aDue !== bDue) return bDue - aDue;
    const countDiff = (b.mistakeCount || 0) - (a.mistakeCount || 0);
    if (countDiff !== 0) return countDiff;
    return (a.dueAt || 0) - (b.dueAt || 0);
  });
}

/**
 * Summarize Mistakes Bank counts filtered by currently active variant ids.
 * @param {any[]} mistakes
 * @param {Set<string> | null} [activeVariantIds]
 * @param {number} [now]
 */
export function summarizeMistakes(mistakes, activeVariantIds = null, now = Date.now()) {
  const filtered = (mistakes || []).filter((m) =>
    !activeVariantIds || activeVariantIds.has(m.variantId || m.id)
  );
  return {
    totalMistakes: filtered.length,
    dueMistakes: filtered.filter((m) => (m.dueAt || 0) <= now).length,
    items: sortMistakesForReview(filtered, now)
  };
}
