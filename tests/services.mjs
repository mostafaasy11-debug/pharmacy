// Service-level tests: `node tests/services.mjs` (or `npm run test:services`).
// Runs on the in-memory store used automatically when `indexedDB` is undefined (Node).
// NOTE: memory mode does NOT enforce IndexedDB UNIQUE indexes — those are covered by the browser E2E checklist.
import { initDatabase, getAll, getOne, runAtomicBatch, clearStores } from '../src/data/db.js';
import { getDashboardSummary } from '../src/data/repositories.js';
import { writeZipStore } from '../src/data/zipCodec.js';
import { encryptSecret, decryptSecret } from '../src/data/secretBox.js';
import {
  saveVariant, softDeleteVariant, restoreVariant, permanentDeleteVariant, getEnrichedLibrary,
  renameTaxonomy, rekeyVariantsIfNeeded, getTrashItems, setVariantForceComplete,
  getLasaIndex, syncDrugsStoreIfNeeded, clearAllAppData,
  flagVariantImage, verifyVariantImage, replaceVariantImage, exportFlaggedImagesReport,
  toggleVariantBookmark, saveVariantNote
} from '../src/services/databaseService.js';
import { startTrainingBatch, recordAttempt, getActiveSession, abandonSession, getImageObjectUrl, revokeBlobUrl } from '../src/services/trainingService.js';
import { prepareImportFile, commitImportPlan, commitImagesZip, runHealthCheck, seedHostedCatalogsIfNeeded } from '../src/services/importService.js';
import { exportBackupZip, previewBackupZip, restoreBackupZip } from '../src/services/backupService.js';
import { exportProgressJson, previewProgressJson, restoreProgressJson } from '../src/services/progressBackupService.js';
import {
  getAiConfig, saveAiConfig, protectApiKey, unlockApiKey, lockApiKey, removeApiKeyProtection, clearAiApiKey,
  generateCosmeticsRoutine
} from '../src/services/ai/aiService.js';
import { getImageAuditStats, auditSingleImageWithAi, runBatchImageAudit } from '../src/services/ai/imageAuditorService.js';

async function wipe() {
  await clearStores();
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await wipe(); await fn(); passed++; console.log('PASS:', name); }
  catch (e) { failed++; console.error('FAIL:', name, '->', e.stack || e.message); }
}
function eq(a, b, msg = '') { if (a !== b) throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
function ok(c, msg = 'assertion failed') { if (!c) throw new Error(msg); }

const drug = (o = {}) => ({ brandName: 'Panadol', strength: '500 mg', dosageForm: 'Tablet', activeIngredient: 'Paracetamol',
  drugClassLabel: 'Analgesic', indicationLabel: 'Pain', ...o });

const init = await initDatabase();
eq(init.mode, 'memory', 'should run in memory mode');

await test('saveVariant: creates brand/class/indication and enriched item', async () => {
  const r = await saveVariant(drug());
  ok(r.ok, r.error);
  eq((await getAll('brands')).length, 1);
  eq((await getAll('drugClasses')).length, 1);
  const { items } = await getEnrichedLibrary();
  eq(items.length, 1);
  eq(items[0].brandName, 'Panadol');
  eq(items[0].drugClassLabel, 'Analgesic');
});

await test('saveVariant: duplicate (incl. "1 gm" vs "1 g") is rejected', async () => {
  ok((await saveVariant(drug({ strength: '1 g' }))).ok);
  const dup = await saveVariant(drug({ strength: '1 gm' }));
  ok(!dup.ok, 'duplicate must fail');
  eq((await getAll('variants')).length, 1);
});

await test('saveVariant: brand code conflicts are rejected', async () => {
  ok((await saveVariant(drug({ brandCode: 'A1' }))).ok);
  const r = await saveVariant(drug({ brandName: 'Other', brandCode: 'A1' }));
  ok(!r.ok);
  ok(!(await saveVariant(drug({ strength: '1 g', brandCode: 'B2' }))).ok, 'second code for same brand');
});

await test('saveVariant: blank brand rejected, edit keeps id and does not duplicate', async () => {
  ok(!(await saveVariant(drug({ brandName: '  ' }))).ok);
  const a = await saveVariant(drug());
  const b = await saveVariant(drug({ id: a.data.id, indicationLabel: 'Fever' }));
  ok(b.ok, b.error);
  eq(b.data.id, a.data.id);
  eq((await getAll('variants')).length, 1);
});

await test('saveVariant: same image uploaded twice is stored once (sha256 reuse)', async () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const f = () => new File([bytes], 'x.jpg', { type: 'image/jpeg' });
  const a = await saveVariant(drug({ imageFile: f() }));
  const b = await saveVariant(drug({ brandName: 'Adol', imageFile: f() }));
  ok(a.ok && b.ok, a.error || b.error);
  eq((await getAll('images')).length, 1);
  eq(a.data.imageId, b.data.imageId);
});

await test('soft delete → trash → restore, and restore conflict', async () => {
  const a = await saveVariant(drug());
  ok((await softDeleteVariant(a.data.id)).ok !== false);
  eq((await getEnrichedLibrary()).items.length, 0);
  eq((await getTrashItems()).length >= 1, true);
  await saveVariant(drug()); // same identity re-created while the old one sits in trash
  const r = await restoreVariant(a.data.id);
  ok(r && r.ok === false, 'restore must report a conflict');
  eq((await getEnrichedLibrary()).items.length, 1);
});

await test('permanentDeleteVariant removes the row', async () => {
  const a = await saveVariant(drug());
  await softDeleteVariant(a.data.id);
  await permanentDeleteVariant(a.data.id);
  eq((await getAll('variants')).length, 0);
});

await test('renameTaxonomy: success and duplicate error', async () => {
  await saveVariant(drug());
  await saveVariant(drug({ brandName: 'Other', drugClassLabel: 'NSAID' }));
  const [c1, c2] = await getAll('drugClasses');
  ok((await renameTaxonomy('drugClasses', c1.id, 'Pain killer')).ok);
  const dup = await renameTaxonomy('drugClasses', c2.id, 'pain killer');
  ok(!dup.ok);
});

await test('rekeyVariantsIfNeeded re-computes legacy dedupe keys', async () => {
  const a = await saveVariant(drug({ strength: '1 g' }));
  const v = (await getAll('variants'))[0];
  await runAtomicBatch(['variants'], [{ store: 'variants', op: 'put', value: { ...v, activeDedupeKey: 'legacy-key' } }]);
  await rekeyVariantsIfNeeded();
  const after = (await getAll('variants'))[0];
  ok(after.activeDedupeKey !== 'legacy-key', 'key should be recomputed');
  ok(!(await saveVariant(drug({ strength: '1 gm' }))).ok, 'dup detection works after rekey');
  eq(a.ok, true);
});

async function seedTen() {
  const names = ['Panadol', 'Adol', 'Brufen', 'Cataflam', 'Augmentin', 'Zithromax', 'Nexium', 'Losec', 'Concor', 'Lantus'];
  for (const [i, n] of names.entries()) {
    const r = await saveVariant(drug({ brandName: n, activeIngredient: `Ingredient${i}`, drugClassLabel: `Class${i % 3}`,
      indicationLabel: `Ind${i % 4}`, refrigerated: n === 'Lantus' }));
    ok(r.ok, r.error);
  }
}

await test('training: start → record attempts → completes; cards & attempts persisted', async () => {
  await seedTen();
  const res = await startTrainingBatch({ mode: 'mixed', count: 5, category: 'drug' });
  ok(res.ok, 'batch should start');
  let session = res.session;
  eq((await getActiveSession()).id, session.id);
  for (const q of session.questions) {
    const out = await recordAttempt(session, q, { correct: true, answerGiven: q.answer }, 3000);
    session = out.updatedSession;
  }
  eq(session.status, 'completed');
  eq(session.results.length, session.questions.length);
  eq((await getAll('attempts')).length, session.questions.length);
  ok((await getAll('cards')).length > 0);
  eq(await getActiveSession(), null);
});

