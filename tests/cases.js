// Shared test cases: run in the browser (tests/run.html) and in Node (node tests/run.mjs).
import { normalizeUnit, cleanOptionalField } from '../src/domain/normalize.js';
import { buildBrandKey, buildVariantDedupeKey, validateBrandCode } from '../src/domain/identity.js';
import {
  getMissingFields, filterLibraryItems, isComplete, needsImageFix, hasDisplayableImage,
  getCosmeticBrandCounts, getCosmeticCategoryCounts,
  findDistinctBrandEquivalents, findTherapeuticAlternatives, normalizeIngredientKey
} from '../src/domain/search.js';
import { planImport } from '../src/domain/importPlanner.js';
import { matchBrandAnswer, gradeBrandSet, editDistance, matchAnyBrandRecall } from '../src/domain/matcher.js';
import { createCard, reviewCard, rateAnswer } from '../src/domain/scheduler.js';
import { generateQuizBatch, checkEligibility } from '../src/domain/quiz.js';
import { computeProgressStats } from '../src/domain/stats.js';
import { sanitizeAiConfigForBackup, mergeAiConfigOnRestore, validateBackupManifest, planMerge } from '../src/domain/backupSchema.js';
import { buildGroundedContext, buildSystemInstruction, renderSafeMarkdown } from '../src/domain/grounding.js';
import { sniffImageMime, fitWithin, MAX_IMAGE_DIM } from '../src/data/imageProcessor.js';
import { parseJsonRows } from '../src/data/xlsxReader.js';
import { nameSimilarity, findLookalikes, mayShareIngredient, buildLasaIndex, getLookalikesFromIndex, computeDrugsRevision } from '../src/domain/lasa.js';
import { normalizeSearch } from '../src/domain/normalize.js';
import { matchMentionedRecords } from '../src/domain/grounding.js';
import { BROAD_CATEGORIES, COSMETIC_CATEGORIES, resolveBroadCategory } from '../src/domain/categories.js';
import { buildGoogleImagesUrl, parseVisionAuditResponse, isBlobUrl, resolveStaticImageUrl } from '../src/domain/imageAudit.js';
import {
  ROUTINE_PROFILES,
  ROUTINE_SCOPES,
  MAX_ROUTINE_CANDIDATES,
  filterCosmeticCandidates,
  buildCosmeticsRoutinePrompt,
  parseCosmeticsRoutineResponse
} from '../src/domain/cosmeticsRoutine.js';
import { esc } from '../src/ui/utils/html.js';

