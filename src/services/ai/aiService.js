// @ts-check
import { getAll, putOne, runAtomicBatch } from '../../data/db.js';
import { encryptSecret, decryptSecret } from '../../data/secretBox.js';
import { buildSystemInstruction, matchMentionedRecords } from '../../domain/grounding.js';
import {
  filterCosmeticCandidates,
  buildCosmeticsRoutinePrompt,
  parseCosmeticsRoutineResponse
} from '../../domain/cosmeticsRoutine.js';
import { getEnrichedLibrary } from '../databaseService.js';
import { sendGeminiChat } from './geminiClient.js';

/** API key kept in memory only while a passphrase-protected key is unlocked (cleared on reload). */
let unlockedKey = '';

export async function getAiConfig() {
  const rows = await getAll('aiConfig');
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const plain = String(map.get('apiKey') || '');
  const hasEncryptedKey = Boolean(map.get('apiKeyEnc'));
  return {
    enabled: Boolean(map.get('enabled') ?? false),
    apiKey: plain || unlockedKey,
    hasEncryptedKey: hasEncryptedKey && !plain,
    locked: hasEncryptedKey && !plain && !unlockedKey,
    model: String(map.get('model') || 'gemini-2.5-flash'),
    trainingCheckEnabled: Boolean(map.get('trainingCheckEnabled') ?? false)
  };
}

export async function saveAiConfig(patch) {
  const now = Date.now();
  for (const [key, value] of Object.entries(patch)) {
    await putOne('aiConfig', { key, value, updatedAt: now });
  }
}

export async function clearAiApiKey() {
  unlockedKey = '';
  await runAtomicBatch(['aiConfig'], [
    { store: 'aiConfig', op: 'put', value: { key: 'apiKey', value: '', updatedAt: Date.now() } },
    { store: 'aiConfig', op: 'delete', key: 'apiKeyEnc' }
  ]);
}

/**
 * Encrypt the current API key with a passphrase and remove the plain copy from storage.
 * @param {string} passphrase
 */
export async function protectApiKey(passphrase) {
  if (passphrase.length < 6) return { ok: false, error: 'كلمة المرور يجب ألا تقل عن 6 أحرف.' };
  const cfg = await getAiConfig();
  if (!cfg.apiKey) return { ok: false, error: 'أدخل مفتاح API واحفظه أولاً.' };
  const box = await encryptSecret(cfg.apiKey, passphrase);
  unlockedKey = cfg.apiKey;
  await runAtomicBatch(['aiConfig'], [
    { store: 'aiConfig', op: 'put', value: { key: 'apiKeyEnc', value: box, updatedAt: Date.now() } },
    { store: 'aiConfig', op: 'put', value: { key: 'apiKey', value: '', updatedAt: Date.now() } }
  ]);
  return { ok: true };
}

/** @param {string} passphrase */
export async function unlockApiKey(passphrase) {
  const rows = await getAll('aiConfig');
  const box = rows.find((r) => r.key === 'apiKeyEnc')?.value;
  if (!box) return { ok: false, error: 'لا يوجد مفتاح محمي.' };
  try {
    unlockedKey = await decryptSecret(box, passphrase);
    return { ok: true };
  } catch {
    return { ok: false, error: 'كلمة المرور غير صحيحة.' };
  }
}

export function lockApiKey() {
  unlockedKey = '';
}

/** Store the key in plain text again (requires it to be unlocked). */
export async function removeApiKeyProtection() {
  if (!unlockedKey) return { ok: false, error: 'افتح القفل أولاً.' };
  await runAtomicBatch(['aiConfig'], [
    { store: 'aiConfig', op: 'put', value: { key: 'apiKey', value: unlockedKey, updatedAt: Date.now() } },
    { store: 'aiConfig', op: 'delete', key: 'apiKeyEnc' }
  ]);
  return { ok: true };
}

export async function testAiConnection(overrideCfg) {
  const cfg = overrideCfg || await getAiConfig();
  return sendGeminiChat({
    apiKey: cfg.apiKey,
    model: cfg.model,
    systemInstruction: 'Reply with OK only.',
    messages: [{ role: 'user', text: 'Ping' }],
    timeoutMs: 15000
  });
}

/**
 * Send a grounded conversation turn using only attached or mentioned local records.
 * @param {Array<{ role: 'user' | 'model', text: string }>} history
 * @param {Array<any>} attachedItems
 */
export async function askGroundedAssistant(history, attachedItems, lang = 'ar') {
  const cfg = await getAiConfig();
  if (!cfg.enabled) {
    return {
      ok: false,
      error: lang === 'en' ? 'AI Assistant is currently disabled in Settings.' : 'مساعد الذكاء الاصطناعي معطّل حالياً من الإعدادات.'
    };
  }

  let groundedItems = [...attachedItems];
  if (groundedItems.length === 0 && history.length > 0) {
    const lastUserMsg = [...history].reverse().find((m) => m.role === 'user')?.text || '';
    const { items } = await getEnrichedLibrary();
    groundedItems = matchMentionedRecords(lastUserMsg, items);
  }

  const systemInstruction = buildSystemInstruction(groundedItems, lang);
  // Send only the last 6 messages for context efficiency
  const recent = history.slice(-6);
  return sendGeminiChat({
    apiKey: cfg.apiKey,
    model: cfg.model,
    systemInstruction,
    messages: recent
  });
}

