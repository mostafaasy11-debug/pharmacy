# ENVIRONMENT.md — فحص بيئة التنفيذ واختيار المسار (Tier B)

## 1. نتائج الفحص الفعلي للبيئة (Probe Results)
تم فحص بيئة التنفيذ المتاحة فعلياً قبل كتابة أي كود:
- **Python:** متاح (`Python 3.10.16`) لتوليد الملفات وضغطها.
- **Node.js / npm / pnpm / npx:** غير متاح (`None`).
- **Git:** غير متاح (`None`).
- **تثبيت حزم خارجية (Package Install):** غير متاح (لا يوجد اتصال خارجي بالإنترنت من داخل بيئة التشغيل).
- **تشغيل خادم تطوير (Dev Server) أو معاينة متصفح (Playwright / Headless Browser):** غير متاح (`NOT RUN`).

## 2. المسار المختار: Tier B (تطبيق ويب تقدمي ثابت بدون بناء — Zero-Build Static PWA)
بناءً على نتائج الفحص، تم اختيار **Tier B** للأسباب التالية:
1. **لا يحتاج Node.js أو Vite أو أوامر بناء:** يعمل مباشرة كملفات ثابتة (HTML + CSS + ES Modules) على GitHub Pages أو Netlify أو Cloudflare Pages.
2. **صفر اعتماديات خارجية (Zero CDN / Zero External Fonts):** يعمل أوفلاين بنسبة 100% من اللحظة الأولى.
3. **نفس المعمارية الطبقية لـ Tier A:** فصل تام بين `domain/` و`data/` و`services/` و`ui/` مع `// @ts-check` وJSDoc بحيث يكون الانتقال المستقبلي إلى Tier A آلياً ومباشراً.
4. **أدوات ملفات مدمجة خفيفة:**
   - قارئ وكاتب ZIP مدمج (`CRC32` + `DecompressionStream('deflate-raw')`).
   - قارئ XLSX مدمج (يدعم الورقة الأولى و`sharedStrings.xml`) + قارئ CSV.
   - اختبارات وحدة (Unit Tests) تعمل مباشرة في المتصفح عبر `tests/run.html`.

## 3. القيود التي سيتم التحقق منها يدوياً على الهاتف (`docs/MANUAL_TESTS.md`)
- اختبار IndexedDB و`navigator.storage.persist()` وService Worker في بيئة HTTPS حقيقية (Chrome Android / iOS Safari 16.4+).
- اختبار Web Speech API (`speechSynthesis`) ونطق أسماء الأدوية.
- اختبار طلبات مساعد الذكاء الاصطناعي المباشرة من المتصفح.
