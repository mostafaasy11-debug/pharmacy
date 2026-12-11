// @ts-check
import { getOne, getByIndex } from '../../data/db.js';
import { buildVisionAuditPrompt, parseVisionAuditResponse, resolveStaticImageUrl } from '../../domain/imageAudit.js';
import { getAiConfig } from './aiService.js';
import { sendGeminiVisionJson } from './geminiClient.js';
import { getEnrichedLibrary, saveVariantImageAudit } from '../databaseService.js';

let batchState = {
  running: false,
  paused: false,
  stopRequested: false,
  total: 0,
  processed: 0,
  verified: 0,
  suspect: 0,
  failed: 0,
  rateLimited: false,
  pausedSafely: false,
  message: ''
};

export function getBatchAuditState() {
  return { ...batchState };
}

export function pauseBatchImageAudit() {
  if (batchState.running && !batchState.paused) {
    batchState.paused = true;
    batchState.message = 'تم إيقاف الفحص مؤقتاً.';
  }
  return getBatchAuditState();
}

export function resumeBatchImageAudit() {
  if (batchState.running && batchState.paused) {
    batchState.paused = false;
    batchState.message = 'جاري استئناف الفحص...';
  }
  return getBatchAuditState();
}

export function stopBatchImageAudit() {
  if (batchState.running) {
    batchState.stopRequested = true;
    batchState.paused = false;
    batchState.message = 'جاري إيقاف الفحص الدفعي...';
  }
  return getBatchAuditState();
}

function filenameKeyOf(filename) {
  return (String(filename || '').replace(/\\/g, '/').split('/').pop() || '').toLowerCase();
}

function inferImageMime(path, blobType) {
  if (blobType && blobType.startsWith('image/')) return blobType;
  if (/\.png$/i.test(path)) return 'image/png';
  if (/\.gif$/i.test(path)) return 'image/gif';
  if (/\.jpe?g$/i.test(path)) return 'image/jpeg';
  return 'image/webp';
}

async function resolveItemImageBlob(item) {
  if (item.imageId) {
    const img = await getOne('images', item.imageId);
    if (img?.displayBlob) {
      return { blob: img.displayBlob, mimeType: img.displayBlob.type || 'image/webp' };
    }
  }
  const fKey = filenameKeyOf(item.imageFilename);
  if (fKey) {
    const imgByFile = await getByIndex('images', 'filenameKey', fKey);
    if (imgByFile?.displayBlob) {
      return { blob: imgByFile.displayBlob, mimeType: imgByFile.displayBlob.type || 'image/webp' };
    }
  }
  const staticUrl = resolveStaticImageUrl(item.imageFilename, item.category || 'drug');
  if (staticUrl && typeof fetch === 'function') {
    try {
      const res = await fetch(staticUrl);
      if (res && res.ok) {
        const blob = await res.blob();
        if (blob && blob.size > 0) {
          return { blob, mimeType: inferImageMime(staticUrl, blob.type) };
        }
      }
    } catch {
      return null;
    }
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function interruptibleSleep(ms) {
  if (ms <= 0) return;
  const end = Date.now() + ms;
  while (!batchState.stopRequested) {
    const rem = end - Date.now();
    if (rem <= 0) break;
    await sleep(Math.min(150, rem));
  }
}

/**
 * Compute image quality statistics from in-memory/text catalog metadata (zero Blob reads).
 */
export async function getImageAuditStats() {
  const { items } = await getEnrichedLibrary();
  let totalWithImages = 0;
  let uncheckedCount = 0;
  let verifiedCount = 0;
  let suspectCount = 0;
  let flaggedCount = 0;
  let needsFixCount = 0;

  for (const it of items) {
    const hasImg = Boolean(it.imageId || it.imageFilename);
    if (hasImg) totalWithImages++;
    const isFlagged = it.imageStatus === 'flagged';
    const isSuspect = it.aiImageStatus === 'suspect';
    if (isFlagged) flaggedCount++;
    if (isSuspect) suspectCount++;
    if (isFlagged || isSuspect) needsFixCount++;
    if (!isFlagged && it.aiImageStatus === 'verified') verifiedCount++;
    if (hasImg && !isFlagged && (!it.aiImageStatus || it.aiImageStatus === 'unchecked')) {
      uncheckedCount++;
    }
  }

  return {
    totalWithImages,
    uncheckedCount,
    verifiedCount,
    suspectCount,
    flaggedCount,
    needsFixCount
  };
}

/**
 * Audit a single drug variant image using Gemini Vision, reusing the stored Gemini API key.
 * Automatically returns cached IndexedDB results unless `{ force: true }` is passed.
 * @param {string} variantId
 * @param {{ force?: boolean }} [opts]
 */
export async function auditSingleImageWithAi(variantId, { force = false } = {}) {
  const { items } = await getEnrichedLibrary();
  const item = items.find((x) => x.id === variantId);
  if (!item) return { ok: false, error: 'الصنف غير موجود في المكتبة.' };

  if (!force && (item.aiImageStatus === 'verified' || item.aiImageStatus === 'suspect')) {
    return {
      ok: true,
      cached: true,
      match: item.aiImageStatus === 'verified',
      confidence: item.aiConfidence ?? (item.aiImageStatus === 'verified' ? 1 : 0),
      detectedText: item.aiDetectedText || '',
      reason: item.aiReason || '',
      aiImageStatus: item.aiImageStatus
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, error: 'فحص الصور بالـ AI يتطلب اتصالاً بالإنترنت.' };
  }

  const cfg = await getAiConfig();
  if (!cfg.enabled) {
    return { ok: false, error: 'المساعد الذكي غير مفعّل في الإعدادات. فعّل Gemini وأدخل مفتاح API أولاً.' };
  }
  if (cfg.locked) {
    return { ok: false, error: 'مفتاح Gemini API مشفّر ومقفول؛ افتح قفله من تبويب المساعد الذكي أو الإعدادات أولاً.' };
  }
  if (!cfg.apiKey) {
    return { ok: false, error: 'لم يتم إدخال مفتاح Gemini API في الإعدادات.' };
  }

  const resolvedImg = await resolveItemImageBlob(item);
  if (!resolvedImg) {
    return { ok: false, error: 'ملف الصورة غير موجود لهذه البطاقة.' };
  }

  const prompt = buildVisionAuditPrompt(item);
  const res = await sendGeminiVisionJson({
    apiKey: cfg.apiKey,
    model: cfg.model || 'gemini-2.5-flash',
    prompt,
    imageBlob: resolvedImg.blob,
    mimeType: resolvedImg.mimeType
  });

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      rateLimited: Boolean(res.rateLimited),
      error: res.error
    };
  }

  const parsed = parseVisionAuditResponse(res.text);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }

  await saveVariantImageAudit(variantId, parsed);
  return {
    ok: true,
    cached: false,
    ...parsed
  };
}

