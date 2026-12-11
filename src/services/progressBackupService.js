// @ts-check
import { getAll, runAtomicBatch } from '../data/db.js';
import { setSetting } from '../data/repositories.js';
import { generateId } from '../domain/normalize.js';
import { buildProgressPayload, validateProgressPayload, planProgressRestore } from '../domain/progressBackup.js';
import { invalidateLibraryCache, syncDrugsStoreIfNeeded } from './databaseService.js';
import { APP_VERSION } from '../version.js';

/**
 * Export compact JSON progress backup (mistakes, notes, bookmarks, SRS cards, attempts, flagged/audit image statuses).
 */
export async function exportProgressJson() {
  const [brands, variants, mistakes, cards, attempts] = await Promise.all([
    getAll('brands'),
    getAll('variants'),
    getAll('mistakes'),
    getAll('cards'),
    getAll('attempts')
  ]);
  const now = Date.now();
  const payload = buildProgressPayload({
    brands,
    variants,
    mistakes,
    cards,
    attempts,
    appVersion: APP_VERSION,
    now
  });
  const json = JSON.stringify(payload, null, 2);
  const filename = `PharmTrainer_Progress_${new Date(now).toISOString().slice(0, 10)}.json`;
  await setSetting('lastProgressBackupAt', now);
  return { ok: true, json, filename, counts: payload.counts, payload };
}

/**
 * Parse and validate an imported progress JSON file or raw JSON string.
 * @param {File | string} fileOrText
 */
export async function previewProgressJson(fileOrText) {
  try {
    const rawText = typeof fileOrText === 'string' ? fileOrText : await fileOrText.text();
    const parsed = JSON.parse(rawText);
    const check = validateProgressPayload(parsed);
    if (!check.ok) return check;
    return {
      ok: true,
      payload: parsed,
      counts: parsed.counts || {
        itemAnnotations: (parsed.itemAnnotations || []).length,
        mistakes: (parsed.mistakes || []).length,
        cards: (parsed.cards || []).length,
        attempts: (parsed.attempts || []).length
      }
    };
  } catch {
    return { ok: false, error: 'INVALID_PROGRESS_FILE' };
  }
}

/**
 * Restore lightweight progress JSON atomically in 'merge' (default) or 'replace' mode.
 * @param {any} payload
 * @param {'merge' | 'replace'} [mode]
 */
export async function restoreProgressJson(payload, mode = 'merge') {
  const check = validateProgressPayload(payload);
  if (!check.ok) return check;

  const [brands, variants, drugs, mistakes, cards, attempts] = await Promise.all([
    getAll('brands'),
    getAll('variants'),
    getAll('drugs'),
    getAll('mistakes'),
    getAll('cards'),
    getAll('attempts')
  ]);

  const { ops, summary } = planProgressRestore(
    payload,
    { brands, variants, drugs, mistakes, cards, attempts },
    mode === 'replace' ? 'replace' : 'merge',
    Date.now()
  );

  ops.push({
    store: 'auditLog',
    op: 'put',
    value: { id: generateId(), action: `RESTORE_PROGRESS_${mode === 'replace' ? 'REPLACE' : 'MERGE'}`, ts: Date.now() }
  });

  await runAtomicBatch(['variants', 'drugs', 'mistakes', 'cards', 'attempts', 'auditLog'], ops);
  invalidateLibraryCache();
  await syncDrugsStoreIfNeeded();
  return { ok: true, summary };
}
