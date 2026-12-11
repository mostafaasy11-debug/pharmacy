# PROGRESS.md — سجل تقدم بناء PharmTrainer

## الحالة الحالية
- **الإصدار الحالي:** v8.0.0
- **المسار المعتمد:** Tier B (Zero-Build Static PWA)

## v8.0.0 — الترقية الشاملة (5 مراحل)
- **1. الأداء والتخزين (Phase 1):** فصل مخزن النصوص `drugs` ومخزن الصور `images` في IndexedDB، التحميل الكسول للصور مع تحرير الذاكرة (`URL.revokeObjectURL`)، الضغط التلقائي عند استيراد ZIP إلى `400×400 WebP`، الترقيم التدريجي (Infinite Scroll) مع تبطئة البحث `250ms`، وتخزين أزواج `lasaCache` مسبقاً.
- **2. إدارة البيانات واكتمال الأصناف (Phase 2):** استيراد `.xlsx` و`.json` مع خياري الاستبدال الكامل أو الدمج (`Replace All / Merge`)، قراءة ملفات `.zip` بمجلد فرعي أو بدونه، زر مسح جميع البيانات (`Clear All Data`) في الإعدادات، وجعل التركيز (`strength`) اختيارياً في حساب الاكتمال.
- **3. نظام جودة الصور (Phase 3):** زر الإبلاغ أوفلاين والاستبدال الفوري للصور من الكاميرا/المعرض مع رابط بحث Google Images وقائمة «صور تحتاج تصحيح»، ومدقق الصور بالذكاء الاصطناعي عبر مفتاح Gemini (`imageAuditorService.js`) مع تخزين مؤقت لحالة الصور ومعالجة `429` بالتأخير الأسي.
- **4. الواجهة ثنائية اللغة (Phase 4):** نظام ترجمة متكامل (`ar.js` / `en.js` / `i18n.js`) مع تبديل تلقائي لاتجاه الصفحة `RTL/LTR` مع الحفاظ على `dir="ltr"` للمصطلحات الطبية والإنجليزية.
- **5. ميزات الدراسة المتقدمة (Phase 5):** بنك الأخطاء والتكرار المتباعد (`1d → 3d → 7d` والحذف التلقائي بعد إجابتين صحيحتين متتاليتين)، وضع البطاقات السريعة (Flashcards Flip/Swipe)، البدائل المثيلة الفورية (`Same Active Ingredient`)، لوحة الإتقان عبر التصنيفات الـ 12 وسلسلة الأيام وأضعف 3 تصنيفات، الملاحظات الشخصية والمفضلة (`⭐ Bookmarks`)، والنسخ الاحتياطي/الاستعادة الخفيف للتقدم (`JSON`).
- **6. قاعدة مستحضرات التجميل واختبارات البراند (Cosmetics DB v3):** دعم الأعمدة الـ 14 كاملة (`Product ID`, `Brand`, `Sub-Line`, `Product Name`, `Size / Pack`, `Dosage Form`, `Category`, `Target Skin / Hair Type`, `Key Active Ingredients`, `Primary Indication / Use`, `Pharmacist Counseling Tip`, `Image Filename`, `Manufacturer / Origin`, `Batch`) وفصل المنتجات بنفس الشركة، دعم ملفات الإكسيل متعددة الأوراق و`COSMETIC_CATEGORIES`، وفلتر `Filter by Cosmetic Brand` في التدريب والمكتبة مع عرض نصيحة الصيدلي والخط الفرعي ونوع البشرة/الشعر.
- **7. التحميل التلقائي لقواعد البيانات والصور المستضافة (Hosted Catalogs & Static Images):** دمج `seedHostedCatalogsIfNeeded()` عند بدء التشغيل مع تتبّع بصمة الملفات وزر **مزامنة / إعادة تحميل الكتالوج المدمج** في الإعدادات لاستيراد `./data/medicines.json` و`./data/cosmetics.json` تلقائياً وبصمت عند الغياب (`404`)، وتحميل الصور الثابتة من `./images/medicines/` و`./images/cosmetics/` مع أولوية IndexedDB وحماية `revokeBlobUrl()` وجلب الصور لمدقق Gemini Vision، مع تخزين `./data/*.json` بنمط Network-First (`pharmtrainer-data-v1`) والصور عند الطلب بنمط Cache-First (`pharmtrainer-images-v1`) في `sw.js` دون تضخيم قائمة الـ precache الأساسية.
- **8. مُقترِح روتين ومنتجات الكوزمتكس بالذكاء الاصطناعي (Cosmetics Routine AI):** إضافة وحدة `src/domain/cosmeticsRoutine.js` لترشيح وتصفية حتى 45 منتجاً من قاعدة الكوزمتكس المحلية حسب نوع البشرة/الشعر (`7` ملفات)، ونطاق الطلب (`7` خيارات من الروتين الصباحي/المسائي الكامل حتى خطوة واحدة)، وفلتر البراند؛ مع دالة `generateCosmeticsRoutine()` في `aiService.js` بوضع JSON صارم وتحقق كامل عبر `parseCosmeticsRoutineResponse()` لرفض أي منتج غير موجود بالقاعدة المحلية، وواجهة مدمجة في المساعد الذكي واختصار `✨ روتين بالـ AI` في مكتبة الكوزمتكس مع زر «فتح في المكتبة» لكل منتج.
- **9. وضعا اختبار المثائل والبدائل العلاجية (`generic_equivalents` & `therapeutic_alternatives`):** إضافة `findDistinctBrandEquivalents()` و`findTherapeuticAlternatives()` في `src/domain/search.js` مع استبعاد نفس البراند وتجنب المطابقات العريضة الخاطئة، ودمج الوضعين في `src/domain/quiz.js` (بما يشمل التدريب المختلط ومراجعة الأخطاء وفحوصات التأهل السريعة بـ 3 مشتتات غير ملتبسة)، وتعطيلهما مع ملاحظة واضحة عند اختيار نطاق الكوزمتكس، وعرض شرح ما بعد الإجابة (المادة الفعالة المشتركة، مقارنة المادتين الفعالتين، وبقية المثائل/البدائل في المكتبة) وتحديث إحصائيات الأداء.

