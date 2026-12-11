// Optional browser E2E (needs `npm i playwright` outside the project and a server: `npm run serve` on port 8099 -> adjust URL).
import { chromium } from 'playwright';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push('PAGEERR ' + e.message));
p.on('dialog', (d) => { errs.push('DIALOG ' + d.message()); d.dismiss(); });
p.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text()); });
await p.addInitScript(() => { window.speechSynthesis?.cancel?.(); });
await p.goto('http://localhost:8099/index.html');
await p.waitForTimeout(1200);

// Section 1: Boot guard marked booted
console.log('bootGuard ok:', await p.evaluate(() => window.__PHARMTRAINER_BOOTED__ === true));

await p.evaluate(async () => { const r = await import('/src/data/repositories.js'); await r.loadSampleDataset(); });
await p.evaluate(async () => {
  const m = await import('/src/services/databaseService.js');
  for (const [n, a] of [['Lamictal', 'Lamotrigine'], ['Lamisil', 'Terbinafine']]) {
    await m.saveVariant({ brandName: n, strength: '25 mg', dosageForm: 'Tablet', activeIngredient: a, drugClassLabel: 'X' + a, indicationLabel: 'Y' + a });
  }
});

// Same image on two drugs (UNIQUE sha256 index in real IDB)
const imgRes = await p.evaluate(async () => {
  const m = await import('/src/services/databaseService.js');
  const db = await import('/src/data/db.js');
  const bin = await (await fetch('/assets/icon-192.png')).blob();
  const mk = () => new File([bin], 'same.png', { type: 'image/png' });
  const base = { strength: '9 mg', dosageForm: 'Tablet', category: 'drug' };
  const r1 = await m.saveVariant({ ...base, brandName: 'ImgOne', activeIngredient: 'Aaa', drugClassLabel: 'C1', indicationLabel: 'I1', refrigerated: true, imageFile: mk() });
  const r2 = await m.saveVariant({ ...base, brandName: 'ImgTwo', activeIngredient: 'Bbb', drugClassLabel: 'C2', indicationLabel: 'I2', imageFile: mk() });
  const r3 = await m.saveVariant({ ...base, brandName: 'ImgThree', activeIngredient: 'Ccc', drugClassLabel: 'C2', indicationLabel: 'I2', imageFile: new File([await (await fetch('/assets/icon-512.png')).blob()], 'o.png', { type: 'image/png' }) });
  return { r1: r1.ok || r1.error, r2: r2.ok || r2.error, r3: r3.ok || r3.error, images: (await db.getAll('images')).length };
});
console.log('same image twice:', JSON.stringify(imgRes));

// Section 2: Live search in Library keeps focus after every keystroke & filters case-insensitively
await p.evaluate(() => { location.hash = '#library'; });
await p.waitForTimeout(500);
await p.locator('#lib-search').click();
await p.keyboard.type('  famoTiDine ', { delay: 30 });
await p.waitForTimeout(200);
const searchCheck = await p.evaluate(() => ({
  activeId: document.activeElement?.id,
  rows: document.querySelectorAll('#lib-drug-list .drug-row').length,
  firstText: document.querySelector('#lib-drug-list .drug-name')?.textContent
}));
console.log('live search:', JSON.stringify(searchCheck));
await p.locator('#lib-search').fill('');
await p.locator('#lib-search').dispatchEvent('input');

// Section 3: Manual completion override (forceComplete) in Manage -> Queue
await p.evaluate(() => { location.hash = '#more'; });
await p.waitForTimeout(400);
await p.locator('[data-mtab="queue"]').click();
await p.waitForTimeout(400);
const qBefore = await p.locator('[data-force-complete]').count();
if (qBefore > 0) {
  await p.locator('[data-force-complete]').first().check();
  await p.waitForTimeout(400);
}
const qAfter = await p.locator('[data-force-complete]').count();
console.log('forceComplete queue:', qBefore, '->', qAfter);

// Section 7: 12 broad categories in Training Setup
await p.evaluate(() => { location.hash = '#training'; });
await p.waitForTimeout(500);
const broadCount = await p.locator('#tr-class option').count();
console.log('tr-class options (1 + 12 expected):', broadCount);

// Section 6 & Practice Modes E2E
async function runMode(mode) {
  await p.evaluate(() => { location.hash = '#training'; });
  await p.waitForTimeout(400);
  if (await p.locator('#btn-back-setup').count()) await p.click('#btn-back-setup');
  await p.waitForTimeout(250);
  await p.locator('[data-tr-exam="0"]').click();
  await p.waitForTimeout(150);
  await p.selectOption('#tr-mode', mode);
  await p.waitForTimeout(250);
  if (!(await p.locator('#btn-start-quiz').count())) return mode + ': not eligible';
  await p.selectOption('#tr-size', '10');
  await p.click('#btn-start-quiz');
  await p.waitForTimeout(350);
  let answered = 0, sideBySideSeen = 0, imgOnlySeen = 0, brandLeakedInImg = 0;
  for (let i = 0; i < 25; i++) {
    if (await p.locator('#btn-next-batch').count()) break;
    if (await p.locator('#btn-next-q').count()) { await p.click('#btn-next-q'); await p.waitForTimeout(150); continue; }
    if (await p.locator('.quiz-brand-media img').count()) sideBySideSeen++;
    if (await p.locator('.quiz-img-wrap img').count()) {
      imgOnlySeen++;
      const opts = await p.locator('[data-mcq-opt]').evaluateAll((els) => els.map((e) => e.getAttribute('data-mcq-opt')));
      if (opts.some((o) => ['ImgOne', 'ImgTwo', 'ImgThree'].includes(o || ''))) brandLeakedInImg++;
    }
    if (await p.locator('[data-mcq-opt]').count()) { await p.locator('[data-mcq-opt]').first().click(); answered++; }
    else if (await p.locator('#audio-input').count()) { await p.fill('#audio-input', 'zzz'); await p.locator('#audio-form button[type=submit]').click(); answered++; }
    else if (await p.locator('#recall-input').count()) { await p.fill('#recall-input', 'Catafalm'); await p.click('#btn-submit-recall'); answered++; }
    else { await p.waitForTimeout(200); }
    await p.waitForTimeout(180);
  }
  await p.waitForTimeout(250);
  const summary = await p.locator('#btn-next-batch').count();
  return `${mode}: answered ${answered}, sideBySide=${sideBySideSeen}, imgOnly=${imgOnlySeen}, brandLeaked=${brandLeakedInImg}, summary ${summary ? 'shown' : 'MISSING'}`;
}

