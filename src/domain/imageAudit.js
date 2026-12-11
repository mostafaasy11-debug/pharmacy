// @ts-check

export const VISION_CONFIDENCE_THRESHOLD = 0.6;

/**
 * Build a direct Google Images search URL for an Egyptian medicine box.
 * @param {Record<string, any>} item
 * @returns {string}
 */
export function buildGoogleImagesUrl(item) {
  const query = [
    item?.brandName,
    item?.strength,
    item?.dosageForm,
    'Egypt medicine box'
  ]
    .map((x) => String(x || '').trim())
    .filter(Boolean)
    .join(' ');
  return `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(query || 'Egypt medicine box')}`;
}

/**
 * Return true if the URL is a browser-created `blob:` object URL safe for `URL.revokeObjectURL`.
 * @param {unknown} url
 * @returns {boolean}
 */
export function isBlobUrl(url) {
  return typeof url === 'string' && url.startsWith('blob:');
}

/**
 * Resolve static-hosted `./images/medicines/` or `./images/cosmetics/` path for fallback display/audit.
 * @param {string | undefined | null} imageFilename
 * @param {string} [category]
 * @returns {string | null}
 */
export function resolveStaticImageUrl(imageFilename, category = 'drug') {
  const clean = (String(imageFilename || '').replace(/\\/g, '/').split('/').pop() || '').trim();
  if (!clean) return null;
  const folder = category === 'cosmetic' ? 'cosmetics' : 'medicines';
  return `./images/${folder}/${encodeURIComponent(clean)}`;
}

/**
 * Build the Gemini Vision prompt used to audit whether an image matches a drug card.
 * @param {Record<string, any>} item
 * @returns {string}
 */
export function buildVisionAuditPrompt(item) {
  const brand = String(item?.brandName || '').trim() || 'Unknown';
  const strength = String(item?.strength || '').trim() || 'غير محدد';
  const form = String(item?.dosageForm || '').trim() || 'غير محدد';
  const ingredient = String(item?.activeIngredient || '').trim() || 'غير محدد';

  return [
    'أنت مدقق جودة صور أدوية لصيدليات مصر.',
    'افحص الصورة المرفقة وحدد هل تُظهر بوضوح عبوة أو شريط/منتج الدواء الصيدلاني الصحيح المطابق للبيانات التالية:',
    `- الاسم التجاري (Brand): ${brand}`,
    `- التركيز (Strength): ${strength}`,
    `- الشكل الصيدلاني (Dosage Form): ${form}`,
    `- المادة الفعالة (Active Ingredient): ${ingredient}`,
    '',
    'ارفض الصورة (match: false أو confidence أقل من 0.6) إذا كان:',
    '1. الاسم التجاري على العبوة لدواء مختلف تماماً.',
    '2. الصورة فارغة، تالفة، غير مقروءة، شعاراً عاماً فقط، أو لا علاقة لها بالدواء.',
    '3. الشكل الصيدلاني مختلف بوضوح (مثل أمبول بدل أقراص أو كريم بدل شراب) إلا إذا تعذر تمييزه بوضوح.',
    '',
    'أعد الإجابة بصيغة JSON فقط بدون أي نص إضافي أو Markdown:',
    '{"match": boolean, "confidence": number (0 to 1), "detectedText": string, "reason": string in concise Arabic}'
  ].join('\n');
}

/**
 * Parse Gemini Vision JSON output and apply confidence threshold.
 * @param {string} rawText
 */
export function parseVisionAuditResponse(rawText) {
  let cleaned = String(rawText || '').trim();
  if (!cleaned) {
    return { ok: false, error: 'تعذر قراءة رد الذكاء الاصطناعي كـ JSON صالح.' };
  }

  // Strip optional markdown code fences
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        parsed = null;
      }
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'تعذر قراءة رد الذكاء الاصطناعي كـ JSON صالح.' };
  }

  const match = Boolean(parsed.match);
  const rawConf = Number(parsed.confidence);
  const confidence = Number.isFinite(rawConf)
    ? Math.max(0, Math.min(1, rawConf))
    : (match ? 0.8 : 0.2);

  const detectedText = String(parsed.detectedText || '').trim().slice(0, 300);
  const rawReason = String(parsed.reason || '').trim().slice(0, 300);

  const aiImageStatus = (match && confidence >= VISION_CONFIDENCE_THRESHOLD)
    ? 'verified'
    : 'suspect';

  const reason = rawReason || (
    aiImageStatus === 'verified'
      ? 'تطابق مؤكد بالذكاء الاصطناعي'
      : 'صورة مشتبه بها أو غير مطابقة'
  );

  return {
    ok: true,
    match,
    confidence,
    detectedText,
    reason,
    aiImageStatus
  };
}