await test('training: abandonSession closes an active session', async () => {
  await seedTen();
  const { session } = await startTrainingBatch({ mode: 'mixed', count: 3, category: 'drug' });
  await abandonSession(session);
  eq(await getActiveSession(), null);
});

await test('training: empty library yields ok:false', async () => {
  const r = await startTrainingBatch({ mode: 'mixed', count: 5, category: 'drug' });
  eq(r.ok, false);
});

const CSV = 'Brand Name,Strength,Dosage Form,Active Ingredient,Drug Class,Primary Indication,Refrigeration Required\n' +
  'Panadol,500 mg,Tablet,Paracetamol,Analgesic,Pain,No\n' +
  'Lantus,100 IU/mL,Pen,Insulin glargine,Insulin,Diabetes,Yes\n';

await test('import: CSV → commit → re-import skips duplicates', async () => {
  const file = new File([CSV], 'drugs.csv', { type: 'text/csv' });
  const p = await prepareImportFile(file, 'drug');
  ok(p.ok, p.error);
  const c = await commitImportPlan(p.plan, p.imageFiles);
  ok(c.ok !== false, 'commit');
  eq((await getAll('variants')).length, 2);
  eq((await getAll('variants')).filter((v) => v.refrigerated).length, 1);
  const p2 = await prepareImportFile(new File([CSV], 'again.csv'), 'drug');
  await commitImportPlan(p2.plan, p2.imageFiles);
  eq((await getAll('variants')).length, 2, 'no duplicates after re-import');
});

await test('import: ZIP with CSV works; unsupported extension is rejected', async () => {
  const blob = writeZipStore([{ name: 'data.csv', data: new TextEncoder().encode(CSV) }]);
  const p = await prepareImportFile(new File([blob], 'bundle.zip'), 'drug');
  ok(p.ok, p.error);
  await commitImportPlan(p.plan, p.imageFiles);
  eq((await getAll('variants')).length, 2);
  ok(!(await prepareImportFile(new File(['x'], 'a.txt'), 'drug')).ok);
});

await test('backup: export → preview → replace round-trip; API key excluded by default', async () => {
  await seedTen();
  await saveAiConfig({ enabled: true, apiKey: 'SECRET-KEY-123', model: 'm1' });
  const { blob, manifest } = await exportBackupZip();
  eq(manifest.includesApiKey, false);
  const file = new File([blob], 'b.zip');
  const text = new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()));
  ok(!text.includes('SECRET-KEY-123'), 'key must not leak into the backup');
  const parsed = await previewBackupZip(file);
  ok(parsed.ok, parsed.error);
  await softDeleteVariant((await getAll('variants'))[0].id);
  await permanentDeleteVariant((await getAll('variants'))[0].id);
  const r = await restoreBackupZip(parsed, 'replace');
  ok(r.ok);
  eq(r.brandsCount, 10);
  eq((await getAiConfig()).apiKey, 'SECRET-KEY-123', 'local key survives restore');
});

await test('backup: merge is idempotent (no duplicates) and imports new rows', async () => {
  await seedTen();
  const { blob } = await exportBackupZip();
  const parsed = await previewBackupZip(new File([blob], 'b.zip'));
  await saveVariant(drug({ brandName: 'LocalOnly', strength: '5 mg' }));
  const r = await restoreBackupZip(parsed, 'merge');
  ok(r.ok);
  eq((await getAll('brands')).length, 11);
  eq((await getAll('variants')).length, 11);
  await restoreBackupZip(parsed, 'merge');
  eq((await getAll('variants')).length, 11, 'second merge adds nothing');
});

await test('backup: corrupted ZIP and tampered checksum are refused', async () => {
  await seedTen();
  ok(!(await previewBackupZip(new File(['not a zip'], 'x.zip'))).ok);
  const { blob } = await exportBackupZip();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const needle = new TextEncoder().encode('Panadol');
  const i = bytes.findIndex((_, k) => needle.every((b, j) => bytes[k + j] === b));
  ok(i > 0, 'Panadol found in backup table');
  bytes[i] = bytes[i] ^ 0x01;
  const res = await previewBackupZip(new File([bytes], 'bad.zip'));
  ok(!res.ok, 'tampering must be detected');
});

await test('training: active_ingredient attaches imageId; image mode never asks brandName', async () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const f = new File([bytes], 'box.jpg', { type: 'image/jpeg' });
  await saveVariant(drug({ brandName: 'Panadol', activeIngredient: 'Paracetamol', indicationLabel: 'Pain', imageFile: f }));
  await saveVariant(drug({ brandName: 'Brufen', activeIngredient: 'Ibuprofen', indicationLabel: 'Inflammation' }));
  const ing = await startTrainingBatch({ mode: 'active_ingredient', batchSize: 5, category: 'drug' });
  ok(ing.ok);
  const pQ = ing.session.questions.find((q) => q.brandName === 'Panadol');
  ok(Boolean(pQ.imageId) && !pQ.imageOnly, 'Panadol question should carry imageId alongside brandName');
  await abandonSession(ing.session);

  const img = await startTrainingBatch({ mode: 'image', batchSize: 5, category: 'drug' });
  ok(img.ok);
  eq(img.session.questions.length, 1);
  eq(img.session.questions[0].imageOnly, true);
  ok(img.session.questions[0].answer !== 'Panadol', 'image mode must not ask for Brand Name');
});

await test('forceComplete + broadCategory + brandCode edit + examMode review metadata', async () => {
  const s = await saveVariant({ brandName: 'Streptoquin', dosageForm: 'Tablets', drugClassLabel: 'Antibiotic (Anti-diarrheal)', indicationLabel: 'Infectious diarrhea', brandCode: 'MED_100' });
  ok(s.ok, s.error);
  eq((await getDashboardSummary()).incompleteCount, 1); // missing strength & image
  await setVariantForceComplete(s.data.id, true);
  eq((await getDashboardSummary()).incompleteCount, 0); // forceComplete overrides missing fields!
  const { items } = await getEnrichedLibrary();
  eq(items[0].missing.length, 0);
  eq(items[0].broadCategory, 'Antibiotics & Anti-infectives');

  // Edit brandCode on existing brand succeeds
  const ed = await saveVariant({ id: s.data.id, brandName: 'Streptoquin', dosageForm: 'Tablets', drugClassLabel: 'Antibiotic (Anti-diarrheal)', indicationLabel: 'Infectious diarrhea', brandCode: 'MED_200', forceComplete: true });
  ok(ed.ok, ed.error);
  eq((await getEnrichedLibrary()).items[0].brandCode, 'MED_200');

  // Exam Mode stores variantId, prompt, and examMode flag for final review + deep link
  await saveVariant(drug({ brandName: 'Antodine', drugClassLabel: 'H2 Receptor Antagonist', indicationLabel: 'GERD' }));
  const ex = await startTrainingBatch({ mode: 'drug_class', batchSize: 5, category: 'drug', examMode: true });
  ok(ex.ok);
  eq(ex.session.examMode, true);
  const { updatedSession } = await recordAttempt(ex.session, ex.session.questions[0], { correct: false, answerGiven: 'WrongClass' }, 1200);
  ok(Boolean(updatedSession.results[0].variantId), 'variantId stored for deep link');
  ok(Boolean(updatedSession.results[0].prompt), 'prompt stored for exam review');
});

