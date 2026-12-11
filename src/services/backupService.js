// @ts-check
import { getAll, runAtomicBatch, SCHEMA_VERSION } from '../data/db.js';
import { setSetting } from '../data/repositories.js';
import { readZip, writeZipStore } from '../data/zipCodec.js';
import { BACKUP_TABLES, sanitizeAiConfigForBackup, mergeAiConfigOnRestore, validateBackupManifest, planMerge } from '../domain/backupSchema.js';
import { generateId } from '../domain/normalize.js';
import { sniffImageMime } from '../data/imageProcessor.js';
import { syncDrugsStoreIfNeeded, getLasaIndex, invalidateLibraryCache } from './databaseService.js';

import { APP_VERSION } from '../version.js';

async function sha256Hex(uint8) {
  const hash = await crypto.subtle.digest('SHA-256', uint8);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Export full database + images as a versioned ZIP with SHA-256 checksums.
 * @param {{ includeApiKey?: boolean }} [opts]
 */
export async function exportBackupZip(opts = {}) {
  const includeApiKey = Boolean(opts.includeApiKey);
  const enc = new TextEncoder();
  /** @type {Array<{ name: string, data: Uint8Array }>} */
  const zipEntries = [];
  /** @type {Record<string, number>} */
  const counts = {};
  /** @type {Record<string, string>} */
  const checksums = {};

  for (const table of BACKUP_TABLES) {
    let rows = await getAll(table);
    if (table === 'aiConfig') rows = sanitizeAiConfigForBackup(rows, includeApiKey);
    counts[table] = rows.length;
    const data = enc.encode(JSON.stringify(rows));
    const fname = `tables/${table}.json`;
    checksums[fname] = await sha256Hex(data);
    zipEntries.push({ name: fname, data });
  }

  const images = await getAll('images');
  counts.images = images.length;
  const imgMeta = [];
  for (const im of images) {
    const bytes = new Uint8Array(im.displayBlob ? await im.displayBlob.arrayBuffer() : new ArrayBuffer(0));
    const fname = `images/${im.id}.bin`;
    checksums[fname] = await sha256Hex(bytes);
    zipEntries.push({ name: fname, data: bytes });

    // Keep the thumbnail separately when it differs from the display image (older backups lack it).
    let hasThumb = false;
    if (im.thumbBlob && im.thumbBlob !== im.displayBlob && im.thumbBlob.size !== im.displayBlob?.size) {
      const tBytes = new Uint8Array(await im.thumbBlob.arrayBuffer());
      const tname = `images/${im.id}.thumb.bin`;
      checksums[tname] = await sha256Hex(tBytes);
      zipEntries.push({ name: tname, data: tBytes });
      hasThumb = true;
    }
    imgMeta.push({
      id: im.id, width: im.width, height: im.height, sha256: im.sha256, originalFilename: im.originalFilename,
      filenameKey: im.filenameKey || ((im.originalFilename || '').split('/').pop() || '').toLowerCase(),
      createdAt: im.createdAt, mime: im.displayBlob?.type || '', thumbMime: im.thumbBlob?.type || '', hasThumb
    });
  }
  const imgMetaBytes = enc.encode(JSON.stringify(imgMeta));
  checksums['tables/images_meta.json'] = await sha256Hex(imgMetaBytes);
  zipEntries.push({ name: 'tables/images_meta.json', data: imgMetaBytes });

  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    appVersion: APP_VERSION,
    createdAt: Date.now(),
    includesApiKey: includeApiKey,
    counts,
    checksums
  };
  zipEntries.unshift({ name: 'manifest.json', data: enc.encode(JSON.stringify(manifest, null, 2)) });

  const blob = writeZipStore(zipEntries);
  await setSetting('lastBackupAt', Date.now());
  return { ok: true, blob, manifest };
}

/**
 * Parse and verify a backup ZIP file before restoring.
 * @param {File} file
 */