for (const m of ['active_ingredient', 'drug_class', 'brand_to_indication', 'image', 'audio', 'indication_to_brand', 'lasa', 'refrigerated', 'weakness', 'mixed']) {
  console.log(await runMode(m));
}

// Section 5 & Section 2 Deep Link: Run Exam Mode -> auto-advances with NO feedback card -> opens Library detail sheet from summary
await p.evaluate(() => { location.hash = '#training'; });
await p.waitForTimeout(350);
if (await p.locator('#btn-back-setup').count()) await p.click('#btn-back-setup');
await p.waitForTimeout(200);
await p.locator('[data-tr-exam="1"]').click();
await p.waitForTimeout(150);
await p.selectOption('#tr-mode', 'drug_class');
await p.click('#btn-start-quiz');
await p.waitForTimeout(350);
let examClicks = 0, feedbackShownDuringExam = 0;
for (let i = 0; i < 15; i++) {
  if (await p.locator('#btn-next-batch').count()) break;
  if (await p.locator('#quiz-feedback-card').count()) feedbackShownDuringExam++;
  if (await p.locator('[data-mcq-opt]').count()) {
    await p.locator('[data-mcq-opt]').first().click();
    examClicks++;
    await p.waitForTimeout(180);
  }
}
const examSummaryShown = await p.locator('#btn-next-batch').count();
const openLibBtns = await p.locator('[data-open-lib]').count();
if (openLibBtns > 0) {
  await p.locator('[data-open-lib]').first().click();
  await p.waitForTimeout(500);
}
const sheetOpened = await p.locator('.sheet-panel #btn-detail-edit').count();
console.log(`exam mode: clicks=${examClicks}, feedbackDuringExam=${feedbackShownDuringExam}, summary=${examSummaryShown}, deepLinkSheet=${sheetOpened}`);
// Close detail sheet
await p.keyboard.press('Escape');
await p.evaluate(() => { document.querySelector('.sheet-backdrop')?.remove(); });

// Section 4: CSS overflow checks
const cssCheck = await p.evaluate(() => ({
  bodyOverflowX: getComputedStyle(document.body).overflowX
}));
console.log('css check:', JSON.stringify(cssCheck));

// AI key protection in real IDB
const ai = await p.evaluate(async () => {
  const a = await import('/src/services/ai/aiService.js');
  const db = await import('/src/data/db.js');
  await a.saveAiConfig({ apiKey: 'AIzaTEST' });
  const pr = await a.protectApiKey('pass-1234');
  const raw = (await db.getAll('aiConfig')).find((r) => r.key === 'apiKey').value;
  a.lockApiKey();
  const locked = (await a.getAiConfig()).locked;
  const bad = await a.unlockApiKey('wrong-pw');
  const good = await a.unlockApiKey('pass-1234');
  return { protectOk: pr.ok, rawPlain: raw, locked, bad: bad.ok, good: good.ok, key: (await a.getAiConfig()).apiKey };
});
console.log('ai protect:', JSON.stringify(ai));

// Backup merge/replace in real IDB with unique indexes
const bk = await p.evaluate(async () => {
  const m = await import('/src/services/backupService.js');
  const db = await import('/src/data/db.js');
  const r = await m.exportBackupZip();
  const f = new File([r.blob], 'b.zip');
  const c0 = { b: (await db.getAll('brands')).length, v: (await db.getAll('variants')).length, i: (await db.getAll('images')).length };
  const mg = await m.restoreBackupZip(await m.previewBackupZip(f), 'merge');
  const c1 = { b: (await db.getAll('brands')).length, v: (await db.getAll('variants')).length, i: (await db.getAll('images')).length };
  const rp = await m.restoreBackupZip(await m.previewBackupZip(f), 'replace');
  const c2 = { b: (await db.getAll('brands')).length, v: (await db.getAll('variants')).length, i: (await db.getAll('images')).length };
  return { c0, c1, c2, mergeOk: mg.ok, replaceOk: rp.ok };
});
console.log('backup:', JSON.stringify(bk));

console.log('errors:\n' + (errs.join('\n') || 'none'));
await p.goto('http://localhost:8099/tests/run.html');
await p.waitForTimeout(1500);
console.log(await p.innerText('#summary'), '|', (await p.locator('.fail').count()) + ' failed');
await b.close();
