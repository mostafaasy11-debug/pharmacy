# ARCHITECTURE.md — معمارية تطبيق مدرّب الأدوية (PharmTrainer)

## 1. المبدأ المعماري (Layered Architecture)
التبعيات تتجه للداخل فقط؛ لا يوجد أي منطق عمل (Business Logic) داخل مكونات الواجهة (`ui/`):

```mermaid
graph TD
    UI[ui/ — الواجهة العربية RTL والمكونات] --> SVC[services/ — حالات الاستخدام Result<T,E>]
    SVC --> DOM[domain/ — منطق نقي بدون DOM أو IndexedDB]
    SVC --> DATA[data/ — IndexedDB والترحيلات والمستودعات]
    DATA --> DOM
```

## 2. هيكل المجلدات (Folder Tree)
```text
pharmtrainer/
├── index.html                  # نقطة الدخول والهيكل الأساسي للتطبيق
├── manifest.webmanifest        # إعدادات التثبيت كـ PWA
├── sw.js                       # Service Worker للعمل أوفلاين وتدفق التحديث
├── assets/
│   └── icon.svg                # الشعار الرسمي (كبسولة بتدرج تيل وأزرق جليدي)
├── design/
│   └── tokens.html             # معاينة نظام التصميم (فاتح / داكن)
├── docs/
│   ├── ENVIRONMENT.md          # نتائج فحص البيئة واختيار Tier B
│   ├── ARCHITECTURE.md         # هذا الملف
│   ├── DECISIONS.md            # سجل القرارات الهندسية
│   ├── PROGRESS.md             # سجل التقدم بين المراحل
│   └── MANUAL_TESTS.md         # خطوات الاختبار اليدوي على الهاتف
├── src/
│   ├── domain/                 # منطق نقي (Pure JS + JSDoc @ts-check)
│   │   ├── normalize.js        # تطبيع النصوص والوحدات (500 mg = 500mg)
│   │   ├── categories.js       # المجموعات الصيدلانية الـ 12 واستنتاجها التلقائي
│   │   ├── identity.js         # مفاتيح منع التكرار وقواعد Medicine ID (4A)
│   │   ├── matcher.js          # مطابقة الإجابات والتسامح مع الأخطاء الإملائية
│   │   ├── quiz.js             # مولّدات الأسئلة والمشتتات الذكية وأهلية الأسئلة
│   │   ├── lasa.js             # تشابه الأسماء وإيجاد الأسماء المتشابهة المثبت اختلافها
│   │   ├── scheduler.js        # خوارزمية التكرار المتباعد (SM-2 خلف واجهة موحدة)
│   │   ├── importPlanner.js    # مخطط الاستيراد (جديد / تكميل / تعارض / مكرر)
│   │   └── backupSchema.js     # التحقق من النسخ الاحتياطي + planMerge (دمج غير مدمّر)
│   ├── data/                   # طبقة التخزين الوحيدة التي تلمس IndexedDB
│   │   ├── db.js               # غلاف Promise لـ IndexedDB + الترحيلات + وضع الطوارئ
│   │   ├── repositories.js     # مستودعات brands, variants, taxonomy, images, attempts, cards
│   │   ├── imageProcessor.js   # تصغير الصور (1024px + مصغّرة 240px، JPEG) وكشف MIME
│   │   ├── zipCodec.js         # قارئ وكاتب ZIP بدون مكتبات خارجية
│   │   ├── secretBox.js        # تشفير سرّي بكلمة مرور (PBKDF2 ← AES-GCM) لمفتاح API
│   │   └── xlsxReader.js       # قارئ Excel (.xlsx) وCSV
│   ├── services/               # حالات الاستخدام (تعيد Result ولا ترمي أخطاء متوقعة)
│   │   ├── databaseService.js  # CRUD، سلة المهملات، دمج البراندات، التصنيفات
│   │   ├── importService.js    # خط أنابيب الاستيراد والمعاينة والحفظ الذري
│   │   ├── trainingService.js  # إدارة الجلسات والحفظ الفوري للمحاولات
│   │   ├── backupService.js    # تصدير واستعادة النسخ الاحتياطي بـ SHA-256
│   │   └── ai/aiService.js     # مساعد الذكاء الاصطناعي، حماية المفتاح، تصحيح الإجابة المكتوبة
│   └── ui/
│       ├── utils/html.js       # esc(): الهروب الإلزامي لأي بيانات مستخدم داخل القوالب
│       ├── styles/             # tokens.css, base.css, components.css
│       ├── i18n/ar.js          # قاموس النصوص العربية الموحد
│       ├── components/         # أزرار، قوائم سفلية، بطاقات، هياكل تحميل
│       └── features/           # home, library, stats, manage, assistant, settings
│                           # training.js (موجّه) + trainingState/Setup/Session/Summary.js
└── tests/
    ├── cases.js                # حالات الاختبار المشتركة
    ├── run.mjs                 # تشغيل في Node: npm test
    ├── services.mjs            # اختبارات الخدمات (مخزن الذاكرة): npm run test:services
    └── run.html                # نفس الحالات في المتصفح
```

## 3. نموذج البيانات (IndexedDB Stores)
- `brands(id, name, nameKey, brandCode?, createdAt, updatedAt, deletedAt?)`
- `variants(id, brandId, strength?, dosageForm?, activeIngredient?, drugClassId?, indicationId?, refrigerated, imageId?, source, activeDedupeKey, createdAt, updatedAt, deletedAt?)`
- `drugClasses(id, label, labelKey, aliases[], createdAt, updatedAt)`
- `indications(id, label, labelKey, aliases[], createdAt, updatedAt)`
- `images(id, thumbBlob, displayBlob, width, height, sha256, originalFilename, createdAt)`
- `attempts(id, sessionId, brandId, brandNameSnapshot, facet, mode, correct, partialScore?, responseMs, answerGiven, ts)`
- `cards(id [brandId+facet], brandId, facet, state, due, interval, ease, lapses, updatedAt)`
- `sessions`, `settings`, `aiConfig`, `auditLog`.