export async function previewBackupZip(file) {
  try {
    const entries = await readZip(await file.arrayBuffer());
    const dec = new TextDecoder('utf-8');
    const mBytes = entries.get('manifest.json');
    if (!mBytes) return { ok: false, error: 'هذا الملف لا يحتوي على manifest.json.' };

    const manifest = JSON.parse(dec.decode(mBytes));
    const v = validateBackupManifest(manifest, SCHEMA_VERSION);
    if (!v.ok) return v;

    // Verify SHA-256 checksums
    if (manifest.checksums) {
      for (const [fname, expected] of Object.entries(manifest.checksums)) {
        const bytes = entries.get(fname);
        if (!bytes) return { ok: false, error: `ملف ناقص داخل النسخة الاحتياطية: ${fname}` };
        const actual = await sha256Hex(bytes);
        if (actual !== expected) return { ok: false, error: `تلف في سلامة الملف (SHA-256): ${fname}` };
      }
    }

    /** @type {Record<string, any[]>} */
    const tables = {};
    for (const t of BACKUP_TABLES) {
      const b = entries.get(`tables/${t}.json`);
      tables[t] = b ? JSON.parse(dec.decode(b)) : [];
    }

    const imgMetaBytes = entries.get('tables/images_meta.json');
    const imgMeta = imgMetaBytes ? JSON.parse(dec.decode(imgMetaBytes)) : [];
    const images = imgMeta.map((m) => {
      const raw = entries.get(`images/${m.id}.bin`) || new Uint8Array(0);
      const displayBlob = new Blob([raw], { type: m.mime || sniffImageMime(raw) });
      const thumbRaw = m.hasThumb ? entries.get(`images/${m.id}.thumb.bin`) : null;
      const thumbBlob = thumbRaw ? new Blob([thumbRaw], { type: m.thumbMime || sniffImageMime(thumbRaw) }) : displayBlob;
      const { mime, thumbMime, hasThumb, ...rest } = m;
      const filenameKey = m.filenameKey || ((m.originalFilename || '').split('/').pop() || '').toLowerCase();
      return { ...rest, ...(filenameKey ? { filenameKey } : {}), thumbBlob, displayBlob };
    });
    return { ok: true, manifest, tables, images };
  } catch (err) {
    return { ok: false, error: 'تعذر قراءة ملف النسخة الاحتياطية. تأكد أنه ملف ZIP سليم.' };
  }
}

/**
 * Apply a verified backup atomically in 'replace' or 'merge' mode.
 * @param {{ manifest: any, tables: Record<string, any[]>, images: any[] }} parsed
 * @param {'replace' | 'merge'} mode
 */
export async function restoreBackupZip(parsed, mode) {
  const existingAi = await getAll('aiConfig');
  const mergedAi = mergeAiConfigOnRestore(parsed.tables.aiConfig || [], existingAi);

  /** @type {Array<{ store: string, op: 'put' | 'delete', value?: any, key?: string }>} */
  const ops = [];
  let merge = null;

  if (mode === 'replace') {
    for (const t of [...BACKUP_TABLES, 'images']) {
      const cur = await getAll(t);
      for (const row of cur) {
        const k = t === 'settings' || t === 'aiConfig' ? row.key : row.id;
        if (k) ops.push({ store: t, op: 'delete', key: k });
      }
    }
    for (const t of BACKUP_TABLES) {
      const rows = t === 'aiConfig' ? mergedAi : (parsed.tables[t] || []);
      for (const r of rows) ops.push({ store: t, op: 'put', value: r });
    }
    for (const im of parsed.images) ops.push({ store: 'images', op: 'put', value: im });
  } else {
    /** @type {Record<string, any[]>} */
    const existing = {};
    for (const t of [...BACKUP_TABLES, 'images']) existing[t] = await getAll(t);
    merge = planMerge({ ...parsed.tables, aiConfig: mergedAi }, existing, parsed.images);
    for (const [t, rows] of Object.entries(merge.puts)) {
      for (const r of rows) ops.push({ store: t, op: 'put', value: r });
    }
    for (const im of merge.images) ops.push({ store: 'images', op: 'put', value: im });
  }

  ops.push({ store: 'auditLog', op: 'put', value: { id: generateId(), action: `RESTORE_${mode.toUpperCase()}`, ts: Date.now() } });

  await runAtomicBatch([...BACKUP_TABLES, 'images'], ops);
  invalidateLibraryCache();
  await syncDrugsStoreIfNeeded();
  await getLasaIndex();
  const verifyBrands = await getAll('brands');
  return { ok: true, brandsCount: verifyBrands.filter((b) => !b.deletedAt).length, ...(merge ? { merge: merge.stats } : {}) };
}
