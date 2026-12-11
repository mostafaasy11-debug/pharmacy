// @ts-check

export const BACKUP_TABLES = [
  'brands', 'variants', 'drugClasses', 'indications',
  'mistakes', 'attempts', 'cards', 'sessions', 'settings', 'aiConfig', 'auditLog'
];

/** aiConfig keys that hold the secret (plain or passphrase-encrypted). */
const SECRET_KEYS = new Set(['apiKey', 'apiKeyEnc']);

/**
 * Strip API key material from aiConfig unless explicitly included by the user (Rule 4 / 5.8).
 * @param {any[]} aiConfigRows
 * @param {boolean} includeApiKey
 */
export function sanitizeAiConfigForBackup(aiConfigRows, includeApiKey) {
  if (includeApiKey) return aiConfigRows.map((r) => ({ ...r }));
  return aiConfigRows.filter((r) => !SECRET_KEYS.has(r.key)).map((r) => ({ ...r }));
}

/**
 * Merge restored aiConfig with existing local aiConfig so an empty backup never erases an existing API key.
 * @param {any[]} incomingRows
 * @param {any[]} existingRows
 */
export function mergeAiConfigOnRestore(incomingRows, existingRows) {
  const hasValue = (r) => SECRET_KEYS.has(r.key) && Boolean(r.value);
  const incomingHasSecret = incomingRows.some(hasValue);
  const result = incomingRows.filter((r) => !SECRET_KEYS.has(r.key) || Boolean(r.value));
  if (!incomingHasSecret) {
    for (const r of existingRows) if (hasValue(r)) result.push({ ...r });
  }
  return result;
}

/**
 * Validate a parsed backup manifest object.
 * @param {any} manifest
 * @param {number} currentSchemaVersion
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function validateBackupManifest(manifest, currentSchemaVersion) {
  if (!manifest || typeof manifest !== 'object') {
    return { ok: false, error: 'ملف manifest.json غير صالح أو مفقود.' };
  }
  if (typeof manifest.schemaVersion !== 'number') {
    return { ok: false, error: 'إصدار قاعدة البيانات غير محدد في النسخة الاحتياطية.' };
  }
  if (manifest.schemaVersion > currentSchemaVersion) {
    return { ok: false, error: 'هذه النسخة الاحتياطية من إصدار أحدث من التطبيق.' };
  }
  if (!manifest.counts || typeof manifest.counts !== 'object') {
    return { ok: false, error: 'بيانات الإحصائيات مفقودة في النسخة الاحتياطية.' };
  }
  return { ok: true };
}

const newer = (a, b) => (b.updatedAt || b.createdAt || 0) > (a.updatedAt || a.createdAt || 0);

/**
 * Plan a non-destructive MERGE of a backup into the current database.
 * - Natural-key matching (brand name, taxonomy label, variant dedupe key, image hash) so the same
 *   entity coming from another device is never duplicated under a new id.
 * - Same id on both sides: the most recently updated row wins (never blindly overwrite).
 * - Settings / aiConfig: the local device wins; only missing keys are added.
 * - Foreign keys and SRS card ids are remapped to the surviving local ids.
 * Pure function: returns rows to `put` per table; never mutates its inputs.
 * @param {Record<string, any[]>} incoming  tables from the backup
 * @param {Record<string, any[]>} existing  tables currently in IndexedDB (must include images, brands, variants, ...)
 * @param {any[]} incomingImages image rows from the backup
 * @returns {{ puts: Record<string, any[]>, images: any[], stats: { added: number, updated: number, skipped: number } }}
 */