## v7.5.0 — تطبيق وثيقة تعديلات الكود والواجهة الكاملة (7 محاور)
- **1. استقرار التطبيق والكاش (`sw.js` + `src/bootGuard.js`):** استراتيجية Network-First لملفات التطبيق الأساسية (HTML/JS/CSS) مع مهلة أمان 2.5 ثانية لتنظيف الكاش التالف تلقائياً دون تعليق على شاشة التحميل الرمادية.
- **2. إصلاح المكتبة والبحث الفوري والربط المباشر (`library.js`):** البحث الفوري يحدّث قائمة الأدوية موضعياً دون فقدان التركيز أو إغلاق لوحة المفاتيح؛ الربط المباشر (Deep Link `#library?item=...`) يفتح بطاقة الدواء مباشرة من شاشة التدريب أو مراجعة الامتحان؛ شارة واضحة لـ «يحفظ في الثلاجة» في المكتبة والتدريب.
- **3. اعتماد الصنف كمكتمل يدوياً (`forceComplete`):** خيار «اعتماد الصنف كمكتمل وإدخاله للتدريب (تجاهل النواقص)» في نافذة التعديل ومباشرة داخل بطاقات «استكمال النواقص» للأدوية المركبة والفيتامينات.
- **4. إصلاحات التخطيط والـ RTL/LTR:** منع التمرير الأفقي، زيادة الهامش السفلي فوق شريط التنقل مع تمرير تلقائي لبطاقة النتيجة، التفاف النصوص الطويلة داخل الأزرار والبطاقات (`overflow-wrap: anywhere`)، وعزل النصوص الإنجليزية بـ `dir="ltr"`.
- **5. وضع الامتحان (`Exam Mode`):** انتقال فوري تلقائي للسؤال التالي فور الإجابة دون انتظار أو تمرير، وتقرير مراجعة شامل في النهاية يعرض النسبة، الأخطاء مع إجابتك والإجابة الصحيحة، وزر «فتح في المكتبة» لكل دواء.
- **6. تحسين أوضاع التدريب:** توليد تلقائي لأزواج `LASA` عبر تشابه الجذور والبادئة ومسافة التحرير حتى مع تفعيل فلتر التصنيف؛ تنويع المشتتات من عائلات دوائية مختلفة تماماً؛ وتطوير وضع استرجاع الأسماء التجارية ليقبل اسماً واحداً صحيحاً بمطابقة تقريبية ويعرض البدائل الأخرى في المكتبة.
- **7. إعادة هيكلة فلتر التصنيف (`BROAD_CATEGORIES`):** إضافة `domain/categories.js` بالمجموعات الصيدلانية الـ 12 العملية مع استنتاج تلقائي ذكي من التصنيف الدقيق (`Drug Class`) مع الإبقاء على التصنيف الدقيق للعرض والأسئلة.