await test('secretBox: round-trip and wrong passphrase', async () => {
  const box = await encryptSecret('AIza-test', 'pass-123');
  eq(await decryptSecret(box, 'pass-123'), 'AIza-test');
  let threw = false;
  try { const r = await decryptSecret(box, 'wrong'); threw = !r; } catch { threw = true; }
  ok(threw, 'wrong passphrase must fail');
});

await test('aiService: protect → locked after lock → unlock → remove protection', async () => {
  await saveAiConfig({ enabled: true, apiKey: 'KEY-XYZ' });
  ok(!(await protectApiKey('abc')).ok, 'short passphrase rejected');
  ok((await protectApiKey('secret-pass')).ok);
  const rows = await getAll('aiConfig');
  eq(rows.find((r) => r.key === 'apiKey').value, '', 'plain key wiped from storage');
  ok(rows.some((r) => r.key === 'apiKeyEnc'));
  lockApiKey();
  let cfg = await getAiConfig();
  eq(cfg.locked, true); eq(cfg.apiKey, '');
  ok(!(await unlockApiKey('nope')).ok);
  ok((await unlockApiKey('secret-pass')).ok);
  cfg = await getAiConfig();
  eq(cfg.apiKey, 'KEY-XYZ'); eq(cfg.locked, false);
  ok((await removeApiKeyProtection()).ok !== false);
  lockApiKey();
  cfg = await getAiConfig();
  eq(cfg.apiKey, 'KEY-XYZ', 'plain key restored after removing protection');
  await clearAiApiKey();
  eq((await getAiConfig()).apiKey, '');
});

await test('Phase 1: drugs store stays synced with text-only records and lasaCache persists on ZIP import', async () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const s = await saveVariant(drug({ brandName: 'Concor 5mg', activeIngredient: 'Bisoprolol', imageFile: new File([bytes], 'box.jpg', { type: 'image/jpeg' }) }));
  ok(s.ok);
  let drugsRows = await getAll('drugs');
  eq(drugsRows.length, 1);
  eq(drugsRows[0].brandName, 'Concor 5mg');
  eq(drugsRows[0].displayBlob, undefined, 'drugs store must never contain Blobs');

  // Soft delete removes from drugs store, restore brings it back
  await softDeleteVariant(s.data.id);
  eq((await getAll('drugs')).length, 0);
  await restoreVariant(s.data.id);
  eq((await getAll('drugs')).length, 1);

  // Sync after clearing drugs reconstructs rows from variants
  await clearStores(['drugs']);
  eq((await getAll('drugs')).length, 0);
  await syncDrugsStoreIfNeeded();
  eq((await getAll('drugs')).length, 1);

  // ZIP import reports progress and writes lasaCache + filenameKey
  const csv = 'Brand Name,Active Ingredient,Drug Class,Primary Indication,Refrigeration Required,Image Filename\n' +
    'Controloc,Pantoprazole,PPI,GERD,No,ctrl.jpg\n' +
    'Celebrex,Celecoxib,NSAID,Pain,No,clbx.jpg\n' +
    'Celexa,Citalopram,SSRI,Depression,No,celx.jpg\n';
  const imgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6]);
  const zip = writeZipStore([
    { name: 'drugs.csv', data: new TextEncoder().encode(csv) },
    { name: 'ctrl.jpg', data: imgBytes }
  ]);
  const prep = await prepareImportFile(new File([zip], 'batch.zip'), 'drug');
  ok(prep.ok);
  const phases = [];
  await commitImportPlan(prep.plan, prep.imageFiles, new Set(), (p) => phases.push(p.phase));
  ok(phases.includes('images') && phases.includes('text') && phases.includes('lasa'), 'progress phases reported');
  eq((await getAll('drugs')).length, 4);
  const lasaRows = await getAll('lasaCache');
  eq(lasaRows.length, 1);
  ok(Boolean(lasaRows[0].pairsById), 'lasaCache populated after import');

  const cachedLasa = await getLasaIndex();
  eq(cachedLasa.revision, lasaRows[0].revision);
  const hc = await runHealthCheck();
  eq(hc.totalImages, 2);

  // filenameKey lookup fallback works for getImageObjectUrl
  const u = await getImageObjectUrl('', 'ctrl.jpg');
  ok(Boolean(u) && u.startsWith('blob:'));
  if (u) URL.revokeObjectURL(u);
});

await test('Phase 2: JSON import Replace All vs Merge, optional strength, standalone images.zip linking, and clearAllAppData', async () => {
  // 1) Seed an old drug with brandCode MED_001 and a preserved API key
  await saveVariant(drug({ brandName: 'LegacyDrug', brandCode: 'MED_001' }));
  await saveAiConfig({ enabled: true, apiKey: 'KEEP-MY-KEY' });

  // 2) JSON import in REPLACE mode reuses MED_001 cleanly and drops strength requirement
  const jsonPayload = JSON.stringify([
    { brandCode: 'MED_001', brandName: 'Tobradex', dosageForm: 'Eye Drops', activeIngredient: 'Tobramycin + Dexamethasone', broadCategory: 'Eye, Ear & Nasal Drops', imageFilename: 'MED_001.png' },
    { brandCode: 'MED_002', brandName: 'Betadine', activeIngredient: 'Povidone-iodine', drugClass: 'Topical Antiseptic', imageFilename: 'images/MED_002.jpg' }
  ]);
  const pRep = await prepareImportFile(new File([jsonPayload], 'drugs.json', { type: 'application/json' }), 'drug', 'replace');
  ok(pRep.ok && pRep.kind === 'catalog', 'JSON prepare in replace mode');
  eq(pRep.plan.conflicts.length, 0, 'replace mode avoids old brandCode conflict');
  await commitImportPlan(pRep.plan, pRep.imageFiles, new Set(), undefined, { mode: 'replace' });

  eq((await getAll('drugs')).length, 2, 'LegacyDrug wiped cleanly in replace mode');
  eq((await getDashboardSummary()).incompleteCount, 0, 'strengthless drugs with brand+ingredient+broadCategory are complete');
  eq((await getAiConfig()).apiKey, 'KEEP-MY-KEY', 'Replace All preserves user AI config');

  // 3) Upload standalone images.zip (both root and subfolder, plus __MACOSX junk) -> links to existing drugs
  const imgA = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const imgB = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 6]);
  const imgsZip = writeZipStore([
    { name: 'med_001.png', data: imgA },
    { name: 'images/MED_002.jpg', data: imgB },
    { name: '__MACOSX/._med_001.png', data: new Uint8Array([0, 1, 2]) }
  ]);
  const prepImgs = await prepareImportFile(new File([imgsZip], 'images.zip'), 'drug', 'merge');
  ok(prepImgs.ok && prepImgs.kind === 'images_only', 'standalone images.zip detected');
  eq(prepImgs.plan.totalImages, 2, 'hidden __MACOSX entries ignored');
  eq(prepImgs.plan.matchedVariants, 2, 'matched both variants');
  const resImgs = await commitImagesZip(prepImgs.imageFiles);
  eq(resImgs.enriched, 2, 'both drugs linked with imageId');
  const { items } = await getEnrichedLibrary();
  ok(items.every((it) => Boolean(it.imageId)), 'every drug has imageId after images.zip');

  // 4) JSON Merge update enriches existing drug without overwriting everything
  const mergeJson = JSON.stringify({
    drugs: [
      { brandName: 'Tobradex', dosageForm: 'Eye Drops', indicationLabel: 'Ocular bacterial inflammation' },
      { brandName: 'Zyrtec', activeIngredient: 'Cetirizine', drugClass: 'Antihistamine' }
    ]
  });
  const pMerge = await prepareImportFile(new File([mergeJson], 'update.json', { type: 'application/json' }), 'drug', 'merge');
  ok(pMerge.ok);
  await commitImportPlan(pMerge.plan, pMerge.imageFiles, new Set(), undefined, { mode: 'merge' });
  eq((await getAll('drugs')).length, 3, 'merge added Zyrtec and enriched Tobradex');
  eq((await getEnrichedLibrary()).items.find((i) => i.brandName === 'Tobradex')?.indicationLabel, 'Ocular bacterial inflammation');

  // 5) Clear Data factory reset wipes everything to 0
  await clearAllAppData();
  eq((await getAll('drugs')).length, 0);
  eq((await getAll('variants')).length, 0);
  eq((await getAll('brands')).length, 0);
  eq((await getAll('images')).length, 0);
  eq((await getAll('lasaCache')).length, 0);
  eq((await getAll('aiConfig')).length, 0);
});