export function planMerge(incoming, existing, incomingImages = []) {
  const stats = { added: 0, updated: 0, skipped: 0 };
  /** @type {Record<string, any[]>} */
  const puts = {};
  const out = (t, row) => { (puts[t] ||= []).push(row); };

  const byId = (rows) => new Map((rows || []).map((r) => [r.id, r]));
  const idMap = { brands: new Map(), drugClasses: new Map(), indications: new Map(), images: new Map(), variants: new Map() };

  // Generic id-keyed entities matched by a natural key.
  const mergeByNaturalKey = (table, keyOf) => {
    // Unique indexes (nameKey/labelKey) also cover soft-deleted rows, so look at all of them.
    const exist = existing[table] || [];
    const existById = byId(existing[table]);
    const existByKey = new Map(exist.map((r) => [keyOf(r), r]));
    for (const row of incoming[table] || []) {
      const same = existById.get(row.id);
      if (same) {
        idMap[table].set(row.id, row.id);
        if (newer(same, row)) { out(table, row); stats.updated++; } else stats.skipped++;
        continue;
      }
      const twin = existByKey.get(keyOf(row));
      if (twin) { idMap[table].set(row.id, twin.id); stats.skipped++; continue; }
      idMap[table].set(row.id, row.id);
      out(table, row);
      existByKey.set(keyOf(row), row);
      stats.added++;
    }
  };

  mergeByNaturalKey('brands', (r) => r.nameKey);
  mergeByNaturalKey('drugClasses', (r) => r.labelKey);
  mergeByNaturalKey('indications', (r) => r.labelKey);

  // Images matched by content hash.
  const existImgs = existing.images || [];
  const imgByHash = new Map(existImgs.map((im) => [im.sha256, im]));
  const imgIds = new Set(existImgs.map((im) => im.id));
  const imagesToPut = [];
  for (const im of incomingImages) {
    if (imgIds.has(im.id)) { idMap.images.set(im.id, im.id); continue; }
    const twin = im.sha256 ? imgByHash.get(im.sha256) : undefined;
    if (twin) { idMap.images.set(im.id, twin.id); continue; }
    idMap.images.set(im.id, im.id);
    imagesToPut.push(im);
    imgByHash.set(im.sha256, im);
  }

  // Variants: remap FKs, match by dedupe key.
  const remap = (map, id) => (id && map.has(id) ? map.get(id) : id);
  const existVarById = byId(existing.variants);
  const existVarByKey = new Map((existing.variants || []).filter((v) => !v.deletedAt).map((v) => [v.activeDedupeKey, v]));
  for (const v of incoming.variants || []) {
    const row = {
      ...v,
      brandId: remap(idMap.brands, v.brandId),
      ...(v.drugClassId ? { drugClassId: remap(idMap.drugClasses, v.drugClassId) } : {}),
      ...(v.indicationId ? { indicationId: remap(idMap.indications, v.indicationId) } : {}),
      ...(v.imageId ? { imageId: remap(idMap.images, v.imageId) } : {})
    };
    const same = existVarById.get(v.id);
    if (same) {
      idMap.variants.set(v.id, v.id);
      if (newer(same, row)) { out('variants', row); stats.updated++; } else stats.skipped++;
      continue;
    }
    const twin = !v.deletedAt ? existVarByKey.get(v.activeDedupeKey) : undefined;
    if (twin) {
      idMap.variants.set(v.id, twin.id);
      // Enrich the local twin with fields it lacks instead of dropping the backup's data.
      const patch = { ...twin };
      let changed = false;
      for (const f of ['activeIngredient', 'broadCategory', 'drugClassId', 'indicationId', 'imageId', 'forceComplete']) {
        if (!patch[f] && row[f]) { patch[f] = row[f]; changed = true; }
      }
      for (const f of ['brandCode', 'cosmeticBrand', 'subLine', 'targetType', 'counselingTip', 'manufacturer', 'batch', 'notes', 'bookmarked', 'imageFilename', 'imageStatus', 'flagReason', 'aiImageStatus', 'aiReason', 'aiConfidence', 'aiDetectedText', 'aiAuditedAt']) {
        if (patch[f] === undefined && row[f] !== undefined) { patch[f] = row[f]; changed = true; }
      }
      if (changed) { patch.updatedAt = Math.max(twin.updatedAt || 0, row.updatedAt || 0); out('variants', patch); stats.updated++; }
      else stats.skipped++;
      continue;
    }
    idMap.variants.set(v.id, v.id);
    out('variants', row);
    existVarByKey.set(v.activeDedupeKey, row);
    stats.added++;
  }

  // History: attempts are immutable; cards keep the most recently updated per (brand, facet).
  const existAttempts = new Set((existing.attempts || []).map((a) => a.id));
  for (const a of incoming.attempts || []) {
    if (existAttempts.has(a.id)) { stats.skipped++; continue; }
    out('attempts', { ...a, brandId: remap(idMap.brands, a.brandId) });
    stats.added++;
  }
  const cardById = byId(existing.cards);
  const pendingCards = new Map();
  for (const c of incoming.cards || []) {
    const brandId = remap(idMap.brands, c.brandId);
    const id = `${brandId}:${c.facet}`;
    const row = { ...c, brandId, id };
    const cur = pendingCards.get(id) || cardById.get(id);
    if (!cur || newer(cur, row)) pendingCards.set(id, row);
  }
  for (const [id, row] of pendingCards) {
    const cur = cardById.get(id);
    if (!cur || newer(cur, row)) { out('cards', row); cur ? stats.updated++ : stats.added++; }
  }

  const existMistakes = byId(existing.mistakes);
  for (const m of incoming.mistakes || []) {
    const variantId = remap(idMap.variants, m.variantId || m.id);
    if (!variantId) continue;
    const brandId = remap(idMap.brands, m.brandId);
    const row = { ...m, id: variantId, variantId, ...(brandId ? { brandId } : {}) };
    const cur = existMistakes.get(variantId);
    if (!cur || newer(cur, row)) {
      out('mistakes', row);
      cur ? stats.updated++ : stats.added++;
    }
  }

  // Sessions / audit: add what's missing. A restored "active" session would hijack the user's screen.
  const existSess = new Set((existing.sessions || []).map((s) => s.id));
  for (const s of incoming.sessions || []) {
    if (existSess.has(s.id)) continue;
    out('sessions', { ...s, status: 'completed' });
  }
  const existAudit = new Set((existing.auditLog || []).map((s) => s.id));
  for (const a of incoming.auditLog || []) if (!existAudit.has(a.id)) out('auditLog', a);

  // Settings & AI config: local wins; add missing keys only (API key handled by mergeAiConfigOnRestore).
  for (const t of ['settings', 'aiConfig']) {
    const have = new Set((existing[t] || []).map((r) => r.key));
    for (const r of incoming[t] || []) {
      if (t === 'aiConfig' && SECRET_KEYS.has(r.key) && !r.value) continue;
      if (!have.has(r.key)) out(t, r);
    }
  }

  return { puts, images: imagesToPut, stats };
}