/**
 * Batch-audit unchecked drug images with rate-limit delay, pause/resume, and 429 exponential backoff.
 * @param {{ batchSize?: number, delayMs?: number, baseBackoffMs?: number, maxRetriesOn429?: number, onProgress?: (s: any) => void }} [opts]
 */
export async function runBatchImageAudit({
  batchSize = 25,
  delayMs = 2500,
  baseBackoffMs = 4000,
  maxRetriesOn429 = 3,
  onProgress
} = {}) {
  if (batchState.running) {
    return { ok: false, error: 'يوجد فحص دفعي قيد التشغيل بالفعل.' };
  }

  const { items } = await getEnrichedLibrary();
  const candidates = items
    .filter(
      (it) =>
        (it.imageId || it.imageFilename) &&
        it.imageStatus !== 'flagged' &&
        (!it.aiImageStatus || it.aiImageStatus === 'unchecked')
    )
    .slice(0, Math.max(1, Number(batchSize) || 25));

  if (candidates.length === 0) {
    return {
      ok: true,
      empty: true,
      total: 0,
      processed: 0,
      verified: 0,
      suspect: 0,
      failed: 0
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, error: 'الفحص الدفعي يتطلب اتصالاً بالإنترنت.' };
  }

  const cfg = await getAiConfig();
  if (!cfg.enabled || cfg.locked || !cfg.apiKey) {
    return {
      ok: false,
      error: cfg.locked
        ? 'مفتاح Gemini API مقفول برقم سري — افتح قفله أولاً.'
        : 'تأكد من تفعيل Gemini وإدخال مفتاح API في الإعدادات.'
    };
  }

  batchState = {
    running: true,
    paused: false,
    stopRequested: false,
    total: candidates.length,
    processed: 0,
    verified: 0,
    suspect: 0,
    failed: 0,
    rateLimited: false,
    pausedSafely: false,
    message: `بدء فحص ${candidates.length} صورة...`
  };

  const emit = () => {
    try { onProgress?.(getBatchAuditState()); } catch {}
  };
  emit();

  try {
    for (let i = 0; i < candidates.length; i++) {
      while (batchState.paused && !batchState.stopRequested) {
        await interruptibleSleep(150);
      }
      if (batchState.stopRequested) {
        batchState.message = 'تم إيقاف الفحص الدفعي وحفظ النتائج المنجزة.';
        emit();
        break;
      }

      const item = candidates[i];
      batchState.message = `فحص (${i + 1}/${candidates.length}): ${item.brandName}`;
      emit();

      let attempt = 0;
      let res = await auditSingleImageWithAi(item.id, { force: false });

      while (!res.ok && res.rateLimited && attempt < maxRetriesOn429 && !batchState.stopRequested) {
        const waitMs = baseBackoffMs * (2 ** attempt);
        attempt++;
        batchState.message = `حد طلبات Gemini (429) — إعادة المحاولة ${attempt}/${maxRetriesOn429} خلال ${Math.ceil(waitMs / 1000)}ث...`;
        emit();
        await interruptibleSleep(waitMs);
        while (batchState.paused && !batchState.stopRequested) {
          await interruptibleSleep(150);
        }
        if (batchState.stopRequested) break;
        res = await auditSingleImageWithAi(item.id, { force: false });
      }

      if (batchState.stopRequested) {
        batchState.message = 'تم إيقاف الفحص الدفعي وحفظ النتائج المنجزة.';
        emit();
        break;
      }

      if (!res.ok && res.rateLimited) {
        batchState.rateLimited = true;
        batchState.pausedSafely = true;
        batchState.running = false;
        batchState.message = 'توقف الفحص بأمان بسبب استمرار حد الطلبات (429). تم حفظ كل النتائج السابقة.';
        emit();
        return { ok: false, ...getBatchAuditState() };
      }

      batchState.processed++;
      if (res.ok) {
        if (res.aiImageStatus === 'verified') batchState.verified++;
        else batchState.suspect++;
      } else {
        batchState.failed++;
      }
      emit();

      if (i < candidates.length - 1 && !batchState.stopRequested) {
        await interruptibleSleep(delayMs);
      }
    }

    batchState.running = false;
    batchState.paused = false;
    if (!batchState.stopRequested) {
      batchState.message = `اكتمل فحص ${batchState.processed} صورة (${batchState.verified} سليمة · ${batchState.suspect} مشتبه بها).`;
    }
    emit();
    return { ok: true, ...getBatchAuditState() };
  } finally {
    batchState.running = false;
  }
}
