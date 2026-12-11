// @ts-check

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Create a fresh scheduler card for (brandId, facet).
 * @param {string} brandId
 * @param {string} facet
 * @param {number} now
 */
export function createCard(brandId, facet, now) {
  return {
    id: `${brandId}:${facet}`,
    brandId,
    facet,
    state: 'new',
    reps: 0,
    intervalDays: 0,
    ease: 2.5,
    lapses: 0,
    due: now,
    updatedAt: now
  };
}

/**
 * Review a card using SM-2 algorithm.
 * rating: 'again' (wrong), 'good' (correct), 'easy' (fast correct)
 * @param {any} card
 * @param {'again' | 'good' | 'easy'} rating
 * @param {number} now
 */
export function reviewCard(card, rating, now) {
  let { reps, intervalDays, ease, lapses } = card;

  if (rating === 'again') {
    reps = 0;
    intervalDays = 0;
    lapses = (lapses || 0) + 1;
    ease = Math.max(1.3, (ease || 2.5) - 0.2);
    return {
      ...card,
      state: 'relearning',
      reps,
      intervalDays,
      ease: Number(ease.toFixed(2)),
      lapses,
      due: now + 10 * 60 * 1000, // 10 minutes
      updatedAt: now
    };
  }

  reps = (reps || 0) + 1;
  if (reps === 1) intervalDays = rating === 'easy' ? 4 : 1;
  else if (reps === 2) intervalDays = rating === 'easy' ? 7 : 6;
  else {
    const mult = rating === 'easy' ? 1.3 : 1.0;
    intervalDays = Math.max(1, Math.round(intervalDays * ease * mult));
  }

  if (rating === 'easy') ease = Math.min(3.0, ease + 0.15);

  return {
    ...card,
    state: 'review',
    reps,
    intervalDays,
    ease: Number(ease.toFixed(2)),
    lapses,
    due: now + intervalDays * DAY_MS,
    updatedAt: now
  };
}

/**
 * Map an answer to an SRS rating. Speed only counts for tap-to-answer (MCQ) questions;
 * typed answers always take longer, so being fast there says little about recall.
 * Near-miss typos ('almost') are never rated 'easy'.
 * @param {{ kind?: string }} question
 * @param {{ correct?: boolean, status?: string }} evalResult
 * @param {number} responseMs
 * @returns {'again' | 'good' | 'easy'}
 */
export function rateAnswer(question, evalResult, responseMs) {
  if (!evalResult.correct) return 'again';
  if (evalResult.status === 'almost') return 'good';
  if (question.kind === 'mcq' && responseMs < 4000) return 'easy';
  return 'good';
}