await test('Phase 3: flagVariantImage, verifyVariantImage, replaceVariantImage shared-hash safety, and exportFlaggedImagesReport', async () => {
  const sharedBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]);
  const sharedFile1 = new File([sharedBytes], 'shared.jpg', { type: 'image/jpeg' });
  const sharedFile2 = new File([sharedBytes], 'shared.jpg', { type: 'image/jpeg' });

  const r1 = await saveVariant(drug({ brandName: 'DrugOne', imageFile: sharedFile1 }));
  const r2 = await saveVariant(drug({ brandName: 'DrugTwo', imageFile: sharedFile2 }));
  ok(r1.ok && r2.ok);
  const sharedImgId = r1.data.imageId;
  eq(r2.data.imageId, sharedImgId, 'deduped SHA-256 shares one imageId');

  // Flag DrugOne
  const flg = await flagVariantImage(r1.data.id, 'Wrong pack strength');
  ok(flg.ok);
  eq((await getImageAuditStats()).flaggedCount, 1);

  const jsonRep = await exportFlaggedImagesReport('json');
  eq(jsonRep.count, 1);
  ok(jsonRep.content.includes('DrugOne') && jsonRep.content.includes('Wrong pack strength') && jsonRep.content.includes('tbm=isch'));
  const txtRep = await exportFlaggedImagesReport('txt');
  eq(txtRep.count, 1);
  ok(txtRep.content.includes('DrugOne') && txtRep.content.includes('Google Images'));

  // Replace DrugOne with new bytes -> must NOT delete sharedImgId because DrugTwo still uses it
  const rep1 = await replaceVariantImage(r1.data.id, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 8]), 'fixed.png');
  ok(rep1.ok && rep1.imageId !== sharedImgId);
  ok(Boolean(await getOne('images', sharedImgId)), 'shared image kept while referenced by DrugTwo');
  const v1 = (await getEnrichedLibrary()).items.find((x) => x.id === r1.data.id);
  eq(v1?.imageStatus, 'verified');
  eq(v1?.aiImageStatus, 'unchecked');

  // Replace DrugTwo as well -> sharedImgId now has 0 references and is safely cleaned up
  const rep2 = await replaceVariantImage(r2.data.id, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 9]), 'two-fixed.jpg');
  ok(rep2.ok);
  eq(await getOne('images', sharedImgId), undefined, 'orphan shared image deleted once unreferenced');

  // Flag then manually verify
  await flagVariantImage(r2.data.id, 'Test flag');
  await verifyVariantImage(r2.data.id);
  const v2 = (await getEnrichedLibrary()).items.find((x) => x.id === r2.data.id);
  eq(v2?.imageStatus, 'verified');
});

await test('Phase 3: AI Image Auditor caches results, handles 429 exponential backoff, and pauses safely', async () => {
  await saveAiConfig({ enabled: true, apiKey: 'TEST-KEY', model: 'gemini-2.5-flash' });
  const a = await saveVariant(drug({ brandName: 'ImgAlpha', imageFile: new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 11])], 'a.jpg', { type: 'image/jpeg' }) }));
  const b = await saveVariant(drug({ brandName: 'ImgBeta', imageFile: new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 22])], 'b.jpg', { type: 'image/jpeg' }) }));
  const c = await saveVariant(drug({ brandName: 'ImgGamma', imageFile: new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 33])], 'c.jpg', { type: 'image/jpeg' }) }));
  const d = await saveVariant(drug({ brandName: 'ImgDelta', imageFile: new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 44])], 'd.jpg', { type: 'image/jpeg' }) }));

  let fetchCalls = 0;
  let betaAttempts = 0;
  let force429 = false;
  const origFetch = globalThis.fetch;

  globalThis.fetch = async () => {
    fetchCalls++;
    if (force429) {
      return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429, headers: { 'Content-Type': 'application/json' } });
    }
    if (fetchCalls === 1) {
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ match: true, confidence: 0.94, detectedText: 'ImgAlpha', reason: 'تطابق تام' }) }] } }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (betaAttempts === 0) {
      betaAttempts++;
      return new Response(JSON.stringify({ error: { message: 'Rate limit' } }), { status: 429, headers: { 'Content-Type': 'application/json' } });
    }
    if (betaAttempts === 1) {
      betaAttempts++;
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ match: false, confidence: 0.2, detectedText: 'Other', reason: 'صورة دواء آخر' }) }] } }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ match: true, confidence: 0.85, detectedText: 'Match', reason: 'مطابقة' }) }] } }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    // 1. Single audit + cache check
    const single1 = await auditSingleImageWithAi(a.data.id);
    ok(single1.ok && !single1.cached && single1.aiImageStatus === 'verified');
    eq(fetchCalls, 1);

    const singleCached = await auditSingleImageWithAi(a.data.id);
    ok(singleCached.ok && singleCached.cached === true && singleCached.aiImageStatus === 'verified');
    eq(fetchCalls, 1, 'second call reuses cached DB status without network call');

    // 2. Batch audit handles 429 retry on ImgBeta cleanly and audits ImgGamma & ImgDelta
    const batch1 = await runBatchImageAudit({ batchSize: 25, delayMs: 2, baseBackoffMs: 5, maxRetriesOn429: 2 });
    ok(batch1.ok && batch1.processed === 3 && batch1.verified === 2 && batch1.suspect === 1);
    eq(betaAttempts, 2, '429 backoff retried ImgBeta once');

    const { items } = await getEnrichedLibrary();
    eq(items.find((x) => x.id === b.data.id)?.aiImageStatus, 'suspect');
    eq(items.find((x) => x.id === b.data.id)?.aiReason, 'صورة دواء آخر');
    eq((await getImageAuditStats()).uncheckedCount, 0);

    // 3. Re-running batch audit when unchecked === 0 triggers zero fetches
    const prevCalls = fetchCalls;
    const batch2 = await runBatchImageAudit({ batchSize: 25, delayMs: 2 });
    ok(batch2.ok && batch2.empty === true);
    eq(fetchCalls, prevCalls, 'no duplicate AI calls when all images are already audited');

    // 4. Persistent 429 pauses batch safely without hanging
    const e = await saveVariant(drug({ brandName: 'ImgEpsilon', imageFile: new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 55])], 'e.jpg', { type: 'image/jpeg' }) }));
    force429 = true;
    const pausedRes = await runBatchImageAudit({ batchSize: 25, delayMs: 2, baseBackoffMs: 5, maxRetriesOn429: 1 });
    eq(pausedRes.ok, false);
    eq(pausedRes.rateLimited, true);
    eq(pausedRes.pausedSafely, true);
    eq((await getEnrichedLibrary()).items.find((x) => x.id === e.data.id)?.aiImageStatus, 'unchecked');
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test('Phase 5: bookmark toggle, personal note save, and drugs store sync work atomically', async () => {
  const s = await saveVariant(drug({ brandName: 'Concor 5', activeIngredient: 'Bisoprolol', notes: 'Initial dose note', bookmarked: false }));
  ok(s.ok, s.error);
  const b1 = await toggleVariantBookmark(s.data.id);
  ok(b1.ok && b1.bookmarked === true);
  const n1 = await saveVariantNote(s.data.id, 'Take every morning at 8am');
  ok(n1.ok && n1.notes === 'Take every morning at 8am');

  const { items } = await getEnrichedLibrary();
  eq(items[0].bookmarked, true);
  eq(items[0].notes, 'Take every morning at 8am');

  await clearStores(['drugs']);
  await syncDrugsStoreIfNeeded();
  const drugsRows = await getAll('drugs');
  eq(drugsRows.length, 1);
  eq(drugsRows[0].bookmarked, true);
  eq(drugsRows[0].notes, 'Take every morning at 8am');
  eq((await getDashboardSummary()).bookmarksCount, 1);
});