## v7.4.0 — تطوير قسم الاختبارات (Testing Mode)
- **عرض صورة العلبة بجانب الاسم التجاري:** أسئلة المجموعة الدوائية (`drug_class`)، ودواعي الاستعمال (`brand_to_indication`)، والمادة الفعالة (`active_ingredient`)، وأدوية الثلاجة تعرض الآن الاسم التجاري وبجانبه صورة العلبة معاً (مع إمكانية التكبير بالضغط على الصورة) للربط البصري بين شكل العلبة ومعلومات الدواء.
- **وضع مستقل للمادة الفعالة (`active_ingredient`):** اختبار مباشر للمادة الفعالة مع مشتتات ذكية وعدم تكرار الاختيارات.
- **إلغاء سؤال تخمين الاسم التجاري من صورة العلبة واستبداله:** لأن الاسم التجاري مكتوب على العلبة في الصورة، أُلغي سؤال «ما الاسم التجاري للعبوة؟» واستُبدل في وضع `image` بسؤال يطلب تحديد **المادة الفعالة (Active Ingredient)** أو **الاستخدام الرئيسي (Indication)** من صورة العبوة.

## v7.3.0 — الإنهاء والتقوية
- **تشفير مفتاح Gemini بكلمة مرور:** `data/secretBox.js` (PBKDF2-SHA256 250k ← AES-GCM). من الإعدادات يمكن «حماية المفتاح»؛ يُحذف المفتاح الصريح من التخزين ويُفتح في الذاكرة فقط بعد إدخال كلمة المرور (يُقفل عند إعادة تحميل الصفحة). النسخ الاحتياطي يتعامل مع `apiKeyEnc` (لا يُصدَّر المفتاح الصريح افتراضياً).
- **تصحيح الإجابة المكتوبة بالذكاء الاصطناعي:** زر «اسأل الذكاء الاصطناعي» في شاشة التغذية الراجعة (إجابة مكتوبة/صوتية خاطئة) عند تفعيل خيار `trainingCheckEnabled` (كان الخيار موجوداً بلا استخدام).
- **مسافة التحرير:** `editDistance` صار Damerau/OSA (تبديل حرفين متجاورين = خطأ واحد) فيحسب «Catafalm» ≈ «Cataflam» خطأً واحداً.
- **تقسيم `training.js`:** إلى `training.js` (موجّه) + `trainingState.js` + `trainingSetup.js` + `trainingSession.js` + `trainingSummary.js`.
- **قيود الفهارس الفريدة:** `getByIndex()` في `db.js`؛ `saveVariant` يعيد استخدام الصورة نفسها (SHA-256) بدل رفع خطأ `ConstraintError`؛ `planMerge` يبحث عن التوائم بين الصفوف المحذوفة منطقياً أيضاً.
- **اختبارات الخدمات:** `tests/services.mjs` (19 اختباراً: الحفظ/التكرار/الحذف/الاستيراد/التدريب/النسخ الاحتياطي/التشفير) تعمل على المخزن الذي في الذاكرة. تنبيه: هذا المخزن لا يفرض الفهارس الفريدة، لذلك تُختبر في المتصفح (`MANUAL_TESTS.md`).
- **CI:** `.github/workflows/ci.yml` (فحص الـ imports، الاختبارات، والتأكد أن `sw.js` محدّث بعد `npm run build`).
- **إتاحة الاستخدام:** حلقات تركيز واضحة `:focus-visible` وحد أدنى 44px لأزرار اللمس الصغيرة.

## v7.2.0 — ميزات جديدة
- **وضع LASA (تفريق الأسماء المتشابهة):** `domain/lasa.js` يجد أسماء متشابهة لأدوية **مثبت أنها مختلفة** (المادة الفعالة معروفة ولا تشترك في كلمة)؛ السؤال يعرض المادة الفعالة ويطلب اختيار الاسم الصحيح بين الأسماء المتشابهة. يعمل أيضاً ضمن التدريب المختلط ونقاط الضعف.
- **بحث عربي:** `normalizeSearch` (يُستخدم للبحث فقط وليس لمفاتيح الهوية) يوحّد الهمزات والتشكيل والتاء المربوطة والياء والأرقام العربية في المكتبة وفي مُختار المساعد.
- **المساعد:** مطابقة الأدوية المذكورة في السؤال صارت بالكلمة الكاملة أو بدايتها (3 أحرف+) أو بخطأ حرف واحد، بدل `includes` العشوائي.
- **الإحصائيات:** عرض اسم وضع الجلسة بالعربية بدل المعرّف.

