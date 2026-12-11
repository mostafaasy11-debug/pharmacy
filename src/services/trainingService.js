// @ts-check
import { getAll, getByIndex, getOne, putOne, runAtomicBatch } from '../data/db.js';
import { getSetting } from '../data/repositories.js';
import { generateId } from '../domain/normalize.js';
import { createCard, reviewCard, rateAnswer } from '../domain/scheduler.js';
import { generateQuizBatch } from '../domain/quiz.js';
import { applyMistakeAttempt } from '../domain/mistakes.js';
import { isBlobUrl, resolveStaticImageUrl } from '../domain/imageAudit.js';
import { getEnrichedLibrary, getLasaIndex } from './databaseService.js';

export async function startTrainingBatch(opts) {
  const [{ items }, cards, mistakes, hideSuspectImages] = await Promise.all([
    getEnrichedLibrary(),
    getAll('cards'),
    getAll('mistakes'),
    getSetting('hideSuspectImages', true)
  ]);
  const cosmeticBrand = String(opts.cosmeticBrand || opts.cosmeticBrandFilter || '').trim();
  const lasaIndex = await getLasaIndex(items);
  const batch = generateQuizBatch(items, { ...opts, cosmeticBrand, cards, mistakes, lasaIndex, hideSuspectImages, now: Date.now() });
  if (batch.questions.length === 0) return { ok: false, batch };

  const session = {
    id: generateId(),
    mode: opts.mode,
    category: opts.category || 'drug',
    classFilter: opts.classFilter || '',
    cosmeticBrand,
    bookmarksOnly: Boolean(opts.bookmarksOnly),
    hardMode: Boolean(opts.hardMode),
    examMode: Boolean(opts.examMode),
    questions: batch.questions,
    index: 0,
    results: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    status: 'active'
  };
  await putOne('sessions', session);
  return { ok: true, session, batch };
}

export async function getActiveSession() {
  const sessions = await getAll('sessions');
  return sessions.find((s) => s.status === 'active') || null;
}

export async function abandonSession(session) {
  await putOne('sessions', { ...session, status: 'completed', updatedAt: Date.now() });
}

export async function saveActiveSession(session) {
  await putOne('sessions', { ...session, updatedAt: Date.now() });
}

/**
 * Record an attempt immediately and update SM-2 card & Mistakes Bank atomically (crash-safe).
 */
export async function recordAttempt(session, question, evalResult, responseMs) {
  const now = Date.now();
  const cardId = `${question.brandId}:${question.facet}`;
  const mistakeKey = question.variantId || question.brandId;
  const [existingCardFound, existingMistake] = await Promise.all([
    getOne('cards', cardId),
    mistakeKey ? getOne('mistakes', mistakeKey) : Promise.resolve(null)
  ]);
  const existingCard = existingCardFound || createCard(question.brandId, question.facet, now);

  const rating = rateAnswer(question, evalResult, responseMs);
  const nextCard = reviewCard(existingCard, rating, now);
  const mistakeAction = applyMistakeAttempt(
    existingMistake,
    {
      id: mistakeKey,
      variantId: question.variantId,
      brandId: question.brandId,
      brandName: question.brandName
    },
    Boolean(evalResult.correct),
    now
  );

  const attempt = {
    id: generateId(),
    sessionId: session.id,
    brandId: question.brandId,
    brandNameSnapshot: question.brandName,
    facet: question.facet,
    mode: question.mode,
    correct: Boolean(evalResult.correct),
    ...(evalResult.partialScore !== undefined ? { partialScore: evalResult.partialScore } : {}),
    responseMs,
    answerGiven: evalResult.answerGiven || '',
    ts: now
  };

  const nextResults = [...session.results, {
    questionId: question.id,
    variantId: question.variantId,
    brandId: question.brandId,
    brandName: question.brandName,
    prompt: question.prompt,
    subject: question.subject || question.indicationLabel || '',
    correct: Boolean(evalResult.correct),
    answer: evalResult.matchedBrand || question.answer,
    given: evalResult.answerGiven || '',
    ...(evalResult.otherBrands?.length ? { otherBrands: evalResult.otherBrands } : {})
  }];

  const nextIndex = session.index + 1;
  const isDone = nextIndex >= session.questions.length;
  const updatedSession = {
    ...session,
    index: nextIndex,
    results: nextResults,
    status: isDone ? 'completed' : 'active',
    updatedAt: now
  };

  /** @type {Array<{ store: string, op: 'put' | 'delete', key?: string, value?: any }>} */
  const ops = [
    { store: 'attempts', op: 'put', value: attempt },
    { store: 'cards', op: 'put', value: nextCard },
    { store: 'sessions', op: 'put', value: updatedSession }
  ];
  if (mistakeAction.action === 'put') {
    ops.push({ store: 'mistakes', op: 'put', value: mistakeAction.record });
  } else if (mistakeAction.action === 'delete') {
    ops.push({ store: 'mistakes', op: 'delete', key: mistakeAction.key });
  }

  await runAtomicBatch(['attempts', 'cards', 'sessions', 'mistakes'], ops);

  return { updatedSession, attempt, mistakeAction };
}

export function revokeBlobUrl(url) {
  if (isBlobUrl(url) && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

export async function getImageObjectUrl(imageId, imageFilename, category = 'drug') {
  let found = imageId ? await getOne('images', imageId) : undefined;
  if (!found && imageFilename) {
    const key = (String(imageFilename).replace(/\\/g, '/').split('/').pop() || '').toLowerCase();
    if (key) found = await getByIndex('images', 'filenameKey', key);
  }
  const blob = found?.displayBlob || found?.blob || found?.thumbBlob;
  if (blob) return URL.createObjectURL(blob);
  return resolveStaticImageUrl(imageFilename, category);
}