export function defineTests(test, assertEq) {
test('normalizeUnit equates "500 mg" and "500mg" and "1 gm" -> "1g"', () => {
      assertEq(normalizeUnit('500 mg'), '500mg');
      assertEq(normalizeUnit('1 gm'), '1g');
    });
    test('cleanOptionalField converts N/A, -, ? to undefined', () => {
      assertEq(cleanOptionalField('N/A').value, undefined);
      assertEq(cleanOptionalField('N/A').convertedEmpty, true);
      assertEq(cleanOptionalField('-').value, undefined);
      assertEq(cleanOptionalField('  50 mg ').value, '50 mg');
    });
    test('buildVariantDedupeKey keeps empty segments', () => {
      assertEq(buildVariantDedupeKey('Actifast', '50 mg', 'Tablets'), 'actifast|50mg|tablets');
      assertEq(buildVariantDedupeKey('BloomVille', undefined, 'Tablets'), 'bloomville||tablets');
    });
    test('validateBrandCode enforces 1:1 brand-to-code mapping', () => {
      const existing = [{ id: '1', name: 'Actifast', nameKey: buildBrandKey('Actifast'), brandCode: 'MED_0001' }];
      assertEq(validateBrandCode(existing, 'Actifast', 'MED_0001').ok, true);
      assertEq(validateBrandCode(existing, 'Cataflam', 'MED_0001').ok, false);
      assertEq(validateBrandCode(existing, 'Actifast', 'MED_9999').ok, false);
    });
    test('getMissingFields treats strength as optional and requires only brand + ingredient + broadCategory', () => {
      const m = getMissingFields({ refrigerated: false, strength: '50 mg' });
      assertEq(m.includes('strength'), false);
      assertEq(m.includes('image'), false);
      assertEq(m.includes('ingredient'), true);
      assertEq(m.includes('broadCategory'), true);
      assertEq(isComplete({ brandName: 'Tobradex', activeIngredient: 'Tobramycin + Dexamethasone', broadCategory: 'Eye, Ear & Nasal Drops' }), true);
      assertEq(isComplete({ manualCompleteOverride: true }), true);
    });
    test('filterLibraryItems sorts A->Z and filters fridge / query', () => {
      const sample = [
        { brandName: 'Mixtard', refrigerated: true, missing: [] },
        { brandName: 'Actifast', refrigerated: false, missing: ['image'] }
      ];
      const all = filterLibraryItems(sample, {});
      assertEq(all[0].brandName, 'Actifast');
      const fridge = filterLibraryItems(sample, { filter: 'fridge' });
      assertEq(fridge.length, 1);
      assertEq(fridge[0].brandName, 'Mixtard');
    });

    test('planImport plans new, enrichment, conflict, and skips duplicates', () => {
      const db = {
        brands: [{ id: 'b1', name: 'Actifast', nameKey: 'actifast', brandCode: 'MED_0001' }],
        variants: [{ id: 'v1', brandId: 'b1', strength: '50 mg', dosageForm: 'Tablets', refrigerated: false, activeDedupeKey: 'actifast|50mg|tablets' }],
        classes: [], indications: []
      };
      const rows = [
        { 'Medicine ID': 'MED_0001', 'Brand Name': 'Actifast', Strength: '50 mg', 'Dosage Form': 'Tablets', 'Active Ingredient': 'Diclofenac', 'Refrigeration Required': 'No' },
        { 'Medicine ID': 'MED_0002', 'Brand Name': 'CeraVe', Strength: 'N/A', 'Dosage Form': 'Cleanser', 'Refrigeration Required': 'No' }
      ];
      const plan = planImport(rows, db, { defaultCategory: 'cosmetic' });
      assertEq(plan.enrichments.length, 1);
      assertEq(plan.newVariants.length, 1);
      assertEq(plan.newVariants[0].category, 'cosmetic');
      assertEq(plan.convertedEmptyCount, 1);
    });

    test('matchBrandAnswer tolerates minor typo but rejects another real brand', () => {
      const brands = ['Actifast', 'Cataflam', 'Catafast'];
      assertEq(matchBrandAnswer('Actifas', 'Actifast', brands).status, 'almost');
      assertEq(matchBrandAnswer('Catafast', 'Cataflam', brands).status, 'wrong');
    });

    test('gradeBrandSet calculates partial score, missed, and extra accurately', () => {
      const g = gradeBrandSet(['Actifast'], ['Actifast', 'Cataflam']);
      assertEq(g.correct, false);
      assertEq(g.partialScore, 0.5);
      assertEq(g.missed.length, 1);
    });

    test('SM-2 scheduler increases interval on good and resets on again', () => {
      const c0 = createCard('b1', 'class', 1000);
      const c1 = reviewCard(c0, 'good', 1000);
      assertEq(c1.intervalDays, 1);
      const c2 = reviewCard(c1, 'again', 2000);
      assertEq(c2.lapses, 1);
      assertEq(c2.reps, 0);
    });

    test('generateQuizBatch separates drugs and cosmetics and never produces duplicate options', () => {
      const items = [
        { id: '1', brandId: 'b1', brandName: 'Actifast', drugClassLabel: 'NSAIDs', category: 'drug', refrigerated: false },
        { id: '2', brandId: 'b2', brandName: 'Augmentin', drugClassLabel: 'Penicillin', category: 'drug', refrigerated: false },
        { id: '3', brandId: 'b3', brandName: 'CeraVe', drugClassLabel: 'Cleanser', category: 'cosmetic', refrigerated: false }
      ];
      const batch = generateQuizBatch(items, { mode: 'drug_class', category: 'drug', batchSize: 10 });
      assertEq(batch.questions.length, 2);
      for (const q of batch.questions) {
        assertEq(new Set(q.options).size, q.options.length);
        assertEq(q.options.includes('Cleanser'), false);
      }
    });

    test('computeProgressStats groups unclassified variants under بدون تصنيف', () => {
      const st = computeProgressStats({
        attempts: [{ brandId: 'b1', brandNameSnapshot: 'BloomVille', facet: 'class', correct: false, ts: Date.now() }],
        cards: [], variants: [{ brandId: 'b1' }], classes: [], sessions: [], now: Date.now()
      });
      assertEq(st.byClass[0].label, 'بدون تصنيف');
      assertEq(st.repeatedMistakes[0].brandName, 'BloomVille');
    });

    test('backupSchema excludes API key by default and never overwrites existing key with empty', () => {
      const cfg = [{ key: 'enabled', value: true }, { key: 'apiKey', value: 'SECRET' }];
      const safe = sanitizeAiConfigForBackup(cfg, false);
      assertEq(safe.some((x) => x.key === 'apiKey'), false);
      const merged = mergeAiConfigOnRestore(safe, cfg);
      assertEq(merged.find((x) => x.key === 'apiKey')?.value, 'SECRET');
      assertEq(validateBackupManifest({ schemaVersion: 1, counts: {} }, 1).ok, true);
      assertEq(validateBackupManifest({ schemaVersion: 99, counts: {} }, 1).ok, false);
    });

    test('grounding includes only selected records and marks missing fields as not entered', () => {
      const ctx = buildGroundedContext([{ brandName: 'BloomVille', refrigerated: false }]);
      assertEq(ctx.includes('BloomVille'), true);
      assertEq(ctx.includes('Strength: not entered'), true);
      const sys = buildSystemInstruction([]);
      assertEq(sys.includes('من قاعدة بياناتك'), true);
      assertEq(sys.includes('معلومات عامة (AI)'), true);
    });

    test('renderSafeMarkdown escapes raw HTML script tags safely', () => {
      const out = renderSafeMarkdown('<scr' + 'ipt>alert(1)</scr' + 'ipt>**OK**');
      assertEq(out.includes('<script>'), false);
      assertEq(out.includes('<strong>OK</strong>'), true);
    });

    test('normalizeUnit handles aliases and spacing consistently', () => {
      assertEq(normalizeUnit('1 gm'), '1g');
      assertEq(normalizeUnit('1 g'), '1g');
      assertEq(normalizeUnit('1gm'), '1g');
      assertEq(normalizeUnit('250 MG'), '250mg');
      assertEq(normalizeUnit('5 mL'), '5ml');
      assertEq(normalizeUnit('10 mg / 5 ml'), '10mg/5ml');
      assertEq(normalizeUnit('100 µg'), '100mcg');
      assertEq(normalizeUnit('100 mcg'), '100mcg');
      assertEq(normalizeUnit('2.5 %'), '2.5%');
      assertEq(normalizeUnit('1000 IU'), '1000iu');
    });

    test('1 gm and 1 g produce the same variant dedupe key', () => {
      assertEq(buildVariantDedupeKey('Augmentin', '1 gm', 'Tablets'), buildVariantDedupeKey('Augmentin', '1 g', 'Tablets'));
    });

    test('esc() neutralises HTML metacharacters in text and attributes', () => {
      const out = esc('<img src=x onerror="a()">\'&');
      assertEq(/[<>"']/.test(out), false);
      assertEq(esc(undefined), '');
      assertEq(esc(5), '5');
    });

    test('rateAnswer: speed only upgrades MCQ; typos and typed answers never "easy"', () => {
      assertEq(rateAnswer({ kind: 'mcq' }, { correct: true }, 1000), 'easy');
      assertEq(rateAnswer({ kind: 'mcq' }, { correct: true }, 9000), 'good');
      assertEq(rateAnswer({ kind: 'audio_type' }, { correct: true, status: 'exact' }, 500), 'good');
      assertEq(rateAnswer({ kind: 'mcq' }, { correct: true, status: 'almost' }, 500), 'good');
      assertEq(rateAnswer({ kind: 'mcq' }, { correct: false }, 500), 'again');
    });

    test('sniffImageMime / fitWithin', () => {
      assertEq(sniffImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
      assertEq(sniffImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])), 'image/png');
      assertEq(sniffImageMime(new Uint8Array([1, 2, 3])), 'application/octet-stream');
      const big = fitWithin(4000, 3000, 1024);
      assertEq(big.width, 1024); assertEq(big.height, 768);
      const small = fitWithin(200, 100, 1024);
      assertEq(small.width, 200); assertEq(small.height, 100);
    });

    const EMPTY = { brands: [], variants: [], drugClasses: [], indications: [], attempts: [], cards: [], sessions: [], settings: [], aiConfig: [], auditLog: [], images: [] };

    test('planMerge never duplicates a brand/variant that exists under another id and remaps history', () => {
      const existing = { ...EMPTY,
        brands: [{ id: 'B-local', name: 'Actifast', nameKey: 'actifast', updatedAt: 5 }],
        variants: [{ id: 'V-local', brandId: 'B-local', strength: '50 mg', activeDedupeKey: 'actifast|50mg|tablets', updatedAt: 5 }],
        settings: [{ key: 'theme', value: 'dark' }]
      };
      const incoming = { ...EMPTY,
        brands: [{ id: 'B-remote', name: 'Actifast', nameKey: 'actifast', updatedAt: 9 }, { id: 'B2', name: 'Cataflam', nameKey: 'cataflam', updatedAt: 1 }],
        drugClasses: [{ id: 'C1', label: 'NSAIDs', labelKey: 'nsaids', updatedAt: 1 }],
        variants: [
          { id: 'V-remote', brandId: 'B-remote', strength: '50 mg', activeDedupeKey: 'actifast|50mg|tablets', drugClassId: 'C1', updatedAt: 9 },
          { id: 'V2', brandId: 'B2', activeDedupeKey: 'cataflam||', updatedAt: 1 }
        ],
        attempts: [{ id: 'A1', brandId: 'B-remote', facet: 'class', correct: true, ts: 1 }],
        cards: [{ id: 'B-remote:class', brandId: 'B-remote', facet: 'class', updatedAt: 3 }],
        sessions: [{ id: 'S1', status: 'active' }],
        settings: [{ key: 'theme', value: 'light' }, { key: 'lastBackupAt', value: 1 }]
      };
      const { puts, stats } = planMerge(incoming, existing, []);
      assertEq((puts.brands || []).length, 1);                 // only Cataflam is new
      assertEq(puts.brands[0].name, 'Cataflam');
      assertEq(puts.variants.some((v) => v.id === 'V-remote'), false);
      const enriched = puts.variants.find((v) => v.id === 'V-local');
      assertEq(enriched.drugClassId, 'C1');                    // local twin gained the missing class
      assertEq(puts.attempts[0].brandId, 'B-local');           // history remapped to the surviving brand
      assertEq(puts.cards[0].id, 'B-local:class');
      assertEq(puts.sessions[0].status, 'completed');          // never resurrect an "active" session
      assertEq(puts.settings.length, 1);                       // local theme wins, only the missing key is added
      assertEq(puts.settings[0].key, 'lastBackupAt');
      assertEq(stats.added >= 3, true);
    });

    test('planMerge: same id keeps the most recently updated row', () => {
      const existing = { ...EMPTY, brands: [{ id: 'B', name: 'Old', nameKey: 'old', updatedAt: 10 }] };
      const stale = planMerge({ ...EMPTY, brands: [{ id: 'B', name: 'Older', nameKey: 'older', updatedAt: 5 }] }, existing, []);
      assertEq((stale.puts.brands || []).length, 0);
      const fresh = planMerge({ ...EMPTY, brands: [{ id: 'B', name: 'New', nameKey: 'new', updatedAt: 20 }] }, existing, []);
      assertEq(fresh.puts.brands[0].name, 'New');
    });

    const mk = (id, brandName, activeIngredient) => ({ id, brandId: 'b-' + id, brandName, activeIngredient, category: 'drug', refrigerated: false });

    test('LASA: finds classic look-alike pairs but never offers a same-molecule brand as a distractor', () => {
      const pool = [
        mk('1', 'Celebrex', 'Celecoxib'), mk('2', 'Celexa', 'Citalopram'), mk('3', 'Celebra', 'Celecoxib generic'),
        mk('4', 'Lamictal', 'Lamotrigine'), mk('5', 'Lamisil', 'Terbinafine'), mk('6', 'Panadol', 'Paracetamol')
      ];
      const alikes = findLookalikes(pool[0], pool).map((a) => a.item.brandName);
      assertEq(alikes.includes('Celexa'), true);
      assertEq(alikes.includes('Celebra'), false);   // shares "celecoxib": could be a valid answer
      assertEq(alikes.includes('Panadol'), false);   // not similar
      assertEq(findLookalikes(mk('9', 'Zyrtec', ''), pool).length, 0); // unknown ingredient -> no LASA question
      assertEq(nameSimilarity('Lamictal', 'Lamisil') > 0.5, true);
      assertEq(mayShareIngredient('Diclofenac', 'Diclofenac potassium'), true);
      assertEq(mayShareIngredient('Celecoxib', 'Citalopram'), false);
    });

    test('LASA quiz: ingredient is the subject, brand is among the options, no duplicates', () => {
      const items = [mk('1', 'Celebrex', 'Celecoxib'), mk('2', 'Celexa', 'Citalopram'), mk('4', 'Lamictal', 'Lamotrigine'), mk('5', 'Lamisil', 'Terbinafine'), mk('6', 'Panadol', 'Paracetamol')];
      const batch = generateQuizBatch(items, { mode: 'lasa', batchSize: 10 });
      assertEq(batch.questions.length, 4);            // Panadol has no look-alike -> excluded
      assertEq(batch.excludedCount, 1);
      for (const q of batch.questions) {
        assertEq(q.options.includes(q.answer), true);
        assertEq(new Set(q.options).size, q.options.length);
        assertEq(q.subject !== q.answer, true);
        assertEq(q.options.length >= 2, true);
      }
    });

    test('normalizeSearch folds Arabic variants and digits (search only)', () => {
      assertEq(normalizeSearch('أسبرين'), normalizeSearch('اسبرين'));
      assertEq(normalizeSearch('مُسَكِّن'), normalizeSearch('مسكن'));
      assertEq(normalizeSearch('ضغط الدم المرتفعة'), normalizeSearch('ضغط الدم المرتفعه'));
      assertEq(normalizeSearch('٥٠٠ mg'), '500 mg');
      const out = filterLibraryItems([
        { brandName: 'Aspirin', indicationLabel: 'مسكّن للألم', refrigerated: false, missing: [] },
        { brandName: 'Zocor', indicationLabel: 'دهون', refrigerated: false, missing: [] }
      ], { query: 'مسكن' });
      assertEq(out.length, 1);
      assertEq(out[0].brandName, 'Aspirin');
    });

    test('matchMentionedRecords: whole words, prefixes, one-letter typos; no random substrings', () => {
      const items = [{ brandName: 'Antodine' }, { brandName: 'Cataflam' }, { brandName: 'Lantus SoloStar' }, { brandName: 'Daflon' }];
      const names = (q) => matchMentionedRecords(q, items).map((i) => i.brandName);
      assertEq(names('اشرح لي anto').join(), 'Antodine');
      assertEq(names('what is Cataflam?').join(), 'Cataflam');
      assertEq(names('Catafalm side effects').join(), 'Cataflam');
      assertEq(names('Lantus SoloStar dose').join(), 'Lantus SoloStar');
      assertEq(names('ant').length, 1);              // prefix "ant" -> Antodine only (not Lantus: not a prefix)
      assertEq(names('flam').length, 0);             // mid-word fragments are ignored
    });

    test('editDistance counts an adjacent transposition as one edit', () => {
      assertEq(editDistance('Cataflam', 'Catafalm'), 1);
      assertEq(editDistance('abc', 'abd'), 1);
      assertEq(editDistance('kitten', 'sitting'), 3);
      assertEq(editDistance('', 'abc'), 3);
    });

    test('drug_class, brand_to_indication, and active_ingredient attach imageId alongside brandName', () => {
      const items = [
        { id: '1', brandId: 'b1', brandName: 'Panadol', activeIngredient: 'Paracetamol', drugClassLabel: 'Analgesic', indicationLabel: 'Pain', imageId: 'img-panadol', category: 'drug', refrigerated: false },
        { id: '2', brandId: 'b2', brandName: 'Augmentin', activeIngredient: 'Amoxicillin + Clavulanate', drugClassLabel: 'Antibiotic', indicationLabel: 'Infection', category: 'drug', refrigerated: false },
        { id: '3', brandId: 'b3', brandName: 'Antodine', activeIngredient: 'Famotidine', drugClassLabel: 'H2 Blocker', indicationLabel: 'Ulcer', imageId: 'img-antodine', category: 'drug', refrigerated: false }
      ];
      for (const mode of ['active_ingredient', 'drug_class', 'brand_to_indication']) {
        const batch = generateQuizBatch(items, { mode, batchSize: 10 });
        assertEq(batch.questions.length, 3);
        const panadolQ = batch.questions.find((q) => q.brandName === 'Panadol');
        const augQ = batch.questions.find((q) => q.brandName === 'Augmentin');
        assertEq(panadolQ.imageId, 'img-panadol');
        assertEq(Boolean(panadolQ.imageOnly), false);
        assertEq(augQ.imageId, undefined);
      }
    });

    test('image mode asks for activeIngredient or indication (never brandName) and uses scoped distractors', () => {
      const items = [
        { id: '1', brandId: 'b1', brandName: 'Panadol', activeIngredient: 'Paracetamol', indicationLabel: 'Pain and fever', imageId: 'img-1', category: 'drug', refrigerated: false },
        { id: '2', brandId: 'b2', brandName: 'Augmentin', activeIngredient: 'Amoxicillin', indicationLabel: 'Bacterial infection', category: 'drug', refrigerated: false },
        { id: '3', brandId: 'b3', brandName: 'IncompleteBox', imageId: 'img-3', category: 'drug', refrigerated: false }
      ];
      const batch = generateQuizBatch(items, { mode: 'image', batchSize: 10 });
      assertEq(batch.questions.length, 1); // Only Panadol has image + ingredient/indication; distractors come from Augmentin
      const q = batch.questions[0];
      assertEq(q.imageOnly, true);
      assertEq(q.imageId, 'img-1');
      assertEq(q.answer === 'Panadol', false);
      assertEq(q.options.includes('Panadol'), false);
      assertEq(q.answer === 'Paracetamol' || q.answer === 'Pain and fever', true);
    });

    test('lasa, audio, and indication_to_brand never leak package imageId', () => {
      const items = [
        { id: '1', brandId: 'b1', brandName: 'Lamictal', activeIngredient: 'Lamotrigine', indicationLabel: 'Epilepsy', imageId: 'img-1', category: 'drug', refrigerated: false },
        { id: '2', brandId: 'b2', brandName: 'Lamisil', activeIngredient: 'Terbinafine', indicationLabel: 'Fungal infection', imageId: 'img-2', category: 'drug', refrigerated: false }
      ];
      for (const mode of ['lasa', 'audio', 'indication_to_brand']) {
        const batch = generateQuizBatch(items, { mode, batchSize: 10 });
        for (const q of batch.questions) {
          assertEq(q.imageId, undefined);
        }
      }
    });

    test('forceComplete marks multi-component / strengthless variants 100% complete', () => {
      assertEq(getMissingFields({ refrigerated: false, forceComplete: true }).length, 0);
      assertEq(getMissingFields({ refrigerated: false, forceComplete: false }).length > 0, true);
    });

    test('BROAD_CATEGORIES defines 12 groups and resolveBroadCategory infers groups accurately', () => {
      assertEq(BROAD_CATEGORIES.length, 12);
      assertEq(resolveBroadCategory({ drugClassLabel: 'Antibiotic (Lincosamides)' }), 'Antibiotics & Anti-infectives');
      assertEq(resolveBroadCategory({ drugClassLabel: 'H2 Receptor Antagonist' }), 'GIT');
      assertEq(resolveBroadCategory({ dosageForm: 'Eye Drops', drugClassLabel: 'Lubricant' }), 'Eye, Ear & Nasal Drops');
      assertEq(resolveBroadCategory({ drugClassLabel: 'NSAIDs' }), 'Analgesics, NSAIDs & Musculoskeletal');
      assertEq(resolveBroadCategory({ drugClassLabel: 'Long-acting Insulin' }), 'Endocrine & Diabetes');
    });

    test('distractors pull from completely different drug families instead of clustering in one family', () => {
      const items = [
        { id: '1', brandId: 'b1', brandName: 'Zithromax', drugClassLabel: 'Antibiotic (Macrolides)', broadCategory: 'Antibiotics & Anti-infectives', indicationLabel: 'Respiratory macrolide infection', category: 'drug' },
        { id: '2', brandId: 'b2', brandName: 'Klacid', drugClassLabel: 'Antibiotic (Macrolides - Clarithromycin)', broadCategory: 'Antibiotics & Anti-infectives', indicationLabel: 'H. pylori macrolide therapy', category: 'drug' },
        { id: '3', brandId: 'b3', brandName: 'Rovamycin', drugClassLabel: 'Antibiotic (Macrolides - Spiramycin)', broadCategory: 'Antibiotics & Anti-infectives', indicationLabel: 'Toxoplasmosis macrolide', category: 'drug' },
        { id: '4', brandId: 'b4', brandName: 'Antodine', drugClassLabel: 'H2 Receptor Antagonist', broadCategory: 'GIT', indicationLabel: 'Peptic ulcer and GERD', category: 'drug' },
        { id: '5', brandId: 'b5', brandName: 'Concor', drugClassLabel: 'Cardioselective Beta-Blocker', broadCategory: 'Cardiovascular & Blood', indicationLabel: 'Hypertension and angina', category: 'drug' },
        { id: '6', brandId: 'b6', brandName: 'Cipralex', drugClassLabel: 'Antidepressant (SSRI)', broadCategory: 'CNS & Psychiatry', indicationLabel: 'Major depressive disorder', category: 'drug' }
      ];
      const clsBatch = generateQuizBatch(items, { mode: 'drug_class', batchSize: 10 });
      const zithroQ = clsBatch.questions.find((q) => q.brandName === 'Zithromax');
      const macrolideChoices = zithroQ.options.filter((o) => o.includes('Macrolides'));
      assertEq(macrolideChoices.length, 1); // ONLY the correct answer is a Macrolide; all 3 distractors come from GIT/CV/CNS!
    });

    test('LASA auto-pairs shared-prefix/stem brands and works even when filtered by broadCategory', () => {
      const items = [
        { id: '1', brandId: 'b1', brandName: 'Concor 5mg', activeIngredient: 'Bisoprolol', broadCategory: 'Cardiovascular & Blood', category: 'drug' },
        { id: '2', brandId: 'b2', brandName: 'Controloc 40mg', activeIngredient: 'Pantoprazole', broadCategory: 'GIT', category: 'drug' }
      ];
      const elig = checkEligibility(items, 'lasa', { category: 'drug', classFilter: 'Cardiovascular & Blood' });
      assertEq(elig.eligible.length, 1);
      const batch = generateQuizBatch(items, { mode: 'lasa', category: 'drug', classFilter: 'Cardiovascular & Blood' });
      assertEq(batch.questions.length, 1);
      assertEq(batch.questions[0].options.length, 2);
    });

    test('matchAnyBrandRecall accepts a single brand with fuzzy typo tolerance and lists sibling brands', () => {
      const allBrands = ['Actifast', 'Cataflam', 'Brufen', 'Augmentin'];
      const r = matchAnyBrandRecall('Catafalm', ['Actifast', 'Cataflam', 'Brufen'], allBrands);
      assertEq(r.correct, true);
      assertEq(r.status, 'almost');
      assertEq(r.matchedBrand, 'Cataflam');
      assertEq(r.otherBrands.join(','), 'Actifast,Brufen');
      assertEq(matchAnyBrandRecall('Augmentin', ['Actifast', 'Cataflam'], allBrands).correct, false);
    });

    test('Phase 1: MAX_IMAGE_DIM is 400 and fitWithin downscales large boxes proportionally', () => {
      assertEq(MAX_IMAGE_DIM, 400);
      const wide = fitWithin(1600, 1200, MAX_IMAGE_DIM);
      assertEq(wide.width, 400);
      assertEq(wide.height, 300);
      const tall = fitWithin(600, 1200, MAX_IMAGE_DIM);
      assertEq(tall.width, 200);
      assertEq(tall.height, 400);
    });

    test('Phase 1: buildLasaIndex & getLookalikesFromIndex match findLookalikes identically', () => {
      const pool = [
        mk('1', 'Celebrex', 'Celecoxib'),
        mk('2', 'Celexa', 'Citalopram'),
        mk('3', 'Celebra', 'Celecoxib generic'),
        mk('4', 'Lamictal', 'Lamotrigine'),
        mk('5', 'Lamisil', 'Terbinafine'),
        mk('6', 'Panadol', 'Paracetamol'),
        mk('7', 'Concor 5mg', 'Bisoprolol'),
        mk('8', 'Controloc 40mg', 'Pantoprazole')
      ];
      const idx = buildLasaIndex(pool);
      assertEq(Boolean(computeDrugsRevision(pool)), true);
      for (const item of pool) {
        const expected = findLookalikes(item, pool).map((x) => x.item.brandName).join('|');
        const actual = getLookalikesFromIndex(item, pool, idx).map((x) => x.item.brandName).join('|');
        assertEq(actual, expected);
      }
      const expectedEligibleCount = pool.filter((it) => findLookalikes(it, pool, { limit: 1 }).length > 0).length;
      const lasaBatch = generateQuizBatch(pool, { mode: 'lasa', lasaIndex: idx, batchSize: 10 });
      assertEq(lasaBatch.questions.length, expectedEligibleCount);
    });

    test('Phase 1: O(N) checkEligibility excludes single-brand-multiple-class corner case cleanly', () => {
      const sameBrandTwoClasses = [
        { id: '1', brandId: 'b1', brandName: 'Panadol', drugClassLabel: 'Analgesic', category: 'drug' },
        { id: '2', brandId: 'b1', brandName: 'Panadol', drugClassLabel: 'Antipyretic', category: 'drug' }
      ];
      assertEq(checkEligibility(sameBrandTwoClasses, 'drug_class', { category: 'drug' }).eligible.length, 0);
    });

    test('Phase 2: parseJsonRows supports array/wrapper and planImport supports camelCase + Replace All mode', () => {
      const wrapped = JSON.stringify({
        drugs: [
          { brandName: 'Telfast', activeIngredient: 'Fexofenadine', broadCategory: 'Allergy & Immunity', imageFilename: 'images/MED_09.png' }
        ]
      });
      const rows = parseJsonRows('\uFEFF' + wrapped);
      assertEq(rows.length, 1);

      const db = {
        brands: [{ id: 'b1', name: 'OldDrug', nameKey: 'olddrug', brandCode: 'MED_01' }],
        variants: [{ id: 'v1', brandId: 'b1', activeDedupeKey: 'olddrug||' }],
        classes: [], indications: []
      };
      // In replace mode, even reusing MED_01 does not conflict with wiped DB
      const rowsWithCode = [{ brandCode: 'MED_01', brandName: 'Telfast', activeIngredient: 'Fexofenadine', broadCategory: 'Allergy & Immunity', imageFilename: 'images/MED_09.png' }];
      const pReplace = planImport(rowsWithCode, db, { mode: 'replace' });
      assertEq(pReplace.conflicts.length, 0);
      assertEq(pReplace.newVariants.length, 1);
      assertEq(pReplace.newVariants[0].imageFilename, 'MED_09.png');

      // In merge mode, same brandCode against another active brand triggers conflict
      const pMerge = planImport(rowsWithCode, db, { mode: 'merge' });
      assertEq(pMerge.conflicts.length, 1);
      assertEq(pMerge.conflicts[0].type, 'BRAND_CODE');
    });

    test('Phase 3: buildGoogleImagesUrl and parseVisionAuditResponse enforce threshold 0.6 and handle fenced JSON', () => {
      const url = buildGoogleImagesUrl({ brandName: 'Augmentin', strength: '1 g', dosageForm: 'Tablets' });
      assertEq(url.startsWith('https://www.google.com/search?tbm=isch&q='), true);
      assertEq(decodeURIComponent(url.split('q=')[1]), 'Augmentin 1 g Tablets Egypt medicine box');

      const pOk = parseVisionAuditResponse('```json\n{"match": true, "confidence": 0.88, "detectedText": "Augmentin 1g", "reason": "العبوة مطابقة"}\n```');
      assertEq(pOk.ok, true);
      assertEq(pOk.aiImageStatus, 'verified');

      const pLowConf = parseVisionAuditResponse('{"match": true, "confidence": 0.45, "detectedText": "", "reason": "صورة ضبابية"}');
      assertEq(pLowConf.ok, true);
      assertEq(pLowConf.aiImageStatus, 'suspect');

      const pMismatch = parseVisionAuditResponse('{"match": false, "confidence": 0.9, "reason": "صنف مختلف"}');
      assertEq(pMismatch.ok, true);
      assertEq(pMismatch.aiImageStatus, 'suspect');

      assertEq(parseVisionAuditResponse('not json at all').ok, false);
    });

    test('Phase 3: needsImageFix, hasDisplayableImage, images_to_fix filter, and quiz imagePlaceholder logic', () => {
      const base = [
        { id: 'v1', brandId: 'b1', brandName: 'Augmentin', activeIngredient: 'Amoxicillin', drugClassLabel: 'Penicillin', imageId: 'im1', imageStatus: 'ok', aiImageStatus: 'verified', category: 'drug', missing: [] },
        { id: 'v2', brandId: 'b2', brandName: 'Panadol', activeIngredient: 'Paracetamol', drugClassLabel: 'Analgesic', imageId: 'im2', imageStatus: 'flagged', flagReason: 'wrong box', aiImageStatus: 'unchecked', category: 'drug', missing: [] },
        { id: 'v3', brandId: 'b3', brandName: 'Concor', activeIngredient: 'Bisoprolol', drugClassLabel: 'Beta Blocker', imageId: 'im3', imageStatus: 'ok', aiImageStatus: 'suspect', aiReason: 'blur', category: 'drug', missing: [] }
      ];
      assertEq(needsImageFix(base[0]), false);
      assertEq(needsImageFix(base[1]), true);
      assertEq(needsImageFix(base[2]), true);
      assertEq(hasDisplayableImage(base[0]), true);
      assertEq(hasDisplayableImage(base[1]), false);
      assertEq(hasDisplayableImage(base[2], { hideSuspectImages: true }), false);
      assertEq(hasDisplayableImage(base[2], { hideSuspectImages: false }), true);

      const fixFiltered = filterLibraryItems(base, { filter: 'images_to_fix', category: 'drug' });
      assertEq(fixFiltered.length, 2);

      // mode === 'image' strictly excludes flagged and suspect (when hidden)
      const imgEligHidden = checkEligibility(base, 'image', { category: 'drug', hideSuspectImages: true });
      assertEq(imgEligHidden.eligible.map((x) => x.id).join(','), 'v1');
      const imgEligShown = checkEligibility(base, 'image', { category: 'drug', hideSuspectImages: false });
      assertEq(imgEligShown.eligible.length, 2);

      // side-by-side mode hides imageId and emits imagePlaceholder for flagged/suspect
      const batch = generateQuizBatch(base, { mode: 'active_ingredient', batchSize: 10, hideSuspectImages: true });
      const qFlagged = batch.questions.find((q) => q.variantId === 'v2');
      const qSuspect = batch.questions.find((q) => q.variantId === 'v3');
      assertEq(Boolean(qFlagged && !qFlagged.imageId && qFlagged.imagePlaceholder === 'flagged'), true);
      assertEq(Boolean(qSuspect && !qSuspect.imageId && qSuspect.imagePlaceholder === 'suspect'), true);
    });

  test('Phase 4: AR and EN i18n dictionaries have identical keys and non-empty strings', () => {
    const collectKeys = (obj, prefix = '') => {
      const out = [];
      for (const k of Object.keys(obj).sort()) {
        const p = prefix ? `${prefix}.${k}` : k;
        const v = obj[k];
        if (v && typeof v === 'object' && !Array.isArray(v)) out.push(...collectKeys(v, p));
        else out.push(p);
      }
      return out;
    };
    const arKeys = collectKeys(DICT.ar);
    const enKeys = collectKeys(DICT.en);
    assertEq(JSON.stringify(arKeys), JSON.stringify(enKeys));
    assertEq(arKeys.length > 80, true);
    for (const k of arKeys) {
      const arVal = t(k, {}, 'ar');
      const enVal = t(k, {}, 'en');
      assertEq(typeof arVal === 'string' && arVal.trim().length > 0, true);
      assertEq(typeof enVal === 'string' && enVal.trim().length > 0, true);
    }
  });

  test('Phase 4: setLang, toggleLang, and t() interpolation and fallback work', () => {
    try {
      assertEq(setLang('en'), 'en');
      assertEq(getLang(), 'en');
      assertEq(t('library.filterAll', { count: 5 }), 'All (5)');
      assertEq(toggleLang(), 'ar');
      assertEq(getLang(), 'ar');
      assertEq(t('library.filterAll', { count: 5 }), 'الكل (5)');
      assertEq(t('missing.unknown.key'), 'missing.unknown.key');
    } finally {
      setLang('ar');
    }
  });

  test('Phase 4: quiz prompts, modes, refrigerated options, and grounding localize by lang', () => {
    assertEq(getModeLabel('active_ingredient', 'en'), 'Active Ingredient');
    assertEq(getModeLabel('mixed', 'ar'), 'تدريب مختلط');
    assertEq(localizeQuizOption('نعم — يحفظ في الثلاجة', 'refrigerated', 'en'), 'Yes — Keep Refrigerated');
    assertEq(localizeQuizOption('Yes — Keep Refrigerated', 'refrigerated', 'ar'), 'نعم — يحفظ في الثلاجة');

    const base = [
      { id: 'v1', brandId: 'b1', brandName: 'Actifast', activeIngredient: 'Diclofenac potassium', broadCategory: 'Pain & Inflammation', drugClassLabel: 'NSAID', indicationLabel: 'Pain', refrigerated: false, category: 'drug', missing: [] },
      { id: 'v2', brandId: 'b2', brandName: 'Amoxil', activeIngredient: 'Amoxicillin', broadCategory: 'Anti-Infectives', drugClassLabel: 'Penicillin', indicationLabel: 'Bacterial infection', refrigerated: false, category: 'drug', missing: [] },
      { id: 'v3', brandId: 'b3', brandName: 'Lantus', activeIngredient: 'Insulin glargine', broadCategory: 'Endocrine & Metabolic', drugClassLabel: 'Long-acting insulin', indicationLabel: 'Diabetes', refrigerated: true, category: 'drug', missing: [] },
      { id: 'v4', brandId: 'b4', brandName: 'Lipitor', activeIngredient: 'Atorvastatin', broadCategory: 'Cardiovascular', drugClassLabel: 'Statin', indicationLabel: 'Hyperlipidemia', refrigerated: false, category: 'drug', missing: [] }
    ];
    const enBatch = generateQuizBatch(base, { mode: 'active_ingredient', batchSize: 4, lang: 'en', rng: () => 0.5 });
    assertEq(enBatch.questions.length, 4);
    assertEq(getQuestionPrompt(enBatch.questions[0], 'en'), 'What is the active ingredient of this item?');
    assertEq(getQuestionPrompt(enBatch.questions[0], 'ar'), 'ما هي المادة الفعالة (Active Ingredient) لهذا الصنف؟');

    const refBatch = generateQuizBatch(base, { mode: 'refrigerated', batchSize: 4, lang: 'en', rng: () => 0.5 });
    assertEq(refBatch.questions[0].prompt, 'Does this item require refrigeration?');
    assertEq(refBatch.questions[0].options.includes('Yes — Keep Refrigerated'), true);

    const sysAr = buildSystemInstruction([]);
    const sysEn = buildSystemInstruction([], 'en');
    assertEq(/clear Arabic/i.test(sysAr), true);
    assertEq(/clear English/i.test(sysEn), true);
  });

  test('Phase 5: mistakes.js handles 1d->3d->7d intervals, reset on wrong, and auto-delete after 2 consecutive correct', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const t0 = 1_700_000_000_000;
    assertEq(applyMistakeAttempt(null, { variantId: 'v1' }, true, t0).action, 'noop');

    const rWrong1 = applyMistakeAttempt(null, { variantId: 'v1', brandId: 'b1', brandName: 'Actifast' }, false, t0);
    assertEq(rWrong1.action, 'put');
    assertEq(rWrong1.record.mistakeCount, 1);
    assertEq(rWrong1.record.consecutiveCorrect, 0);
    assertEq(rWrong1.record.intervalDays, 1);
    assertEq(rWrong1.record.dueAt, t0 + 1 * DAY);

    const rOk1 = applyMistakeAttempt(rWrong1.record, { variantId: 'v1' }, true, t0 + 1000);
    assertEq(rOk1.action, 'put');
    assertEq(rOk1.record.consecutiveCorrect, 1);
    assertEq(rOk1.record.intervalDays, 3);
    assertEq(rOk1.record.maxSrsStep, 1);

    const rWrongAgain = applyMistakeAttempt(rOk1.record, { variantId: 'v1' }, false, t0 + 2000);
    assertEq(rWrongAgain.record.mistakeCount, 2);
    assertEq(rWrongAgain.record.consecutiveCorrect, 0);
    assertEq(rWrongAgain.record.intervalDays, 1);

    const rOkRecover = applyMistakeAttempt(rWrongAgain.record, { variantId: 'v1' }, true, t0 + 3000);
    assertEq(rOkRecover.action, 'put');
    assertEq(rOkRecover.record.intervalDays, 7);

    const rOk2Consec = applyMistakeAttempt(rOkRecover.record, { variantId: 'v1' }, true, t0 + 4000);
    assertEq(rOk2Consec.action, 'delete');
    assertEq(rOk2Consec.key, 'v1');

    const sorted = sortMistakesForReview([
      { id: 'future', mistakeCount: 9, dueAt: t0 + 5000 },
      { id: 'dueLow', mistakeCount: 1, dueAt: t0 - 100 },
      { id: 'dueHigh', mistakeCount: 4, dueAt: t0 - 10 }
    ], t0);
    assertEq(sorted[0].id, 'dueHigh');
    assertEq(sorted[1].id, 'dueLow');
    assertEq(sorted[2].id, 'future');
  });

  test('Phase 5: flashcards mode, mistakes mode, bookmarksOnly, generic alternatives, and notes search work', () => {
    const pool = [
      { id: 'v1', brandId: 'b1', brandName: 'Actifast', activeIngredient: 'Diclofenac potassium', broadCategory: 'Analgesics, NSAIDs & Musculoskeletal', drugClassLabel: 'NSAID', indicationLabel: 'Pain', strength: '50 mg', dosageForm: 'Tablets', bookmarked: true, notes: 'Take after meals carefully', category: 'drug', missing: [] },
      { id: 'v2', brandId: 'b2', brandName: 'Cataflam', activeIngredient: 'Diclofenac + Potassium', broadCategory: 'Analgesics, NSAIDs & Musculoskeletal', drugClassLabel: 'NSAID', indicationLabel: 'Pain', strength: '50 mg', dosageForm: 'Tablets', bookmarked: false, notes: '', category: 'drug', missing: [] },
      { id: 'v3', brandId: 'b3', brandName: 'Amoxil', activeIngredient: 'Amoxicillin', broadCategory: 'Antibiotics & Anti-infectives', drugClassLabel: 'Penicillin', indicationLabel: 'Infection', strength: '500 mg', dosageForm: 'Capsules', bookmarked: false, notes: 'Renal adjustment', category: 'drug', missing: [] },
      { id: 'v4', brandId: 'b4', brandName: 'CataWash', activeIngredient: 'Diclofenac potassium', broadCategory: 'Topicals & Dermatology', drugClassLabel: 'Topical', indicationLabel: 'Wash', bookmarked: false, notes: '', category: 'cosmetic', missing: [] }
    ];

    const alts = findGenericAlternatives(pool[0], pool);
    assertEq(alts.length, 1);
    assertEq(alts[0].id, 'v2');

    const bookmarkedOnlyList = filterLibraryItems(pool, { category: 'drug', filter: 'bookmarked' });
    assertEq(bookmarkedOnlyList.length, 1);
    assertEq(bookmarkedOnlyList[0].id, 'v1');

    const notesSearch = filterLibraryItems(pool, { category: 'drug', query: 'Renal' });
    assertEq(notesSearch.length, 1);
    assertEq(notesSearch[0].id, 'v3');

    const flashBatch = generateQuizBatch(pool, { mode: 'flashcards', bookmarksOnly: true, category: 'drug', lang: 'en', batchSize: 10 });
    assertEq(flashBatch.questions.length, 1);
    assertEq(flashBatch.questions[0].kind, 'flashcard');
    assertEq(flashBatch.questions[0].notes, 'Take after meals carefully');

    const mBatch = generateQuizBatch(pool, { mode: 'mistakes', mistakes: [{ id: 'v3', variantId: 'v3', mistakeCount: 2, dueAt: 100 }], category: 'drug', batchSize: 10, rng: () => 0.5 });
    assertEq(mBatch.questions.length, 1);
    assertEq(mBatch.questions[0].variantId, 'v3');
  });

  test('Phase 5: computeProgressStats covers 12 BROAD_CATEGORIES, weakest 3, and streakDays', () => {
    const now = new Date('2026-12-06T12:00:00Z').getTime();
    const DAY = 24 * 60 * 60 * 1000;
    const variants = [
      { id: 'v1', brandId: 'b1', category: 'drug', drugClassId: 'c1', broadCategory: 'GIT', bookmarked: true },
      { id: 'v2', brandId: 'b2', category: 'drug', drugClassId: 'c2', broadCategory: 'Respiratory' },
      { id: 'v3', brandId: 'b3', category: 'drug', drugClassId: 'c3', broadCategory: 'Cardiovascular & Blood' },
      { id: 'v4', brandId: 'b4', category: 'drug', drugClassId: 'c4', broadCategory: 'Antibiotics & Anti-infectives' }
    ];
    const attempts = [
      { id: 'a1', brandId: 'b1', correct: true, ts: now },
      { id: 'a2', brandId: 'b2', correct: false, ts: now - DAY },
      { id: 'a3', brandId: 'b3', correct: true, ts: now - 2 * DAY },
      { id: 'a4', brandId: 'b3', correct: false, ts: now - 2 * DAY }
    ];
    const st = computeProgressStats({
      attempts,
      cards: [],
      variants,
      classes: [],
      indications: [],
      mistakes: [{ id: 'v2', variantId: 'v2' }],
      sessions: [],
      now
    });
    assertEq(st.byBroadCategory.length, 12);
    assertEq(st.streakDays, 3);
    assertEq(st.bookmarksCount, 1);
    assertEq(st.mistakesCount, 1);
    assertEq(st.byBroadCategory.find((x) => x.category === 'GIT').masteryPct, 100);
    assertEq(st.byBroadCategory.find((x) => x.category === 'Respiratory').masteryPct, 0);
    assertEq(st.byBroadCategory.find((x) => x.category === 'Cardiovascular & Blood').masteryPct, 50);
    assertEq(st.weakestCategories.length, 3);
    assertEq(st.weakestCategories[0].masteryPct, 0);
  });

  test('Phase 5: progressBackup exports and restores notes, bookmarks, mistakes, flags, cards, and attempts across UUIDs', () => {
    const oldBrands = [{ id: 'old-b1', name: 'Panadol', nameKey: 'panadol', brandCode: 'MED_01' }];
    const oldVariants = [{
      id: 'old-v1',
      brandId: 'old-b1',
      strength: '500 mg',
      dosageForm: 'Tablets',
      activeDedupeKey: 'panadol|500mg|tablets',
      bookmarked: true,
      notes: 'Max 4g daily',
      imageStatus: 'flagged',
      flagReason: 'Wrong box',
      updatedAt: 500
    }];
    const payload = buildProgressPayload({
      brands: oldBrands,
      variants: oldVariants,
      mistakes: [{ id: 'old-v1', variantId: 'old-v1', brandId: 'old-b1', brandName: 'Panadol', mistakeCount: 3, consecutiveCorrect: 0, srsStep: 0, intervalDays: 1, dueAt: 900, updatedAt: 500 }],
      cards: [{ id: 'old-b1:class', brandId: 'old-b1', facet: 'class', state: 'review', reps: 2, intervalDays: 6, ease: 2.5, lapses: 0, due: 1200, updatedAt: 500 }],
      attempts: [{ id: 'att-1', brandId: 'old-b1', brandNameSnapshot: 'Panadol', facet: 'class', mode: 'drug_class', correct: false, ts: 500 }],
      appVersion: '8.0.0',
      now: 1000
    });
    assertEq(validateProgressPayload(payload).ok, true);
    assertEq(validateProgressPayload({ type: 'other' }).ok, false);

    // Fresh catalog on a second device or after data clear with different UUIDs
    const newBrands = [{ id: 'new-b1', name: 'Panadol', nameKey: 'panadol', brandCode: 'MED_01' }];
    const newVariants = [{ id: 'new-v1', brandId: 'new-b1', strength: '500 mg', dosageForm: 'Tablets', activeDedupeKey: 'panadol|500mg|tablets', updatedAt: 100 }];
    const plan = planProgressRestore(payload, { brands: newBrands, variants: newVariants, drugs: [], mistakes: [], cards: [], attempts: [] }, 'merge', 2000);
    assertEq(plan.summary.restoredNotes, 1);
    assertEq(plan.summary.restoredBookmarks, 1);
    assertEq(plan.summary.restoredMistakes, 1);
    assertEq(plan.summary.restoredCards, 1);
    assertEq(plan.summary.restoredAttempts, 1);

    const vPut = plan.ops.find((op) => op.store === 'variants' && op.op === 'put')?.value;
    assertEq(vPut.id, 'new-v1');
    assertEq(vPut.bookmarked, true);
    assertEq(vPut.notes, 'Max 4g daily');
    assertEq(vPut.imageStatus, 'flagged');
    const mPut = plan.ops.find((op) => op.store === 'mistakes' && op.op === 'put')?.value;
    assertEq(mPut.id, 'new-v1');
    assertEq(mPut.brandId, 'new-b1');
    assertEq(mPut.mistakeCount, 3);
  });

  test('Cosmetics DB: 14-column import maps Product Name -> brandName cleanly without merging same-Brand items', () => {
    const emptyDb = { brands: [], variants: [], classes: [], indications: [] };
    const rows = [
      {
        'Product ID': 'COS_001',
        Brand: 'Hayah',
        'Sub-Line': 'Sebaclar',
        'Product Name': 'Sebaclar Hydra Cream',
        'Size / Pack': '40 ml',
        'Dosage Form': 'Cream',
        Category: 'Skin Care',
        'Target Skin / Hair Type': 'Acne-Prone Dehydrated Skin',
        'Key Active Ingredients': 'Niacinamide + Ceramides',
        'Primary Indication / Use': 'Moisturizes skin drying from acne treatments',
        'Pharmacist Counseling Tip': 'Apply twice daily after cleansing',
        'Image Filename': 'COS_001.jpg',
        'Manufacturer / Origin': 'Egypt',
        Batch: 'B1'
      },
      {
        'Product ID': 'COS_002',
        Brand: 'Hayah',
        'Sub-Line': 'Melatex',
        'Product Name': 'Melatex Lightening Cream',
        'Size / Pack': '50 ml',
        'Dosage Form': 'Cream',
        Category: 'Skin Care',
        'Target Skin / Hair Type': 'Hyperpigmented Skin',
        'Key Active Ingredients': 'Alpha Arbutin + Kojic Acid',
        'Primary Indication / Use': 'Dark spots & melasma',
        'Pharmacist Counseling Tip': 'Use sunscreen in the morning',
        'Image Filename': 'COS_002.jpg',
        'Manufacturer / Origin': 'Egypt',
        Batch: 'B1'
      },
      {
        'Product ID': 'COS_003',
        Brand: 'Vichy',
        'Sub-Line': 'Mineral 89',
        'Product Name': 'Mineral 89 Booster',
        'Size / Pack': '30 ml',
        'Dosage Form': 'Serum',
        Category: 'Skin Care',
        'Target Skin / Hair Type': 'All Skin Types',
        'Key Active Ingredients': 'Hyaluronic Acid 89%',
        'Primary Indication / Use': 'Skin barrier fortification',
        'Pharmacist Counseling Tip': 'Apply as first step on damp skin',
        'Image Filename': 'COS_003.jpg',
        'Manufacturer / Origin': 'France',
        Batch: 'B2'
      },
      {
        'Product ID': 'COS_004',
        Brand: 'Vichy',
        'Sub-Line': 'Mineral 89',
        'Product Name': 'Mineral 89 Booster',
        'Size / Pack': '50 ml',
        'Dosage Form': 'Serum',
        Category: 'Skin Care',
        'Target Skin / Hair Type': 'All Skin Types',
        'Key Active Ingredients': 'Hyaluronic Acid 89%',
        'Primary Indication / Use': 'Skin barrier fortification',
        'Pharmacist Counseling Tip': 'Apply as first step on damp skin',
        'Image Filename': 'COS_004.jpg',
        'Manufacturer / Origin': 'France',
        Batch: 'B2'
      },
      {
        'Product ID': 'COS_005',
        Brand: 'Vacation',
        'Sub-Line': 'Classic',
        'Product Name': 'Mineral 89 Booster',
        'Size / Pack': '50 ml',
        'Dosage Form': 'Serum',
        Category: 'Sun Protection',
        'Target Skin / Hair Type': 'All Skin Types',
        'Key Active Ingredients': 'Zinc Oxide',
        'Primary Indication / Use': 'UV Protection',
        'Pharmacist Counseling Tip': 'Reapply every 2 hours',
        'Image Filename': 'COS_005.jpg',
        'Manufacturer / Origin': 'USA',
        Batch: 'B3'
      }
    ];

    const plan = planImport(rows, emptyDb, { defaultCategory: 'cosmetic' });
    assertEq(plan.rejected.length, 0);
    assertEq(plan.conflicts.length, 0);
    assertEq(plan.newVariants.length, 5);
    assertEq(plan.newBrands.length, 4);

    const h1 = plan.newVariants[0];
    const h2 = plan.newVariants[1];
    assertEq(h1.brandName, 'Sebaclar Hydra Cream');
    assertEq(h2.brandName, 'Melatex Lightening Cream');
    assertEq(h1.cosmeticBrand, 'Hayah');
    assertEq(h1.subLine, 'Sebaclar');
    assertEq(h1.strength, '40 ml');
    assertEq(h1.broadCategory, 'Skin Care');
    assertEq(h1.targetType, 'Acne-Prone Dehydrated Skin');
    assertEq(h1.drugClass, 'Acne-Prone Dehydrated Skin');
    assertEq(h1.counselingTip, 'Apply twice daily after cleansing');
    assertEq(h1.manufacturer, 'Egypt');
    assertEq(h1.batch, 'B1');
    assertEq(h1.category, 'cosmetic');
    assertEq(plan.newVariants[4].broadCategory, 'Sun Protection');
    assertEq(COSMETIC_CATEGORIES.includes('Sun Protection'), true);
    assertEq(resolveBroadCategory({ category: 'cosmetic', drugClassLabel: 'Oily Scalp Anti-Dandruff' }), 'Hair Care');
  });

  test('Cosmetics DB: cosmeticBrand filter restricts quiz exclusively to selected brand with fallback distractors', () => {
    const items = [
      { id: 'c1', brandId: 'b1', brandName: 'Vacation Classic Lotion', cosmeticBrand: 'Vacation', subLine: 'Classic', broadCategory: 'Sun Protection', drugClassLabel: 'All Skin Types', targetType: 'All Skin Types', activeIngredient: 'Avobenzone + Octocrylene', indicationLabel: 'Broad spectrum SPF 50', counselingTip: 'Reapply every 2h', category: 'cosmetic', missing: [] },
      { id: 'c2', brandId: 'b2', brandName: 'Vacation Chardonnay Oil', cosmeticBrand: 'Vacation', subLine: 'Oil', broadCategory: 'Sun Protection', drugClassLabel: 'Dry Skin', targetType: 'Dry Skin', activeIngredient: 'Zinc Oxide SPF 30', indicationLabel: 'Sun glow & UV protection', counselingTip: 'Shake before use', category: 'cosmetic', missing: [] },
      { id: 'c3', brandId: 'b3', brandName: 'Sebaclar Gel', cosmeticBrand: 'Hayah', subLine: 'Sebaclar', broadCategory: 'Skin Care', drugClassLabel: 'Oily Acne Skin', targetType: 'Oily Acne Skin', activeIngredient: 'Salicylic Acid 2%', indicationLabel: 'Acne facial wash', counselingTip: 'Use AM & PM', category: 'cosmetic', missing: [] },
      { id: 'c4', brandId: 'b4', brandName: 'Clary Shampoo', cosmeticBrand: 'Hayah', subLine: 'Clary', broadCategory: 'Hair Care', drugClassLabel: 'Weak Falling Hair', targetType: 'Weak Falling Hair', activeIngredient: 'Biotin + Procapil', indicationLabel: 'Hair loss prevention', counselingTip: 'Leave 3 mins on scalp', category: 'cosmetic', missing: [] },
      { id: 'c5', brandId: 'b5', brandName: 'Anthelios UV Fluid', cosmeticBrand: 'La Roche-Posay', subLine: 'Anthelios', broadCategory: 'Sun Protection', drugClassLabel: 'Sensitive Skin', targetType: 'Sensitive Skin', activeIngredient: 'Mexoryl 400', indicationLabel: 'High UVA/UVB protection', counselingTip: 'Apply 15 mins before sun', category: 'cosmetic', missing: [] }
    ];

    const brandCounts = getCosmeticBrandCounts(items);
    assertEq(brandCounts.find((b) => b.brand === 'Vacation')?.count, 2);
    assertEq(brandCounts.find((b) => b.brand === 'Hayah')?.count, 2);

    const catCounts = getCosmeticCategoryCounts(items, 'Vacation');
    assertEq(catCounts.find((c) => c.category === 'Sun Protection')?.count, 2);
    assertEq(catCounts.find((c) => c.category === 'Hair Care')?.count, 0);

    const filteredLib = filterLibraryItems(items, { category: 'cosmetic', cosmeticBrand: 'Vacation' });
    assertEq(filteredLib.length, 2);
    assertEq(filteredLib.every((it) => it.cosmeticBrand === 'Vacation'), true);

    const tipSearch = filterLibraryItems(items, { category: 'cosmetic', query: 'Reapply every 2h' });
    assertEq(tipSearch.length, 1);
    assertEq(tipSearch[0].id, 'c1');

    const elig = checkEligibility(items, 'active_ingredient', { category: 'cosmetic', cosmeticBrand: 'Vacation' });
    assertEq(elig.eligible.length, 2);

    const batch = generateQuizBatch(items, { mode: 'active_ingredient', category: 'cosmetic', cosmeticBrand: 'Vacation', batchSize: 10, lang: 'en', rng: () => 0.42 });
    assertEq(batch.questions.length, 2);
    for (const q of batch.questions) {
      assertEq(q.cosmeticBrand, 'Vacation');
      assertEq(q.options.length, 4);
      assertEq(new Set(q.options).size, 4);
      assertEq(Boolean(q.counselingTip), true);
    }

    const clsBatch = generateQuizBatch(items, { mode: 'drug_class', category: 'cosmetic', cosmeticBrand: 'Vacation', batchSize: 10, lang: 'en', rng: () => 0.42 });
    assertEq(clsBatch.questions.length, 2);
    assertEq(clsBatch.questions[0].prompt, 'What is the target skin / hair type for this product?');
    assertEq(clsBatch.questions.every((q) => q.cosmeticBrand === 'Vacation'), true);

    const flashBatch = generateQuizBatch(items, { mode: 'flashcards', category: 'cosmetic', cosmeticBrand: 'Vacation', batchSize: 10, lang: 'ar' });
    assertEq(flashBatch.questions.length, 2);
    assertEq(flashBatch.questions.every((q) => q.cosmeticBrand === 'Vacation' && q.kind === 'flashcard'), true);
  });

  test('Hosted static image URL resolver handles medicines, cosmetics, encoding, casing, and isBlobUrl', () => {
    assertEq(resolveStaticImageUrl('Panadol_500.webp', 'drug'), './images/medicines/Panadol_500.webp');
    assertEq(resolveStaticImageUrl('Panadol 500.webp'), './images/medicines/Panadol%20500.webp');
    assertEq(resolveStaticImageUrl('C:\\pics\\Classic_Lotion.webp', 'cosmetic'), './images/cosmetics/Classic_Lotion.webp');
    assertEq(resolveStaticImageUrl('folder/Vichy_Mineral89.webp', 'cosmetic'), './images/cosmetics/Vichy_Mineral89.webp');
    assertEq(resolveStaticImageUrl(''), null);
    assertEq(resolveStaticImageUrl('   ', 'cosmetic'), null);
    assertEq(isBlobUrl('blob:https://example.org/123'), true);
    assertEq(isBlobUrl('./images/medicines/a.webp'), false);
    assertEq(isBlobUrl(null), false);
  });

  test('Cosmetics Routine AI: filterCosmeticCandidates filters strictly to cosmetics, respects brand & scope, and caps large catalogs', () => {
    assertEq(ROUTINE_PROFILES.length, 7);
    assertEq(ROUTINE_SCOPES.length, 7);

    const catalog = [
      { id: 'd1', category: 'drug', brandName: 'Panadol', dosageForm: 'Tablets', activeIngredient: 'Paracetamol', broadCategory: 'Analgesics & Anti-inflammatories' },
      { id: 'c1', category: 'cosmetic', cosmeticBrand: 'Hayah', brandName: 'Sebaclar Foaming Wash', dosageForm: 'Gel Cleanser', broadCategory: 'Skin Care', targetType: 'Oily & Acne-Prone Skin', activeIngredient: 'Salicylic Acid 2%', indicationLabel: 'Acne facial cleanser', counselingTip: 'Wash twice daily' },
      { id: 'c2', category: 'cosmetic', cosmeticBrand: 'Hayah', brandName: 'Sebaclar Hydra Cream', dosageForm: 'Cream', broadCategory: 'Skin Care', targetType: 'Acne-Prone Skin', activeIngredient: 'Ceramides + Panthenol', indicationLabel: 'Soothing acne moisturizer', counselingTip: 'Apply after cleanser' },
      { id: 'c3', category: 'cosmetic', cosmeticBrand: 'La Roche-Posay', brandName: 'Anthelios Oil Control Fluid SPF 50+', dosageForm: 'Fluid', broadCategory: 'Sun Protection', targetType: 'Oily Skin', activeIngredient: 'Mexoryl 400 + Airlicium', indicationLabel: 'Broad spectrum matte sunscreen', counselingTip: 'Reapply every 2 hours' },
      { id: 'c4', category: 'cosmetic', cosmeticBrand: 'La Roche-Posay', brandName: 'Effaclar Duo+ Serum', dosageForm: 'Serum', broadCategory: 'Skin Care', targetType: 'Acne-Prone Skin', activeIngredient: 'Niacinamide + Salicylic Acid', indicationLabel: 'Anti-blemish treatment', counselingTip: 'Use at night' },
      { id: 'c5', category: 'cosmetic', cosmeticBrand: 'Vichy', brandName: 'Dercos Energy+ Shampoo', dosageForm: 'Shampoo', broadCategory: 'Hair Care', targetType: 'Hair Loss & Thinning', activeIngredient: 'Aminexil + Niacinamide', indicationLabel: 'Anti-hair loss shampoo', counselingTip: 'Massage scalp for 2 minutes' },
      { id: 'c6', category: 'cosmetic', cosmeticBrand: 'La Roche-Posay', brandName: 'Pigmentclar Eye Contour', dosageForm: 'Eye Cream', broadCategory: 'Skin Care', targetType: 'Dark Circles', activeIngredient: 'Caffeine + PhE-Resorcinol', indicationLabel: 'Dark circles eye contour', counselingTip: 'Tap gently around eyes' }
    ];

    // Drugs are never included
    const cleansers = filterCosmeticCandidates(catalog, { profile: 'acne_prone', scope: 'cleanser' });
    assertEq(cleansers.some((x) => x.id === 'd1'), false);
    assertEq(cleansers[0].id, 'c1');

    // Sunscreen scope prioritizes Sun Protection
    const spfs = filterCosmeticCandidates(catalog, { profile: 'oily_combo', scope: 'sunscreen' });
    assertEq(spfs.length, 1);
    assertEq(spfs[0].id, 'c3');

    // Brand restriction restricts strictly to selected brand
    const hayahOnly = filterCosmeticCandidates(catalog, { profile: 'acne_prone', scope: 'full_routine', cosmeticBrand: 'Hayah' });
    assertEq(hayahOnly.length, 2);
    assertEq(hayahOnly.every((x) => x.cosmeticBrand === 'Hayah'), true);

    // Hair loss profile + shampoo_hair picks hair product first
    const hair = filterCosmeticCandidates(catalog, { profile: 'hair_loss', scope: 'shampoo_hair' });
    assertEq(hair[0].id, 'c5');

    // Full skin routine includes cleanser, serum, moisturizer, sunscreen, and excludes hair shampoo
    const fullSkin = filterCosmeticCandidates(catalog, { profile: 'acne_prone', scope: 'full_routine' });
    assertEq(fullSkin.some((x) => x.id === 'c1'), true);
    assertEq(fullSkin.some((x) => x.id === 'c2'), true);
    assertEq(fullSkin.some((x) => x.id === 'c3'), true);
    assertEq(fullSkin.some((x) => x.id === 'c4'), true);
    assertEq(fullSkin.some((x) => x.id === 'c5'), false);

    // Large catalog is capped at MAX_ROUTINE_CANDIDATES (45)
    const big = Array.from({ length: 120 }, (_, i) => ({
      id: `bulk_${i}`,
      category: 'cosmetic',
      cosmeticBrand: 'BrandX',
      brandName: i % 4 === 0 ? `Wash ${i}` : i % 4 === 1 ? `Cream ${i}` : i % 4 === 2 ? `SPF 50 Fluid ${i}` : `Serum ${i}`,
      dosageForm: i % 4 === 0 ? 'Gel Cleanser' : i % 4 === 1 ? 'Moisturizing Cream' : i % 4 === 2 ? 'Sunscreen Fluid' : 'Serum',
      broadCategory: i % 4 === 2 ? 'Sun Protection' : 'Skin Care',
      targetType: 'Oily Skin',
      activeIngredient: 'Niacinamide'
    }));
    const capped = filterCosmeticCandidates(big, { profile: 'oily_combo', scope: 'full_routine' });
    assertEq(capped.length <= MAX_ROUTINE_CANDIDATES, true);
    assertEq(capped.length, MAX_ROUTINE_CANDIDATES);
  });

  test('Cosmetics Routine AI: buildCosmeticsRoutinePrompt and parseCosmeticsRoutineResponse strictly reject hallucinated products', () => {
    const candidates = [
      { id: 'c1', category: 'cosmetic', cosmeticBrand: 'Hayah', subLine: 'Sebaclar', brandName: 'Sebaclar Foaming Wash', dosageForm: 'Gel Cleanser', activeIngredient: 'Salicylic Acid 2%', indicationLabel: 'Acne wash', counselingTip: 'Rinse with lukewarm water' },
      { id: 'c3', category: 'cosmetic', cosmeticBrand: 'La Roche-Posay', subLine: 'Anthelios', brandName: 'Anthelios Oil Control SPF 50+', dosageForm: 'Fluid', activeIngredient: 'Mexoryl 400', indicationLabel: 'Sun protection', counselingTip: 'Reapply every 2 hours' }
    ];

    const prompt = buildCosmeticsRoutinePrompt({
      profile: 'acne_prone',
      scope: 'full_routine',
      cosmeticBrand: '',
      notes: 'fragrance-free',
      candidates,
      lang: 'en'
    });
    assertEq(prompt.systemInstruction.includes('ONLY recommend products'), true);
    assertEq(prompt.userPrompt.includes('Sebaclar Foaming Wash'), true);
    assertEq(prompt.userPrompt.includes('fragrance-free'), true);

    // Mixed response with 2 valid candidates + 1 hallucinated external product inside markdown JSON fences
    const rawMixed = '```json\n' + JSON.stringify({
      title: 'Acne-Prone AM Routine',
      summary: 'Simple oil-control plan from your catalog.',
      sections: [
        {
          heading: 'Morning Routine (AM)',
          items: [
            { id: 'c1', brandName: 'Sebaclar Foaming Wash', step: 'Cleanser', why: 'Salicylic acid clears pores.', tip: 'Massage gently for 30s.' },
            { id: 'fake_999', brandName: 'Invented Miracle Cream', step: 'Moisturizer', why: 'Hallucinated item', tip: 'Should be dropped' },
            { id: '', brandName: 'Anthelios Oil Control SPF 50+', step: 'Sunscreen', why: 'Matte UV protection.', tip: '' }
          ]
        },
        {
          heading: 'Hallucinated Section',
          items: [
            { id: 'ext_1', brandName: 'External Brand X', step: 'Serum', why: 'Not in DB', tip: 'Drop me' }
          ]
        }
      ],
      generalNote: 'Patch test before use.'
    }) + '\n```';

    const parsed = parseCosmeticsRoutineResponse(rawMixed, candidates);
    assertEq(parsed.ok, true);
    assertEq(parsed.matchedCount, 2);
    assertEq(parsed.rejectedCount, 2);
    assertEq(parsed.routine.sections.length, 1);
    assertEq(parsed.routine.sections[0].items.length, 2);
    assertEq(parsed.routine.sections[0].items[0].id, 'c1');
    assertEq(parsed.routine.sections[0].items[0].cosmeticBrand, 'Hayah');
    assertEq(parsed.routine.sections[0].items[1].id, 'c3');
    assertEq(parsed.routine.sections[0].items[1].tip, 'Reapply every 2 hours'); // fallback to candidate counselingTip

    // Pure hallucination response must fail cleanly
    const rawHallucinated = JSON.stringify({
      title: 'Bad Routine',
      summary: 'None in catalog',
      sections: [{ heading: 'AM', items: [{ id: 'nope', brandName: 'Nonexistent Wash', step: 'Cleanser', why: '...', tip: '...' }] }]
    });
    const failed = parseCosmeticsRoutineResponse(rawHallucinated, candidates);
    assertEq(failed.ok, false);
    assertEq(failed.rejectedCount, 1);
  });

  test('Generic Equivalents & Therapeutic Alternatives helpers exclude same brand/ingredient and avoid broad false positives', () => {
    const drugs = [
      { id: 'd1', category: 'drug', brandName: 'Crestor', strength: '10 mg', dosageForm: 'Tablets', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd2', category: 'drug', brandName: 'Crestor', strength: '20 mg', dosageForm: 'Tablets', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd3', category: 'drug', brandName: 'Cholerose', strength: '10 mg', dosageForm: 'Tablets', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd4', category: 'drug', brandName: 'Cholerose', strength: '20 mg', dosageForm: 'Tablets', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd5', category: 'drug', brandName: 'Rosuvast', strength: '10 mg', dosageForm: 'Tablets', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd6', category: 'drug', brandName: 'Lipitor', strength: '20 mg', dosageForm: 'Tablets', activeIngredient: 'Atorvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd7', category: 'drug', brandName: 'Ator', strength: '20 mg', dosageForm: 'Tablets', activeIngredient: 'Atorvastatin', drugClassLabel: 'Statin (HMG-CoA Reductase)', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd8', category: 'drug', brandName: 'Concor', strength: '5 mg', dosageForm: 'Tablets', activeIngredient: 'Bisoprolol', drugClassLabel: 'Beta Blocker', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd9', category: 'drug', brandName: 'Augmentin', strength: '1 g', dosageForm: 'Tablets', activeIngredient: 'Amoxicillin + Clavulanic acid', drugClassLabel: 'Antibiotic (Penicillin)', broadCategory: 'Antibiotics & Anti-infectives' },
      { id: 'd10', category: 'drug', brandName: 'Zithromax', strength: '500 mg', dosageForm: 'Tablets', activeIngredient: 'Azithromycin', drugClassLabel: 'Antibiotic (Macrolide)', broadCategory: 'Antibiotics & Anti-infectives' },
      { id: 'c1', category: 'cosmetic', brandName: 'Cosmetic Rosuva', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', broadCategory: 'Skin Care' }
    ];

    // 1. findDistinctBrandEquivalents excludes Crestor 20 mg, excludes cosmetic, and deduplicates Cholerose
    const eqs = findDistinctBrandEquivalents(drugs[0], drugs);
    assertEq(eqs.map((x) => x.brandName).join(','), 'Cholerose,Rosuvast');

    // 2. findTherapeuticAlternatives for Crestor matches Ator & Lipitor (different active ingredient, same Statin class),
    // excludes same active ingredient (Cholerose, Rosuvast, Crestor 20 mg), and excludes Concor (Beta Blocker in same broadCategory)
    const alts = findTherapeuticAlternatives(drugs[0], drugs);
    assertEq(alts.map((x) => x.brandName).join(','), 'Ator,Lipitor');

    // 3. Overly broad prefix "Antibiotic" does NOT falsely match Penicillin with Macrolide
    const abxAlts = findTherapeuticAlternatives(drugs[8], drugs);
    assertEq(abxAlts.length, 0);
  });

  test('Quiz modes generic_equivalents and therapeutic_alternatives generate 1 exact answer and 3 strictly unambiguous distractors', () => {
    const items = [
      { id: 'd1', brandId: 'b1', category: 'drug', brandName: 'Crestor', strength: '10 mg', dosageForm: 'Tablets', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd2', brandId: 'b1', category: 'drug', brandName: 'Crestor', strength: '20 mg', dosageForm: 'Tablets', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd3', brandId: 'b2', category: 'drug', brandName: 'Cholerose', strength: '10 mg', dosageForm: 'Tablets', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd4', brandId: 'b3', category: 'drug', brandName: 'Rosuvast', strength: '10 mg', dosageForm: 'Tablets', activeIngredient: 'Rosuvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd5', brandId: 'b4', category: 'drug', brandName: 'Lipitor', strength: '20 mg', dosageForm: 'Tablets', activeIngredient: 'Atorvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd6', brandId: 'b5', category: 'drug', brandName: 'Zocor', strength: '20 mg', dosageForm: 'Tablets', activeIngredient: 'Simvastatin', drugClassLabel: 'Statin', broadCategory: 'Cardiovascular & Blood' },
      { id: 'd7', brandId: 'b6', category: 'drug', brandName: 'Panadol', strength: '500 mg', dosageForm: 'Tablets', activeIngredient: 'Paracetamol', drugClassLabel: 'Analgesic', broadCategory: 'Analgesics, NSAIDs & Musculoskeletal' },
      { id: 'd8', brandId: 'b7', category: 'drug', brandName: 'Nexium', strength: '40 mg', dosageForm: 'Tablets', activeIngredient: 'Esomeprazole', drugClassLabel: 'Proton Pump Inhibitor', broadCategory: 'GIT & Digestive' },
      { id: 'd9', brandId: 'b8', category: 'drug', brandName: 'Augmentin', strength: '1 g', dosageForm: 'Tablets', activeIngredient: 'Amoxicillin + Clavulanic acid', drugClassLabel: 'Penicillin', broadCategory: 'Antibiotics & Anti-infectives' },
      { id: 'd10', brandId: 'b9', category: 'drug', brandName: 'Glucophage', strength: '500 mg', dosageForm: 'Tablets', activeIngredient: 'Metformin', drugClassLabel: 'Biguanide', broadCategory: 'Endocrine & Diabetes' },
      { id: 'c1', brandId: 'bc1', category: 'cosmetic', brandName: 'Sebaclar Wash', cosmeticBrand: 'Hayah', activeIngredient: 'Salicylic Acid', broadCategory: 'Skin Care' }
    ];

    // Cosmetics scope returns 0 eligible for both drug-only modes
    assertEq(checkEligibility(items, 'generic_equivalents', { category: 'cosmetic' }).eligible.length, 0);
    assertEq(checkEligibility(items, 'therapeutic_alternatives', { category: 'cosmetic' }).eligible.length, 0);

    // Generic Equivalents quiz: exactly 1 option has same active ingredient, 3 distractors have different active ingredients
    const eqBatch = generateQuizBatch(items, { mode: 'generic_equivalents', category: 'drug', batchSize: 10, lang: 'en', rng: () => 0.31 });
    assertEq(eqBatch.questions.length > 0, true);
    const byBrand = new Map(items.filter((i) => i.category === 'drug').map((i) => [i.brandName, i]));
    for (const q of eqBatch.questions) {
      assertEq(q.facet, 'equivalents');
      assertEq(q.options.length, 4);
      assertEq(new Set(q.options).size, 4);
      assertEq(q.prompt, 'Which of the following is a generic equivalent (same active ingredient) for this drug?');
      const targetIng = normalizeIngredientKey(q.activeIngredient);
      const matchingOpts = q.options.filter((opt) => normalizeIngredientKey(byBrand.get(opt)?.activeIngredient) === targetIng);
      assertEq(matchingOpts.length, 1);
      assertEq(matchingOpts[0], q.answer);
      assertEq(Boolean(q.revealDetail?.activeIngredient), true);
    }

    // Therapeutic Alternatives quiz: exactly 1 option is in same drug class with different active ingredient,
    // and 0 distractors share class, broadCategory/family, or active ingredient
    const altBatch = generateQuizBatch(items, { mode: 'therapeutic_alternatives', category: 'drug', batchSize: 10, lang: 'ar', rng: () => 0.27 });
    assertEq(altBatch.questions.length > 0, true);
    for (const q of altBatch.questions) {
      assertEq(q.facet, 'alternatives');
      assertEq(q.options.length, 4);
      assertEq(new Set(q.options).size, 4);
      assertEq(q.prompt, 'أي من الأدوية التالية يُعد بديلاً علاجياً (مادة فعالة مختلفة من نفس التصنيف الدوائي) لهذا الدواء؟');
      const targetItem = items.find((it) => it.id === q.variantId);
      const targetIng = normalizeIngredientKey(targetItem.activeIngredient);
      const targetClass = targetItem.drugClassLabel;
      const targetBroad = targetItem.broadCategory;
      const correctObj = byBrand.get(q.answer);
      assertEq(correctObj.drugClassLabel, targetClass);
      assertEq(normalizeIngredientKey(correctObj.activeIngredient) !== targetIng, true);
      const distractors = q.options.filter((o) => o !== q.answer);
      assertEq(distractors.length, 3);
      for (const dOpt of distractors) {
        const dObj = byBrand.get(dOpt);
        assertEq(dObj.drugClassLabel !== targetClass, true);
        assertEq(dObj.broadCategory !== targetBroad, true);
        assertEq(normalizeIngredientKey(dObj.activeIngredient) !== targetIng, true);
      }
      assertEq(q.revealDetail.drugClassLabel, targetClass);
      assertEq(q.revealDetail.targetActiveIngredient, targetItem.activeIngredient);
      assertEq(q.revealDetail.alternativeActiveIngredient, correctObj.activeIngredient);
    }
  });

  test('Hosted & manual MED_ imports never misclassify drugs as cosmetics or drop multi-SKU MED_ rows', () => {
    const emptyDb = { brands: [], variants: [], classes: [], indications: [] };
    const medRows = [
      {
        'Medicine ID': 'MED_2800',
        'Brand Name': 'Acetylcysteine',
        Strength: '200 mg',
        'Dosage Form': 'Sachets',
        'Active Ingredient': 'Acetylcysteine',
        'Drug Class': 'Mucolytic',
        Category: 'Respiratory',
        'Pharmacist Counseling Tip': 'Dissolve in water after meals',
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
        Category: 'Skin Care',
        'Sub-Line': 'Effervescent',
        'Image Filename': 'MED_2802.webp'
      }
    ];

    // Strict hosted medicines import: all 3 stay strictly drug, zero dropped or conflicted
    const strictPlan = planImport(medRows, emptyDb, {
      defaultCategory: 'drug',
      mode: 'merge',
      strictCategory: true,
      allowMultiSkuBrandCodes: true
    });
    assertEq(strictPlan.rejected.length, 0);
    assertEq(strictPlan.conflicts.length, 0);
    assertEq(strictPlan.duplicatesSkipped, 0);
    assertEq(strictPlan.newVariants.length, 3);
    assertEq(strictPlan.newVariants.every((v) => v.category === 'drug'), true);
    assertEq(new Set(strictPlan.newVariants.map((v) => v.dedupeKey)).size, 3);

    // Manual import with defaultCategory='drug' also keeps MED_ rows in drug & keeps multi-SKU variants
    const manualPlan = planImport(medRows, emptyDb, { defaultCategory: 'drug', mode: 'merge' });
    assertEq(manualPlan.conflicts.length, 0);
    assertEq(manualPlan.newVariants.length, 3);
    assertEq(manualPlan.newVariants.every((v) => v.category === 'drug'), true);
  });
}
import { DICT, getLang, setLang, toggleLang, t } from '../src/ui/i18n/i18n.js';
import { getModeLabel, getQuestionPrompt, localizeQuizOption } from '../src/domain/quiz.js';
import { applyMistakeAttempt, sortMistakesForReview } from '../src/domain/mistakes.js';
import { findGenericAlternatives } from '../src/domain/search.js';
import { buildProgressPayload, validateProgressPayload, planProgressRestore } from '../src/domain/progressBackup.js';