## v7.1.0 — إصلاحات المراجعة
- **أمان:** إصلاح XSS في شاشات الإدارة/الاستيراد (`manage.js`, `importView.js`)؛ دالة `esc()` موحّدة في `ui/utils/html.js`؛ `showToast` صار يستخدم `textContent`؛ عناوين النوافذ والمعرّفات تُهرَّب.
- **اختبارات:** صفحة `tests/run.html` كانت معطّلة (وسم `</script>` داخل نص)؛ نُقلت الحالات إلى `tests/cases.js` وتعمل في المتصفح وفي Node (`npm test`) — 22 اختباراً.
- **تطبيع الوحدات:** إصلاح `1 gm` ← `1g` ودعم `µg/mcg` و`%`؛ ترحيل تلقائي لمفاتيح منع التكرار القديمة (`rekeyVariantsIfNeeded`).
- **الصور:** تصغير تلقائي عند الاستيراد (JPEG ≤1024px + مصغّرة)، حفظ MIME الصحيح، ورفع/استبدال صورة من نموذج التعديل.
- **الأداء:** `getOne()` بدل `getAll()` لجلب الصورة وبطاقة SRS.
- **النسخ الاحتياطي:** دمج ذكي (`planMerge`) بدون تكرار ومع إعادة ربط المحاولات والبطاقات، وأحدث تعديل يفوز، والإعدادات المحلية لها الأولوية؛ حفظ المصغّرات وMIME؛ رقم الإصدار من `version.js`.
- **SRS:** تقييم «easy» حسب السرعة لأسئلة الاختيار فقط (`rateAnswer`).
- **PWA:** `scripts/build-sw.mjs` يولّد قائمة الملفات واسم الكاش تلقائياً (بصمة المحتوى)؛ إعادة تحميل الصفحة فقط عند ضغط المستخدم «تحديث»؛ بديل `index.html` للتنقل فقط.

## ما تم إنجازه في P6
- إنشاء `src/domain/grounding.js` (بناء السياق من السجلات المختارة فقط، فرض قسمي «من قاعدة بياناتك» و«معلومات عامة (AI)»، ومعقم Markdown آمن).
- إنشاء `src/services/ai/geminiClient.js` (اتصال مباشر من المتصفح بـ Google Gemini API مع مهلة Timeout ومعالجة أخطاء 401/403/404/429/500 والأوفلاين بدون تسريب المفتاح).
- إنشاء `src/services/ai/aiService.js` (حفظ الإعدادات محلياً في `aiConfig`، مسح المفتاح، اختبار الاتصال، والمحادثة المرتبطة بالقاعدة).
- إنشاء شاشة **المساعد الذكي** (`src/ui/features/assistant.js`) مع الإجراءات السريعة (شرح، مادة فعالة، مقارنة، تفريق أسماء متشابهة) ومُختار الأدوية من IndexedDB.
- إنشاء شاشة **الإعدادات** (`src/ui/features/settingsView.js`) مع تفعيل/تعطيل المساعد، إظهار/إخفاء/مسح مفتاح API، اختبار الاتصال، عرض مساحة التخزين، وتصدير سجل التشخيص.
- تحديث `sw.js` (`v6.0.0`) وإضافة اختبارات P6 في `tests/run.html` (إجمالي 15 اختباراً).

## ما تم إنجازه في P7 (v7.0.0 Final)
- توليد أيقونات PWA عالية الدقة (`icon-192.png`, `icon-512.png`, `apple-touch-icon.png`) وربطها في `manifest.webmanifest` و`index.html`.
- ترقية Service Worker إلى `pharmtrainer-v7.0.0` وتضمين كافة الأصول.
- إضافة `_headers` و`vercel.json` للسياسات الأمنية (CSP) ودليل التشغيل العربي `README.md`.

10. **Production polish (pre-deploy)**: decorative emoji removed from UI labels (SVG for status/controls); higher-contrast `--text-3`/`--warning` tokens (WCAG AA, light + dark); 44px hit areas for flag/bookmark buttons; SVG flag/star icons replace emoji in controls; hosted images use stale-while-revalidate with a 600-entry cap (`pharmtrainer-images-v2`); CSP `<meta>` for GitHub Pages; `bootGuard` timeout 6s; `theme-color` follows dark mode.

11. **Fixed Drugs vs Cosmetics mix-up & dropped multi-SKU medicines (Hosted Seed v2)**: locked hosted catalog seeding (`strictCategory: true`, `allowMultiSkuBrandCodes: true`), stopped `counselingTip` and cosmetic column heuristics from reclassifying `MED_` drugs as cosmetics, disambiguated distinct-SKU `dedupeKey` collisions, added `cur.category !== it.category` to `syncDrugsStoreIfNeeded`, and bumped `HOSTED_CATALOG_SEED_VERSION = 2` so existing phones automatically clean & re-sync IndexedDB on next load while preserving bookmarks, notes, replaced images, quiz history, and manual items.

12. **Instant mobile PWA startup**: added inline HTML+CSS splash screen (`#pt-splash`) in `index.html`; switched core app shell in `sw.js` to Cache-First (`cacheFirstShell` with `ignoreSearch` on navigations); refactored `src/main.js` `boot()` to paint the header + bottom nav immediately before IndexedDB/network and run hosted catalog seeding + maintenance non-blocking in the background with a subtle `#pt-sync-slot` indicator; optimized Library tab/category/filter counts to a single O(N) pass alongside existing 40-item infinite-scroll pagination.