await test('Phase 5: wrong attempt populates Mistakes Bank and 2 consecutive right answers auto-delete it', async () => {
  const d1 = await saveVariant(drug({ brandName: 'Actifast', activeIngredient: 'Diclofenac potassium', drugClassLabel: 'NSAID', indicationLabel: 'Pain' }));
  const d2 = await saveVariant(drug({ brandName: 'Amoxil', activeIngredient: 'Amoxicillin', drugClassLabel: 'Penicillin', indicationLabel: 'Infection' }));
  ok(d1.ok && d2.ok);

  const b1 = await startTrainingBatch({ mode: 'flashcards', category: 'drug', batchSize: 10 });
  ok(b1.ok && b1.session.questions.length === 2);
  const targetQ = b1.session.questions.find((q) => q.variantId === d1.data.id);
  ok(targetQ, 'flashcard created');

  // Wrong answer adds to mistakes bank
  const rWrong = await recordAttempt(b1.session, targetQ, { correct: false, answerGiven: 'flashcard_needs_review' }, 1000);
  eq(rWrong.mistakeAction.action, 'put');
  eq((await getAll('mistakes')).length, 1);
  eq((await getDashboardSummary()).mistakesCount, 1);
  await abandonSession(b1.session);

  // Mistakes review mode picks d1; 1st right keeps it with consecutiveCorrect=1; 2nd consecutive right removes it
  const m1 = await startTrainingBatch({ mode: 'mistakes', category: 'drug', batchSize: 5 });
  ok(m1.ok && m1.session.questions.length === 1 && m1.session.questions[0].variantId === d1.data.id);
  const rOk1 = await recordAttempt(m1.session, m1.session.questions[0], { correct: true, answerGiven: m1.session.questions[0].answer }, 900);
  eq(rOk1.mistakeAction.action, 'put');
  eq((await getAll('mistakes'))[0].consecutiveCorrect, 1);

  const m2 = await startTrainingBatch({ mode: 'mistakes', category: 'drug', batchSize: 5 });
  ok(m2.ok && m2.session.questions.length === 1);
  const rOk2 = await recordAttempt(m2.session, m2.session.questions[0], { correct: true, answerGiven: m2.session.questions[0].answer }, 900);
  eq(rOk2.mistakeAction.action, 'delete');
  eq((await getAll('mistakes')).length, 0);
  eq((await getDashboardSummary()).mistakesCount, 0);
});

await test('Phase 5: lightweight progress JSON export -> clearAllAppData -> fresh catalog -> restoreProgressJson recovers all progress', async () => {
  const d1 = await saveVariant(drug({ brandName: 'Cataflam', strength: '50 mg', dosageForm: 'Tablet', activeIngredient: 'Diclofenac', drugClassLabel: 'NSAID', indicationLabel: 'Pain' }));
  const d2 = await saveVariant(drug({ brandName: 'Augmentin', strength: '1 g', dosageForm: 'Tablet', activeIngredient: 'Amoxicillin/Clavulanate', drugClassLabel: 'Penicillin', indicationLabel: 'Infection' }));
  ok(d1.ok && d2.ok);
  await toggleVariantBookmark(d1.data.id, true);
  await saveVariantNote(d1.data.id, 'Dispense after food');
  await flagVariantImage(d1.data.id, 'Blurry package box');

  const ses = await startTrainingBatch({ mode: 'flashcards', category: 'drug', batchSize: 5 });
  const q1 = ses.session.questions.find((q) => q.variantId === d1.data.id);
  await recordAttempt(ses.session, q1, { correct: false, answerGiven: 'flashcard_needs_review' }, 1100);
  await abandonSession(ses.session);

  const exp = await exportProgressJson();
  ok(exp.ok && exp.json.includes('Dispense after food'));
  const prev = await previewProgressJson(exp.json);
  ok(prev.ok && prev.counts.itemAnnotations === 1 && prev.counts.mistakes === 1 && prev.counts.attempts === 1);

  await clearAllAppData();
  eq((await getEnrichedLibrary()).items.length, 0);

  // Re-import / re-add catalog cleanly with brand-new UUIDs
  const fresh1 = await saveVariant(drug({ brandName: 'Cataflam', strength: '50 mg', dosageForm: 'Tablet', activeIngredient: 'Diclofenac', drugClassLabel: 'NSAID', indicationLabel: 'Pain' }));
  const fresh2 = await saveVariant(drug({ brandName: 'Augmentin', strength: '1 g', dosageForm: 'Tablet', activeIngredient: 'Amoxicillin/Clavulanate', drugClassLabel: 'Penicillin', indicationLabel: 'Infection' }));
  ok(fresh1.data.id !== d1.data.id && fresh2.ok);

  const rst = await restoreProgressJson(prev.payload, 'merge');
  ok(rst.ok);
  eq(rst.summary.restoredBookmarks, 1);
  eq(rst.summary.restoredNotes, 1);
  eq(rst.summary.restoredMistakes, 1);

  const afterItems = (await getEnrichedLibrary()).items;
  const restoredCataflam = afterItems.find((x) => x.id === fresh1.data.id);
  eq(restoredCataflam.bookmarked, true);
  eq(restoredCataflam.notes, 'Dispense after food');
  eq(restoredCataflam.imageStatus, 'flagged');
  eq(restoredCataflam.flagReason, 'Blurry package box');
  eq((await getAll('mistakes'))[0].variantId, fresh1.data.id);
  eq((await getAll('attempts')).length, 1);
});

