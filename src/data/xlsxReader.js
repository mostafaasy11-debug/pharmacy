// @ts-check
import { readZip } from './zipCodec.js';

function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) idx = idx * 26 + (letters.charCodeAt(i) - 64);
  return idx - 1;
}

function normalizeSheetHeader(h) {
  return String(h || '').trim().toLowerCase().replace(/[\s_\-/&()+]+/g, '');
}

const SHEET_HEADER_SIGNALS = new Set([
  'productname', 'brandname', 'tradename', 'medicineid', 'productid',
  'activeingredient', 'keyactiveingredients', 'cosmeticbrand'
]);

function parseWorksheetXml(sheetBytes, sharedStrings, parser, dec) {
  const doc = parser.parseFromString(dec.decode(sheetBytes), 'application/xml');
  const rawRows = [];
  doc.querySelectorAll('sheetData > row').forEach((rowEl) => {
    const rowArr = [];
    rowEl.querySelectorAll('c').forEach((cEl) => {
      const ref = cEl.getAttribute('r') || '';
      const match = ref.match(/^([A-Z]+)/);
      const colIdx = match ? colLettersToIndex(match[1]) : rowArr.length;
      const type = cEl.getAttribute('t');
      let val = '';
      if (type === 's') {
        const sIdx = Number(cEl.querySelector('v')?.textContent || '-1');
        val = sharedStrings[sIdx] ?? '';
      } else if (type === 'inlineStr') {
        val = Array.from(cEl.querySelectorAll('is t')).map((t) => t.textContent || '').join('');
      } else {
        val = cEl.querySelector('v')?.textContent || '';
      }
      rowArr[colIdx] = val;
    });
    if (rowArr.some((x) => x != null && String(x).trim() !== '')) rawRows.push(rowArr);
  });
  return rawRows;
}

function listWorkbookSheets(entries, parser, dec) {
  const relTargets = new Map();
  const relBytes = entries.get('xl/_rels/workbook.xml.rels');
  if (relBytes) {
    const relDoc = parser.parseFromString(dec.decode(relBytes), 'application/xml');
    Array.from(relDoc.getElementsByTagName('Relationship')).forEach((rel) => {
      const id = rel.getAttribute('Id') || '';
      let target = rel.getAttribute('Target') || '';
      if (!id || !target) return;
      target = target.replace(/^\/+/, '');
      if (!target.startsWith('xl/')) target = `xl/${target}`;
      relTargets.set(id, target);
    });
  }

  const ordered = [];
  const wbBytes = entries.get('xl/workbook.xml');
  if (wbBytes) {
    const wbDoc = parser.parseFromString(dec.decode(wbBytes), 'application/xml');
    Array.from(wbDoc.getElementsByTagName('sheet')).forEach((sh) => {
      const name = sh.getAttribute('name') || '';
      const rId = sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || '';
      const path = relTargets.get(rId);
      if (path && entries.has(path)) {
        ordered.push({ name, path, bytes: entries.get(path) });
      }
    });
  }

  if (ordered.length === 0) {
    const fallbackKeys = Array.from(entries.keys())
      .filter((k) => k.startsWith('xl/worksheets/sheet') && k.endsWith('.xml'))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    for (const k of fallbackKeys) {
      ordered.push({ name: '', path: k, bytes: entries.get(k) });
    }
  }
  return ordered;
}

export async function parseXlsx(buffer) {
  const entries = await readZip(buffer);
  const dec = new TextDecoder('utf-8');
  const parser = new DOMParser();

  const sharedStrings = [];
  const ssBytes = entries.get('xl/sharedStrings.xml');
  if (ssBytes) {
    const ssDoc = parser.parseFromString(dec.decode(ssBytes), 'application/xml');
    ssDoc.querySelectorAll('si').forEach((si) => {
      const text = Array.from(si.querySelectorAll('t')).map((t) => t.textContent || '').join('');
      sharedStrings.push(text);
    });
  }

  const sheets = listWorkbookSheets(entries, parser, dec);
  if (sheets.length === 0) throw new Error('لم يتم العثور على ورقة بيانات داخل ملف الإكسيل.');

  let bestRows = null;
  let bestScore = -1;
  for (const sh of sheets) {
    const rows = parseWorksheetXml(sh.bytes, sharedStrings, parser, dec);
    if (rows.length < 2) continue;
    const headers = rows[0].map(normalizeSheetHeader);
    const headerHits = headers.filter((h) => SHEET_HEADER_SIGNALS.has(h)).length;
    const nameHit = /^(cosmetics|medicines|drugs|catalog|products)$/i.test(sh.name.trim()) ? 20 : 0;
    const score = headerHits * 10 + nameHit + (rows.length > 2 ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestRows = rows;
    }
  }

  const rawRows = bestRows || [];
  if (rawRows.length < 2) return [];
  const headers = rawRows[0].map((h) => String(h || '').trim());
  return rawRows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, i) => { if (h) obj[h] = r[i] != null ? String(r[i]) : ''; });
    return obj;
  });
}

export function parseCsv(text) {
  const rows = [];
  let row = [], cur = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cur += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cur);
        if (row.some((c) => c.trim() !== '')) rows.push(row);
        row = []; cur = '';
      } else cur += ch;
    }
  }
  row.push(cur);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.replace(/^\uFEFF/, '').trim());
  return rows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, i) => { if (h) obj[h] = r[i] ?? ''; });
    return obj;
  });
}

/**
 * Parse a JSON catalog file (array of objects or wrapper object with `drugs`/`cosmetics`/`items`/`variants`/`rows`/`data`/`medicines`/`products`).
 * @param {string} text
 * @returns {Record<string, any>[]}
 */
export function parseJsonRows(text) {
  const cleaned = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) throw new Error('ملف JSON فارغ.');
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('ملف JSON غير صالح أو تالف.');
  }
  let rows = null;
  if (Array.isArray(parsed)) {
    rows = parsed;
  } else if (parsed && typeof parsed === 'object') {
    for (const key of ['drugs', 'cosmetics', 'items', 'variants', 'rows', 'data', 'medicines', 'products']) {
      if (Array.isArray(parsed[key])) {
        rows = parsed[key];
        break;
      }
    }
  }
  if (!rows) {
    throw new Error('صيغة JSON يجب أن تحتوي على مصفوفة من الأصناف الدوائية.');
  }
  return rows.filter((x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x));
}
