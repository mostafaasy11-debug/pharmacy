// @ts-check
import { normalizeSearch } from './normalize.js';
import { editDistance } from './matcher.js';

export const STUDY_DISCLAIMER = 'هذا المساعد الذكي أداة مذاكرة فقط وليس مرجعاً إكلينيكياً. راجع دائماً المراجع المعتمدة للجرعات وموانع الاستعمال والتفاعلات الدوائية.';
export const STUDY_DISCLAIMER_EN = 'This AI Assistant is a personal study tool, not a clinical reference. Always consult approved references for dosing, contraindications, and interactions.';

/**
 * Return disclaimer localized for the requested language.
 * @param {'ar' | 'en'} [lang]
 */
export function getStudyDisclaimer(lang = 'ar') {
  return lang === 'en' ? STUDY_DISCLAIMER_EN : STUDY_DISCLAIMER;
}

/**
 * Format only the selected local records for AI grounding (never full DB, never history, never images).
 * Missing fields are explicitly marked "not entered".
 * @param {Array<any>} selectedItems
 * @returns {string}
 */
export function buildGroundedContext(selectedItems) {
  if (!selectedItems || selectedItems.length === 0) {
    return 'LOCAL DATABASE RECORDS: None selected or matched for this question.';
  }
  const lines = selectedItems.map((it, idx) => {
    const ref = it.refrigerated ? 'Yes (Refrigerated)' : 'No';
    return [
      `Record #${idx + 1}:`,
      `- Brand Name: ${it.brandName}`,
      ...(it.cosmeticBrand ? [`- Cosmetic Brand: ${it.cosmeticBrand}`] : []),
      ...(it.subLine ? [`- Sub-Line: ${it.subLine}`] : []),
      `- Category: ${it.category || 'drug'}`,
      `- Medicine ID: ${it.brandCode || 'not entered'}`,
      `- Strength: ${it.strength || 'not entered'}`,
      `- Dosage Form: ${it.dosageForm || 'not entered'}`,
      `- Active Ingredient: ${it.activeIngredient || 'not entered'}`,
      `- Drug Class: ${it.drugClassLabel || 'not entered'}`,
      ...(it.targetType ? [`- Target Skin / Hair Type: ${it.targetType}`] : []),
      `- Primary Indication: ${it.indicationLabel || 'not entered'}`,
      ...(it.counselingTip ? [`- Pharmacist Counseling Tip: ${it.counselingTip}`] : []),
      ...(it.manufacturer ? [`- Manufacturer / Origin: ${it.manufacturer}`] : []),
      `- Refrigeration Required: ${ref}`
    ].join('\n');
  });
  return `LOCAL DATABASE RECORDS (${selectedItems.length} selected):\n${lines.join('\n\n')}`;
}

/**
 * Build the strict system instruction enforcing two separate sections and zero hallucination.
 * @param {Array<any>} selectedItems
 * @param {'ar' | 'en'} [lang]
 * @returns {string}
 */
export function buildSystemInstruction(selectedItems, lang = 'ar') {
  const ctx = buildGroundedContext(selectedItems);
  if (lang === 'en') {
    return [
      'You are a pharmacy study assistant for a newly graduated pharmacist. Respond in clear English with accurate pharmacological terminology.',
      'STRICT GROUNDING RULES:',
      '1. Every answer MUST contain two clearly labeled sections:',
      '   ### From Your Database',
      '   ### General Knowledge (AI)',
      '2. In "From Your Database", ONLY state facts present in the LOCAL DATABASE RECORDS below. If a field says "not entered", state that it is not entered in the database. Never invent or guess local fields.',
      '3. If a drug asked about is NOT in the LOCAL DATABASE RECORDS below, explicitly state in the first section: "Not present in your local database."',
      '4. Never assume similar-looking brand names have the same active ingredient.',
      '5. In "General Knowledge (AI)", provide helpful pharmacological explanation, mechanism, counseling points, or comparison as general study knowledge.',
      '',
      ctx
    ].join('\n');
  }
  return [
    'You are a pharmacy study assistant for a newly graduated pharmacist. Respond in clear Arabic with English drug names and medical terms.',
    'STRICT GROUNDING RULES:',
    '1. Every answer MUST contain exactly two clearly labeled sections:',
    '   ### من قاعدة بياناتك (From your database)',
    '   ### معلومات عامة (AI)',
    '2. In "من قاعدة بياناتك", ONLY state facts present in the LOCAL DATABASE RECORDS below. If a field says "not entered", state that it is not entered in the database. Never invent or guess local fields.',
    '3. If a drug asked about is NOT in the LOCAL DATABASE RECORDS below, explicitly state in the first section: "غير موجود في قاعدة بياناتك المحلية."',
    '4. Never assume similar-looking brand names have the same active ingredient.',
    '5. In "معلومات عامة (AI)", provide helpful pharmacological explanation, mechanism, counseling points, or comparison as general study knowledge.',
    '',
    ctx
  ].join('\n');
}

/**
 * Find local items mentioned in a user query (max 4 records, one per brand).
 * Matches whole words only: exact brand, a prefix typed by the user ("anto" -> Antodine,
 * min 3 letters), or a one-letter typo on longer names. Multi-word brands match as a phrase.
 * @param {string} queryText
 * @param {Array<any>} allItems
 * @returns {Array<any>}
 */
export function matchMentionedRecords(queryText, allItems) {
  const q = normalizeSearch(queryText);
  if (!q) return [];
  const tokens = q.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const matched = [];
  const seen = new Set();
  for (const it of allItems) {
    const b = normalizeSearch(it.brandName);
    if (b.length < 3 || seen.has(b)) continue;
    const phrase = b.includes(' ') && (` ${tokens.join(' ')} `).includes(` ${b.split(/\s+/).join(' ')} `);
    const hit = phrase || tokens.some((t) => {
      if (t === b) return true;
      if (t.length >= 3 && b.startsWith(t) && !b.includes(' ')) return true;
      if (t.length >= 5 && b.length >= 5 && !b.includes(' ') && editDistance(t, b) <= 1) return true;
      return false;
    });
    if (hit) {
      seen.add(b);
      matched.push(it);
      if (matched.length >= 4) break;
    }
  }
  return matched;
}

/**
 * Basic HTML sanitizer for safe markdown rendering (strips scripts/tags, supports headings & bold & bullets).
 * @param {string} md
 * @returns {string}
 */
export function renderSafeMarkdown(md) {
  const escaped = String(md || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return escaped
    .replace(/^### (.+)$/gm, '<h4 style="margin:10px 0 6px;color:var(--primary);font-size:15px;">$1</h4>')
    .replace(/^## (.+)$/gm, '<h3 style="margin:10px 0 6px;color:var(--primary);font-size:16px;">$1</h3>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/^- (.+)$/gm, '<div style="padding-inline-start:12px;">• $1</div>')
    .replace(/\n/g, '<br />');
}