await test('Cosmetics DB: 14-column import keeps Hayah/Vacation products distinct, syncs drugs store, and filters training strictly by cosmeticBrand', async () => {
  const { getCosmeticBrandCounts } = await import('../src/domain/search.js');
  const csv = [
    'Product ID,Brand,Sub-Line,Product Name,Size / Pack,Dosage Form,Category,Target Skin / Hair Type,Key Active Ingredients,Primary Indication / Use,Pharmacist Counseling Tip,Image Filename,Manufacturer / Origin,Batch',
    'COS_001,Hayah,Sebaclar,Sebaclar Wash,200 ml,Gel Cleanser,Skin Care,Oily Acne Skin,Salicylic Acid 2%,Acne cleanser,Massage 30 seconds before rinse,COS_001.jpg,Egypt,B1',
    'COS_002,Hayah,Melatex,Melatex Cream,50 ml,Cream,Skin Care,Hyperpigmented Skin,Alpha Arbutin,Lightening dark spots,Always apply SPF in daytime,COS_002.jpg,Egypt,B1',
    'COS_003,Hayah,Clary,Clary Mist,150 ml,Spray,Hair Care,Weak Hair,Procapil + Biotin,Hair growth support,Spray twice daily on scalp,COS_003.jpg,Egypt,B1',
    'COS_004,Vacation,Classic,Vacation Classic SPF 50,150 ml,Lotion,Sun Protection,All Skin Types,Avobenzone + Octocrylene,Broad-spectrum UV protection,Reapply every 2 hours,COS_004.jpg,USA,B2',
    'COS_005,Vacation,Super Spritz,Vacation Face Mist SPF 50,100 ml,Mist,Sun Protection,Sensitive Skin,Zinc Oxide + Vitamin E,Reapply SPF over makeup,Close eyes while misting,COS_005.jpg,USA,B2',
    'COS_006,Vichy,Mineral 89,Mineral 89 Serum,50 ml,Serum,Skin Care,All Skin Types,Hyaluronic Acid 89%,Hydrating booster,Apply on damp skin,COS_006.jpg,France,B3'
  ].join('\n');

  const file = new File([csv], 'PharmTrainer_Cosmetics_DB_v3.csv', { type: 'text/csv' });
  const prep = await prepareImportFile(file, 'drug', 'replace');
  ok(prep.ok, prep.error);
  eq(prep.plan.newVariants.length, 6);
  const res = await commitImportPlan(prep.plan, prep.imageFiles);
  ok(res.ok);
  eq(res.added, 6);

  const { items } = await getEnrichedLibrary();
  eq(items.length, 6);
  eq(items.every((it) => it.category === 'cosmetic'), true);

  const brandCounts = getCosmeticBrandCounts(items);
  eq(brandCounts.find((b) => b.brand === 'Hayah')?.count, 3);
  eq(brandCounts.find((b) => b.brand === 'Vacation')?.count, 2);
  eq(brandCounts.find((b) => b.brand === 'Vichy')?.count, 1);

  const drugsStoreRows = await getAll('drugs');
  eq(drugsStoreRows.length, 6);
  const vSample = drugsStoreRows.find((d) => d.brandCode === 'COS_004');
  ok(vSample);
  eq(vSample.cosmeticBrand, 'Vacation');
  eq(vSample.subLine, 'Classic');
  eq(vSample.counselingTip, 'Reapply every 2 hours');

  // Start brand-filtered Cosmetics quiz for Vacation ONLY
  const vacQuiz = await startTrainingBatch({
    mode: 'active_ingredient',
    category: 'cosmetic',
    cosmeticBrand: 'Vacation',
    batchSize: 10,
    lang: 'en'
  });
  ok(vacQuiz.ok);
  eq(vacQuiz.session.cosmeticBrand, 'Vacation');
  eq(vacQuiz.session.questions.length, 2);
  for (const q of vacQuiz.session.questions) {
    eq(q.cosmeticBrand, 'Vacation');
    eq(q.options.length, 4);
    eq(new Set(q.options).size, 4);
    ok(Boolean(q.counselingTip));
  }
  await abandonSession(vacQuiz.session);

  // Edit a cosmetic item via saveVariant and verify fields remain intact
  const vac1 = items.find((it) => it.brandCode === 'COS_004');
  const edited = await saveVariant({
    id: vac1.id,
    category: 'cosmetic',
    brandName: vac1.brandName,
    brandCode: vac1.brandCode,
    cosmeticBrand: vac1.cosmeticBrand,
    subLine: vac1.subLine,
    strength: vac1.strength,
    dosageForm: vac1.dosageForm,
    activeIngredient: vac1.activeIngredient,
    broadCategory: vac1.broadCategory,
    drugClassLabel: vac1.targetType,
    targetType: vac1.targetType,
    indicationLabel: vac1.indicationLabel,
    counselingTip: 'Reapply every 2 hours after swimming',
    manufacturer: vac1.manufacturer,
    batch: vac1.batch
  });
  ok(edited.ok, edited.error);
  const after = (await getEnrichedLibrary()).items.find((x) => x.id === vac1.id);
  eq(after.cosmeticBrand, 'Vacation');
  eq(after.counselingTip, 'Reapply every 2 hours after swimming');
});

await test('Hosted images: getImageObjectUrl prioritizes IndexedDB, falls back to static paths, and revokeBlobUrl ignores static URLs', async () => {
  eq(await getImageObjectUrl('', 'Panadol_Extra.webp', 'drug'), './images/medicines/Panadol_Extra.webp');
  eq(await getImageObjectUrl('', 'folder\\Hayah_Cream.webp', 'cosmetic'), './images/cosmetics/Hayah_Cream.webp');
  eq(await getImageObjectUrl('', '', 'cosmetic'), null);

  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 10, 20, 30, 40]);
  const s = await saveVariant(drug({
    brandName: 'Panadol Extra',
    imageFilename: 'Panadol_Extra.webp',
    imageFile: new File([jpegBytes], 'Panadol_Extra.webp', { type: 'image/jpeg' })
  }));
  ok(s.ok, s.error);
  const resolved = await getImageObjectUrl(s.data.imageId, s.data.imageFilename, 'drug');
  ok(typeof resolved === 'string' && resolved.startsWith('blob:'), 'IndexedDB image must win as blob: URL');
  revokeBlobUrl('./images/medicines/Panadol_Extra.webp');
  revokeBlobUrl(resolved);
});

