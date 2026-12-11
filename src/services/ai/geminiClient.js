// @ts-check

const DEFAULT_TIMEOUT_MS = 25000;

/**
 * Map HTTP / network errors to clear Arabic messages without ever leaking the API key.
 */
function mapGeminiError(status, rawMessage) {
  const msg = (rawMessage || '').toLowerCase();
  if (status === 400 && msg.includes('api key')) return 'مفتاح Gemini API غير صالح. تأكد من نسخه بشكل صحيح.';
  if (status === 401 || status === 403) return 'تم رفض مفتاح API أو لا يملك صلاحية الوصول لهذا الموديل.';
  if (status === 404) return 'الموديل المحدد غير موجود أو غير متاح. تحقق من اسم الموديل (Model ID).';
  if (status === 429) return 'تم تجاوز حد الاستخدام أو الحصة المجانية (Rate limit / Quota exceeded). حاول لاحقاً.';
  if (status >= 500) return 'خطأ مؤقت في خوادم Google Gemini. حاول مرة أخرى بعد قليل.';
  return rawMessage ? `خطأ من Gemini: ${rawMessage}` : `تعذر الاتصال بخدمة Gemini (كود ${status}).`;
}

/**
 * Send a chat request directly from the browser to Google Gemini API.
 * @param {{ apiKey: string, model: string, systemInstruction: string, messages: Array<{ role: 'user' | 'model', text: string }>, timeoutMs?: number, generationConfig?: Record<string, any> }} opts
 * @returns {Promise<{ ok: true, text: string } | { ok: false, error: string }>}
 */
export async function sendGeminiChat({ apiKey, model, systemInstruction, messages, timeoutMs = DEFAULT_TIMEOUT_MS, generationConfig }) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, error: 'مساعد الذكاء الاصطناعي يتطلب اتصالاً بالإنترنت.' };
  }
  const key = (apiKey || '').trim();
  const mdl = (model || '').trim();
  if (!key) return { ok: false, error: 'لم يتم إدخال مفتاح Gemini API.' };
  if (!mdl) return { ok: false, error: 'لم يتم تحديد اسم الموديل (Model ID).' };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mdl)}:generateContent`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const payload = {
    system_instruction: { parts: [{ text: systemInstruction }] },
    contents: messages.map((m) => ({
      role: m.role === 'model' ? 'model' : 'user',
      parts: [{ text: m.text }]
    })),
    ...(generationConfig ? { generationConfig } : {})
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': key
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timer);

    let data = null;
    try { data = await res.json(); } catch {}

    if (!res.ok) {
      const errMsg = data?.error?.message || '';
      return { ok: false, error: mapGeminiError(res.status, errMsg) };
    }

    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    if (!text) return { ok: false, error: 'استجاب Gemini برد فارغ أو غير صالح.' };
    return { ok: true, text };
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') {
      return { ok: false, error: 'انتهت مهلة الاتصال بـ Gemini (Timeout). تحقق من سرعة الإنترنت.' };
    }
    return { ok: false, error: 'فشل الاتصال بالشبكة. تأكد من اتصالك بالإنترنت أو أن المتصفح لا يحجب الطلب.' };
  }
}

/**
 * Convert a Blob / Uint8Array to base64 in 8KB chunks (works in Browser and Node 22).
 * @param {Blob | Uint8Array} blobOrBytes
 * @returns {Promise<string>}
 */
async function blobToBase64(blobOrBytes) {
  const bytes = blobOrBytes instanceof Uint8Array
    ? blobOrBytes
    : new Uint8Array(await blobOrBytes.arrayBuffer());
  let binary = '';
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * Send an image + JSON-mode prompt to Google Gemini Vision API with 429 surfacing & flash-lite fallback.
 * @param {{ apiKey: string, model?: string, prompt: string, imageBlob: Blob | Uint8Array, mimeType?: string, timeoutMs?: number }} opts
 * @returns {Promise<{ ok: true, status: number, modelUsed: string, text: string } | { ok: false, status?: number, rateLimited?: boolean, error: string }>}
 */
export async function sendGeminiVisionJson({
  apiKey,
  model = 'gemini-2.5-flash',
  prompt,
  imageBlob,
  mimeType,
  timeoutMs = DEFAULT_TIMEOUT_MS
}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, error: 'فحص الصور بالذكاء الاصطناعي يتطلب اتصالاً بالإنترنت.' };
  }
  const key = (apiKey || '').trim();
  if (!key) return { ok: false, error: 'لم يتم إدخال مفتاح Gemini API.' };
  if (!imageBlob) return { ok: false, error: 'ملف الصورة غير متوفر للفحص.' };

  let base64;
  try {
    base64 = await blobToBase64(imageBlob);
  } catch {
    return { ok: false, error: 'تعذر قراءة بيانات الصورة لإرسالها للفحص.' };
  }

  const resolvedMime = mimeType || (imageBlob instanceof Blob && imageBlob.type) || 'image/webp';
  const primaryModel = (model || '').trim() || 'gemini-2.5-flash';

  const callOnce = async (targetModel) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const payload = {
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            { inline_data: { mime_type: resolvedMime, data: base64 } }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json'
      }
    };

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      clearTimeout(timer);

      let data = null;
      try { data = await res.json(); } catch {}

      if (!res.ok) {
        const errMsg = data?.error?.message || '';
        return {
          ok: false,
          status: res.status,
          rateLimited: res.status === 429,
          error: mapGeminiError(res.status, errMsg)
        };
      }

      const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      if (!text) return { ok: false, status: res.status, error: 'استجاب Gemini برد فارغ أو غير صالح.' };
      return { ok: true, status: res.status, modelUsed: targetModel, text };
    } catch (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') {
        return { ok: false, error: 'انتهت مهلة الاتصال بـ Gemini (Timeout). تحقق من سرعة الإنترنت.' };
      }
      return { ok: false, error: 'فشل الاتصال بالشبكة. تأكد من اتصالك بالإنترنت أو أن المتصفح لا يحجب الطلب.' };
    }
  };

  const first = await callOnce(primaryModel);
  if (!first.ok && (first.status === 404 || first.status === 400) && primaryModel !== 'gemini-2.5-flash-lite') {
    return callOnce('gemini-2.5-flash-lite');
  }
  return first;
}