/**
 * Optional AI check for typed answers: is the typed text a harmless misspelling of the right brand,
 * or a different real drug? Never changes the grade; the answer is shown as extra feedback only.
 * @param {{ brandName: string, answer: string }} question
 * @param {string} typed
 * @param {any | null} item local record of the expected drug (for grounding)
 * @param {'ar' | 'en'} [lang]
 */
export async function checkTypedAnswerWithAi(question, typed, item, lang = 'ar') {
  const cfg = await getAiConfig();
  if (!cfg.enabled || !cfg.trainingCheckEnabled) {
    return {
      ok: false,
      error: lang === 'en' ? 'AI check is not enabled in Settings.' : 'التحقق بالذكاء الاصطناعي غير مفعّل في الإعدادات.'
    };
  }
  if (!cfg.apiKey) {
    return {
      ok: false,
      error: cfg.locked
        ? (lang === 'en' ? 'API key is locked. Unlock it in Settings.' : 'مفتاح API مقفل. افتحه من الإعدادات.')
        : (lang === 'en' ? 'API key is not configured.' : 'مفتاح API غير مضبوط.')
    };
  }
  const text = lang === 'en'
    ? `I typed: "${typed}". Correct brand name: "${question.answer}". Is my answer a minor spelling typo of this same drug, or a different medicine? Reply briefly.`
    : `كتبت: "${typed}". الاسم التجاري الصحيح: "${question.answer}". هل ما كتبته خطأ إملائي بسيط في نفس الاسم، أم هو اسم دواء آخر مختلف؟ أجب باختصار شديد.`;
  return sendGeminiChat({
    apiKey: cfg.apiKey,
    model: cfg.model,
    systemInstruction: buildSystemInstruction(item ? [item] : [], lang),
    messages: [{ role: 'user', text }],
    timeoutMs: 20000
  });
}

/**
 * Generate a strictly grounded Cosmetics Routine or single-step product recommendation
 * using ONLY products from the user's local Cosmetics catalog (`category === 'cosmetic'`).
 *
 * @param {{ profile: string, scope: string, cosmeticBrand?: string, notes?: string, lang?: 'ar' | 'en' }} opts
 */
export async function generateCosmeticsRoutine({
  profile,
  scope,
  cosmeticBrand = '',
  notes = '',
  lang = 'ar'
}) {
  const isEn = lang === 'en';
  const cfg = await getAiConfig();
  if (!cfg.enabled) {
    return {
      ok: false,
      error: isEn
        ? 'AI Assistant is currently disabled in Settings.'
        : 'مساعد الذكاء الاصطناعي معطّل حالياً من الإعدادات.'
    };
  }
  if (!cfg.apiKey) {
    return {
      ok: false,
      error: cfg.locked
        ? (isEn ? 'Gemini API key is locked. Unlock it in Settings.' : 'مفتاح Gemini API مقفل. افتحه من الإعدادات أولاً.')
        : (isEn ? 'Gemini API key is not configured in Settings.' : 'مفتاح Gemini API غير مضبوط في الإعدادات.')
    };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      error: isEn
        ? 'Cosmetics Routine AI requires an internet connection.'
        : 'ميزة روتين الكوزمتكس بالذكاء الاصطناعي تتطلب اتصالاً بالإنترنت.'
    };
  }

  const { items } = await getEnrichedLibrary();
  const allCosmetics = items.filter((it) => (it.category || 'drug') === 'cosmetic');
  if (allCosmetics.length === 0) {
    return {
      ok: false,
      error: isEn
        ? 'No Cosmetics products found in your local library yet. Import or sync the Cosmetics catalog first.'
        : 'لا توجد منتجات تجميل في مكتبتك المحلية حالياً. قم باستيراد أو مزامنة قاعدة الكوزمتكس أولاً.'
    };
  }

  const candidates = filterCosmeticCandidates(allCosmetics, { profile, scope, cosmeticBrand });
  if (candidates.length === 0) {
    return {
      ok: false,
      error: isEn
        ? 'No matching Cosmetics products were found for the selected brand or filter.'
        : 'لا توجد منتجات كوزمتكس مطابقة للبراند أو الفلتر المختار.'
    };
  }

  const { systemInstruction, userPrompt } = buildCosmeticsRoutinePrompt({
    profile,
    scope,
    cosmeticBrand,
    notes,
    candidates,
    lang
  });

  const res = await sendGeminiChat({
    apiKey: cfg.apiKey,
    model: cfg.model,
    systemInstruction,
    messages: [{ role: 'user', text: userPrompt }],
    timeoutMs: 35000,
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json'
    }
  });

  if (!res.ok) {
    return { ok: false, error: res.error };
  }

  const parsed = parseCosmeticsRoutineResponse(res.text, candidates);
  if (!parsed.ok) {
    return {
      ok: false,
      error: isEn
        ? 'Could not build a grounded recommendation from your local Cosmetics database. Try broadening the brand filter or retrying.'
        : 'تعذر توليد توصية معتمدة من قاعدة الكوزمتكس المحلية. جرّب توسيع فلتر البراند أو المحاولة مرة أخرى.'
    };
  }

  return {
    ok: true,
    routine: parsed.routine,
    candidateCount: candidates.length,
    matchedCount: parsed.matchedCount,
    rejectedCount: parsed.rejectedCount
  };
}