await test('Hosted catalogs: seedHostedCatalogsIfNeeded handles 404, merges medicines + cosmetics with exact filename casing, skips unchanged, and syncs on force', async () => {
  const fetch404 = async () => new Response('Not found', { status: 404 });
  const r404 = await seedHostedCatalogsIfNeeded({ fetchFn: fetch404 });
  ok(r404.ok && r404.seeded === false && r404.added === 0 && r404.enriched === 0);
  eq((await getEnrichedLibrary()).items.length, 0);

  let medicinesPayload = [
    {
      Brand: 'Concor',
      Strength: '5 mg',
      'Dosage Form': 'Tablets',
      'Active Ingredient': 'Bisoprolol',
      'Drug Class': 'Beta Blocker',
      Indication: 'Hypertension',
      'Image Filename': 'Concor_5.webp',
      Batch: 'B1'
    }
  ];
  let cosmeticsPayload = [
    {
      'Product ID': 'COS_101',
      Brand: 'Vacation',
      'Sub-Line': 'Classic',
      'Product Name': 'Vacation Classic Lotion',
      'Size / Pack': '89 ml',
      'Dosage Form': 'Lotion',
      Category: 'Sun Protection',
      'Target Skin / Hair Type': 'All Skin Types',
      'Key Active Ingredients': 'Avobenzone',
      'Primary Indication / Use': 'Sunscreen',
      'Pharmacist Counseling Tip': 'Reapply every 2h',
      'Image Filename': 'Vacation_Lotion_Hero.webp',
      'Manufacturer / Origin': 'USA',
      Batch: 'C1'
    }
  ];
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('medicines.json')) {
      return new Response(JSON.stringify(medicinesPayload), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('cosmetics.json')) {
      return new Response(JSON.stringify(cosmeticsPayload), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not found', { status: 404 });
  };

  const r1 = await seedHostedCatalogsIfNeeded({ fetchFn: mockFetch });
  ok(r1.ok && r1.seeded === true && r1.added === 2);
  let { items } = await getEnrichedLibrary();
  eq(items.length, 2);
  const med = items.find((i) => i.brandName === 'Concor');
  const cos = items.find((i) => i.brandName === 'Vacation Classic Lotion');
  ok(med && med.category === 'drug' && med.imageFilename === 'Concor_5.webp');
  ok(cos && cos.category === 'cosmetic' && cos.cosmeticBrand === 'Vacation' && cos.imageFilename === 'Vacation_Lotion_Hero.webp');

  const r2 = await seedHostedCatalogsIfNeeded({ fetchFn: mockFetch });
  ok(r2.ok && r2.seeded === false && r2.added === 0);

  cosmeticsPayload = [
    ...cosmeticsPayload,
    {
      'Product ID': 'COS_102',
      Brand: 'Clary',
      'Sub-Line': 'Repair',
      'Product Name': 'Clary Shampoo',
      'Size / Pack': '300 ml',
      'Dosage Form': 'Shampoo',
      Category: 'Hair Care',
      'Target Skin / Hair Type': 'Damaged Hair',
      'Key Active Ingredients': 'Keratin',
      'Primary Indication / Use': 'Anti-breakage',
      'Pharmacist Counseling Tip': 'Massage gently',
      'Image Filename': 'Clary_Shampoo.webp',
      'Manufacturer / Origin': 'Egypt',
      Batch: 'C2'
    }
  ];
  const rForce = await seedHostedCatalogsIfNeeded({ force: true, fetchFn: mockFetch });
  ok(rForce.ok && rForce.seeded === true && rForce.added === 1);
  items = (await getEnrichedLibrary()).items;
  eq(items.length, 3);
});

await test('Hosted images: auditSingleImageWithAi fetches static ./images/medicines/ image when not in IndexedDB', async () => {
  await saveAiConfig({ enabled: true, apiKey: 'AIza-static-test', model: 'gemini-2.5-flash' });
  const seedRes = await seedHostedCatalogsIfNeeded({
    fetchFn: async (url) => {
      if (String(url).includes('medicines.json')) {
        return new Response(JSON.stringify([{
          Brand: 'Augmentin',
          Strength: '1 g',
          'Dosage Form': 'Tablets',
          'Active Ingredient': 'Amoxicillin/Clavulanate',
          'Drug Class': 'Antibiotic',
          Indication: 'Infection',
          'Image Filename': 'Augmentin_1g.webp'
        }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('Not found', { status: 404 });
    }
  });
  ok(seedRes.ok && seedRes.added === 1);
  const item = (await getEnrichedLibrary()).items.find((x) => x.brandName === 'Augmentin');
  ok(item && item.imageFilename === 'Augmentin_1g.webp');
  eq(Boolean(item.imageId), false, 'no IndexedDB imageId for static-only item');

  const requestedUrls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    requestedUrls.push(u);
    if (u.endsWith('/images/medicines/Augmentin_1g.webp') || u === './images/medicines/Augmentin_1g.webp') {
      return new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]), {
        status: 200,
        headers: { 'Content-Type': 'image/webp' }
      });
    }
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ match: true, confidence: 0.96, detectedText: 'Augmentin 1g', reason: 'تطابق تام' }) }] } }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const res = await auditSingleImageWithAi(item.id);
    ok(res.ok, res.error);
    eq(res.aiImageStatus, 'verified');
    ok(requestedUrls.some((u) => u.includes('./images/medicines/Augmentin_1g.webp')), 'must fetch static image URL');
    ok(requestedUrls.some((u) => u.includes('generativelanguage.googleapis.com')), 'must call Gemini Vision API');
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test('Cosmetics Routine AI: generateCosmeticsRoutine handles disabled/empty DB and strictly filters hallucinated Gemini items', async () => {
  // 1. Disabled AI returns clean localized error
  const rDisabled = await generateCosmeticsRoutine({ profile: 'oily_combo', scope: 'full_routine', lang: 'en' });
  eq(rDisabled.ok, false);
  ok(rDisabled.error.includes('disabled'));

  // 2. Enabled with key but zero cosmetics returns clear error
  await saveAiConfig({ enabled: true, apiKey: 'AIza-routine-test', model: 'gemini-2.5-flash' });
  const rEmpty = await generateCosmeticsRoutine({ profile: 'oily_combo', scope: 'full_routine', lang: 'ar' });
  eq(rEmpty.ok, false);
  ok(rEmpty.error.includes('كوزمتكس') || rEmpty.error.includes('تجميل'));

  // 3. Seed cosmetics via CSV import
  const csv = [
    'Product ID,Brand,Sub-Line,Product Name,Size / Pack,Dosage Form,Category,Target Skin / Hair Type,Key Active Ingredients,Primary Indication / Use,Pharmacist Counseling Tip,Image Filename,Manufacturer / Origin,Batch',
    'COS_R1,Hayah,Sebaclar,Sebaclar Foaming Wash,200 ml,Gel Cleanser,Skin Care,Oily Acne Skin,Salicylic Acid 2%,Acne cleanser,Massage gently for 30s,COS_R1.webp,Egypt,B1',
    'COS_R2,Hayah,Sebaclar,Sebaclar Hydra Cream,40 ml,Cream,Skin Care,Acne-Prone Skin,Ceramides + Panthenol,Soothing acne moisturizer,Apply twice daily,COS_R2.webp,Egypt,B1',
    'COS_R3,Vacation,Classic,Vacation Classic Lotion SPF 50,89 ml,Sunscreen Lotion,Sun Protection,All Skin Types,Avobenzone,Broad spectrum UV protection,Reapply every 2h,COS_R3.webp,USA,B2'
  ].join('\n');
  const prep = await prepareImportFile(new File([csv], 'cosmetics_routine.csv', { type: 'text/csv' }), 'cosmetic', 'replace');
  ok(prep.ok, prep.error);
  await commitImportPlan(prep.plan, prep.imageFiles);
  const { items } = await getEnrichedLibrary();
  const wash = items.find((i) => i.brandCode === 'COS_R1');
  const spf = items.find((i) => i.brandCode === 'COS_R3');
  ok(wash && spf);

  const origFetch = globalThis.fetch;
  let capturedBody = null;
  globalThis.fetch = async (url, init) => {
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              title: 'Acne & Sun Protection Routine',
              summary: 'Grounded plan from your catalog.',
              sections: [{
                heading: 'Morning Routine (AM)',
                items: [
                  { id: wash.id, brandName: wash.brandName, step: 'Cleanser', why: 'Salicylic acid unclogs pores.', tip: 'Rinse gently.' },
                  { id: 'hallucinated_id', brandName: 'CeraVe Fake External Wash', step: 'Extra', why: 'Not in DB', tip: 'Must be removed' },
                  { id: spf.id, brandName: spf.brandName, step: 'Sunscreen', why: 'Protects skin from UV.', tip: 'Reapply every 2 hours.' }
                ]
              }],
              generalNote: 'Avoid harsh scrubs.'
            })
          }]
        }
      }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const res = await generateCosmeticsRoutine({
      profile: 'acne_prone',
      scope: 'full_routine',
      cosmeticBrand: '',
      notes: 'fragrance-free',
      lang: 'en'
    });
    ok(res.ok, res.error);
    eq(capturedBody?.generationConfig?.responseMimeType, 'application/json');
    eq(res.matchedCount, 2);
    eq(res.rejectedCount, 1);
    eq(res.routine.sections.length, 1);
    eq(res.routine.sections[0].items.length, 2);
    eq(res.routine.sections[0].items[0].id, wash.id);
    eq(res.routine.sections[0].items[1].id, spf.id);
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test('Quiz modes: generic_equivalents & therapeutic_alternatives start sessions, record attempts, and persist facets cleanly', async () => {
  await saveVariant(drug({ brandName: 'Crestor', strength: '10 mg', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', indicationLabel: 'Hyperlipidemia' }));
  await saveVariant(drug({ brandName: 'Cholerose', strength: '10 mg', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', indicationLabel: 'Hyperlipidemia' }));
  await saveVariant(drug({ brandName: 'Lipitor', strength: '20 mg', activeIngredient: 'Atorvastatin', drugClassLabel: 'Statin', indicationLabel: 'Hyperlipidemia' }));
  await saveVariant(drug({ brandName: 'Panadol', strength: '500 mg', activeIngredient: 'Paracetamol', drugClassLabel: 'Analgesic', indicationLabel: 'Pain' }));
  await saveVariant(drug({ brandName: 'Nexium', strength: '40 mg', activeIngredient: 'Esomeprazole', drugClassLabel: 'Proton Pump Inhibitor', indicationLabel: 'GERD' }));
  await saveVariant(drug({ brandName: 'Augmentin', strength: '1 g', activeIngredient: 'Amoxicillin + Clavulanic acid', drugClassLabel: 'Penicillin', indicationLabel: 'Bacterial infection' }));
  await saveVariant(drug({ brandName: 'Glucophage', strength: '500 mg', activeIngredient: 'Metformin', drugClassLabel: 'Biguanide', indicationLabel: 'Diabetes' }));

  const eqRes = await startTrainingBatch({ mode: 'generic_equivalents', category: 'drug', batchSize: 5, lang: 'en' });
  ok(eqRes.ok, eqRes.error);
  ok(eqRes.session.questions.length >= 2);
  const q1 = eqRes.session.questions[0];
  eq(q1.facet, 'equivalents');
  eq(q1.options.length, 4);
  const rec1 = await recordAttempt(eqRes.session, q1, { correct: true, answerGiven: q1.answer }, 1100);
  eq(rec1.attempt.facet, 'equivalents');
  await abandonSession(eqRes.session);

  const altRes = await startTrainingBatch({ mode: 'therapeutic_alternatives', category: 'drug', batchSize: 5, lang: 'ar' });
  ok(altRes.ok, altRes.error);
  ok(altRes.session.questions.length >= 2);
  const q2 = altRes.session.questions[0];
  eq(q2.facet, 'alternatives');
  eq(q2.options.length, 4);
  const rec2 = await recordAttempt(altRes.session, q2, { correct: false, answerGiven: 'Wrong' }, 1300);
  eq(rec2.attempt.facet, 'alternatives');
  eq(rec2.mistakeAction.action, 'put');
  await abandonSession(altRes.session);

  const attempts = await getAll('attempts');
  eq(attempts.length, 2);
  ok(attempts.some((a) => a.facet === 'equivalents'));
  ok(attempts.some((a) => a.facet === 'alternatives'));
});

await test('Hosted catalogs v2 auto-resync: fixes misclassified MED_ items, keeps multi-SKU drugs, and preserves bookmarks/notes & manual items', async () => {
  // 1) Simulate a v1 phone IndexedDB where MED_2800/MED_2801 ended up misclassified under cosmetics
  //    and settings already had matching hashes (from v1 seed version) + a manual drug + bookmark/note.
  const medJson = JSON.stringify([
    {
      'Medicine ID': 'MED_2800',
      'Brand Name': 'Acetylcysteine',
      Strength: '200 mg',
      'Dosage Form': 'Sachets',
      'Active Ingredient': 'Acetylcysteine',
      'Drug Class': 'Mucolytic',
      Category: 'Respiratory',
      'Pharmacist Counseling Tip': 'Dissolve in water',
      'Image Filename': 'MED_2800.webp'
    },
    {
      'Medicine ID': 'MED_2801',
      'Brand Name': 'Acetylcysteine',
      Strength: '600 mg',
      'Dosage Form': 'Sachets',
      'Active Ingredient': 'Acetylcysteine',
      'Drug Class': 'Mucolytic',
      Category: 'Respiratory',
      'Pharmacist Counseling Tip': 'Take once daily',
      'Image Filename': 'MED_2801.webp'
    },
    {
      'Medicine ID': 'MED_2802',
      'Brand Name': 'Acetylcysteine',
      Strength: '600 mg',
      'Dosage Form': 'Sachets',
      'Active Ingredient': 'Acetylcysteine',
      'Drug Class': 'Mucolytic',
      Category: 'Respiratory',
      'Image Filename': 'MED_2802.webp'
    }
  ]);
  const cosJson = JSON.stringify([
    {
      'Product ID': 'COS_001',
      Brand: 'Vichy',
      'Sub-Line': 'Mineral 89',
      'Product Name': 'Mineral 89 Booster',
      'Size / Pack': '50 ml',
      'Dosage Form': 'Serum',
      Category: 'Skin Care',
      'Target Skin / Hair Type': 'All Skin Types',
      'Key Active Ingredients': 'Hyaluronic Acid',
      'Primary Indication / Use': 'Hydration',
      'Pharmacist Counseling Tip': 'Apply AM/PM',
      'Image Filename': 'COS_001.webp',
      'Manufacturer / Origin': 'France',
      Batch: 'C1'
    }
  ]);

  // Seed corrupted v1 state directly (MED_2800 stored as cosmetic with bookmark & note, plus a manual drug)
  const manualRes = await saveVariant(drug({ brandName: 'MyCustomDrug', brandCode: 'CUST_1' }));
  ok(manualRes.ok);
  const corruptPlan = {
    mode: 'merge',
    kind: 'catalog',
    newBrands: [{ name: 'Acetylcysteine', nameKey: 'acetylcysteine', brandCode: 'MED_2800' }],
    newVariants: [{
      rowNum: 2,
      brandName: 'Acetylcysteine',
      brandKey: 'acetylcysteine',
      brandCode: 'MED_2800',
      strength: '200 mg',
      dosageForm: 'Sachets',
      activeIngredient: 'Acetylcysteine',
      category: 'cosmetic',
      dedupeKey: 'acetylcysteine|200mg|sachets'
    }],
    enrichments: [],
    conflicts: [],
    duplicatesSkipped: 0,
    rejected: [],
    convertedEmptyCount: 0,
    unmatchedImages: []
  };
  await commitImportPlan(corruptPlan, new Map(), new Set());
  const beforeItems = (await getEnrichedLibrary()).items;
  const corruptMed = beforeItems.find((i) => i.brandCode === 'MED_2800');
  ok(corruptMed && corruptMed.category === 'cosmetic');
  await toggleVariantBookmark(corruptMed.id);
  await saveVariantNote(corruptMed.id, 'Important respiratory note');

  // Force v1 seed version in settings so auto-resync triggers even if hashes match
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('medicines.json')) return new Response(medJson, { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (u.includes('cosmetics.json')) return new Response(cosJson, { status: 200, headers: { 'Content-Type': 'application/json' } });
    return new Response('Not found', { status: 404 });
  };

  const res = await seedHostedCatalogsIfNeeded({ fetchFn: mockFetch });
  ok(res.ok && res.seeded === true && res.added === 4, `expected 4 freshly synced items, got ${JSON.stringify(res)}`);

  const afterItems = (await getEnrichedLibrary()).items;
  const drugs = afterItems.filter((i) => i.category === 'drug');
  const cosmetics = afterItems.filter((i) => i.category === 'cosmetic');
  eq(drugs.length, 4); // 3 hosted MED_2800..2802 + 1 manual MyCustomDrug
  eq(cosmetics.length, 1); // 1 hosted COS_001
  ok(drugs.every((d) => !String(d.brandCode || '').startsWith('COS_')));
  ok(cosmetics.every((c) => !String(c.brandCode || '').startsWith('MED_')));
  ok(drugs.some((d) => d.brandCode === 'MED_2800'));
  ok(drugs.some((d) => d.brandCode === 'MED_2801'));
  ok(drugs.some((d) => d.brandCode === 'MED_2802'));
  ok(drugs.some((d) => d.brandName === 'MyCustomDrug'));

  // Preserved user bookmark, note, and variant ID across resync
  const fixed2800 = drugs.find((d) => d.brandCode === 'MED_2800');
  eq(fixed2800.id, corruptMed.id);
  eq(fixed2800.bookmarked, true);
  eq(fixed2800.notes, 'Important respiratory note');

  // Subsequent boot skips resync cleanly
  const res2 = await seedHostedCatalogsIfNeeded({ fetchFn: mockFetch });
  ok(res2.ok && res2.seeded === false && res2.added === 0);
});

console.log(`\nServices: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
