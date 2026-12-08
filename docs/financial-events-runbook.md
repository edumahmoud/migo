# سجل الأحداث المالية — دليل التشغيل والرجوع

المواصفة: `docs/financial-events-spec.md`. القرارات الخمسة متسجلة في آخرها.
دي الحاجة الوحيدة اللي المفروض ترجع لها لو حصلت مشكلة أو لو حد سأل «الرقم ده جاي منين».

## اللي اتنفذ فعلاً

| الملف | بيعمل إيه |
|---|---|
| `supabase/migrations/v248_financial_events.sql` | جدول `financial_events` (إضافة فقط) + `append_financial_event(jsonb)` + منع UPDATE/DELETE/TRUNCATE على مستوى قاعدة البيانات + view قراءة `financial_ledger_classified`. |
| `supabase/migrations/v249_financial_events_shadow.sql` | `backfill_financial_events(from,to)` + `financial_events_shadow_read(from,to)` + `platform_expense_occurrences(from,to)`. |
| `src/lib/finance/financial-events.ts` | نفس الخريطة بالـTypeScript (صف الدفتر → أحداث) والاتجاه العكسي (أحداث → أرقام الدفتر). |
| `src/lib/finance/__tests__/financial-events.test.ts` | يثبت إن أحداث ديسمبر تطلع 2,151.00 / 720.00 / 269.75 / 51.88 / 229.12، وإن كل رقم في الدفتر يساوي مجموع أحداثه. |
| `scripts/financial-events-daily-report.ts` | تقرير المطابقة اليومي، قراءة فقط. |

**اللي مش اتعمل بقصد:** مفيش أي مسار كتابة جديد. الـwebhook والاسترداد والتحويلات لسه بيكتبوا في جداولهم القديمة. الـdual write (خطوة ٢ في المواصفة) لسه متوقف، وقرار تشغيله منفصل.

## التشغيل

الملفات دي بتتطبق على مشروع Supabase (`tuoxwggvafuuabugdduh`) بالترتيب، من SQL editor:

```sql
-- ١) الجدول والدالة
--    محتوى supabase/migrations/v248_financial_events.sql

-- ٢) التعبئة والقراءة الظلية
--    محتوى supabase/migrations/v249_financial_events_shadow.sql

-- ٣) تعبئة رجعية (آمنة تتكرر — كل مفتاح مشتق من الصف الأصلي)
select public.backfill_financial_events('2020-01-01', current_date);
-- بيرجع عدد الأحداث اللي اتكتبت لكل نوع، وإجمالي صفوف الجدول.

-- ٤) القراءة الظلية لشهر معين
select * from public.financial_events_shadow_read('2026-12-01', '2026-12-31')
where diff_cents <> 0;          -- مفيش صفوف = صفر فرق

-- ٥) كل المقارنات (للاطلاع)
select * from public.financial_events_shadow_read('2026-12-01', '2026-12-31');
```

التقرير اليومي من الطرفية (قراءة فقط، بيخرج بـ1 لو فيه فرق):

```bash
NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
  bun scripts/financial-events-daily-report.ts --from 2026-12-01 --to 2026-12-31
```

## إزاي تتقرأ النتيجة

`financial_events_shadow_read` بترجع صف لكل (كيان، مقياس):

- `events_cents` = مجموع الأحداث، `ledger_cents` = رقم الدفتر الحالي، `diff_cents` = الفرق بالقروش.
- `entity_kind = 'total'` هو الأرقام الكبيرة (المحصّل، المرتجعات، الرسوم، حصص المعلمين، دخل المنصة، صافي الربح).
- باقي الأنواع: `teacher`، `student`، `order`، `payment` (كل صف في الدفتر)، `refund`، `payout`، `debit`، `day`.

قواعد ثابتة في المقارنة:

- **المرتجع بيتحسب على يوم التحصيل** مش يوم الاسترداد، لأن `lib/finance/statement.ts` بيحسب كده. لو الأحداث هتتحسب بيوم الاسترداد هيختلف التوزيع اليومي، والفرق ده مقصود إنه مايظهرش.
- **رسوم البوابة بتتحسب من `fee.charged` بس** (مش من `payment.succeeded.fee_cents`). العمود موجود في الاتنين للتوضيح، وممنوع يتجمعوا مع بعض.
- **المرتجع بيعكس الدفعة كاملة** في الموديل الحالي. مبلغ صف المرتجع نفسه متسجل في `metadata.refund_row_amount_cents`، فلو يوم من الأيام بقى فيه مرتجع جزئي هيبان في الـmetadata بدل ما يضيع.
- **`payout.created` مش متعبّى** — التحويلات اللي اتعملت فعلاً بس (`payout.paid`). التحويل المعلّق مش فلوس خرجت.

## خطة الرجوع

الرجوع آمن لأن السجل إضافة على جنب، مش مصدر لأي شاشة:

1. **إيقاف أي استهلاك** — مفيش أصلاً: ولا شاشة ولا مسار كتابة بيقرأ `financial_events`.
2. **حذف الدوال:**
   `supabase/migrations/v249_financial_events_shadow_rollback.sql`
3. **حذف الجدول والدالة والـview:**
   `supabase/migrations/v248_financial_events_rollback.sql`
   ده بيحذف الأحداث نفسها. الجداول الأصلية (`financial_ledger`، `refunds`، `teacher_payouts`، `teacher_debits`، `platform_expenses`) مالمسهاش v248 ولا v249، فالمنصة بتكمل زي ما هي.
4. **إعادة التعبئة بعد أي رجوع** بنفس الأمر في خطوة ٣ — مفتاحية، فمفيش تكرار.

مافيش حاجة هنا محتاجة نسخة احتياطية قبل الرجوع: مفيش بيانات موجودة بتتعدل أو بتتحذف.

## حدود معروفة

- **المرتجع الجزئي** بقى ليه حدث خاص بيه من v250: الصف بيفضل `paid` والقيمة اللي رجعت بتتسجل في `refunds`، والتعبئة الرجعية بتطلع لكل مرتجع مكتمل حدث `refund.succeeded` بمبلغه وتوزيعه. الرسوم ما بترجعش، فحدث المرتجع الجزئي بيمشي بـ`fee_cents = 0` (الرسوم فضلت في حدث الدفع).
- **الرسوم اللي مش محمّلة على الطلب** (طلبات من غير بيانات بوابة) بتظهر في الأحداث برسوم صفر — نفس اللي الدفتر بيعمله، والتحذير موجود في شاشة اللوحة (`financial.warnings`).
- **`payload_ref`** لسه فاضي: التعبئة الرجعية مش بتربط بصف الـwebhook الخام، والربط ده بييجي مع الـdual write.
- **الأحداث مش مربوطة بـ`payment_id`** في التعبئة الرجعية (الدفتر فيه `payment_id` بس مش بيتقرأ في شاشات الفلوس).

## اختبار دورة الحياة (Lifecycle test)

`supabase/tests/financial_events_lifecycle.sql` — سكربت SQL بيشتغل على **قاعدة اختبار معزولة**، مش على البرودكشن. بيعمل:

1. دفعة اصطناعية ٦٠ يوم: ٦٠ دفعة بـ٤٠٠ + رسوم بوابة on-top ١٠ (٢.٥٪) ونسبة منصة ٣٠٪.
2. تعبئة رجعية من الدفتر بالمنطق الحقيقي (`financial_ledger_classified`).
3. مرتجعين جزئيين ١٠٠ و٥٠ على دفعة ٤٠٠ (نسبة pro-rata زي `splitRefund`).
4. نفس الـwebhook متكرر ٣ مرات.
5. فشل مصطنع بعد ما الحدث اتحفظ، وبعدها إعادة معالجة.
6. تأكيدات: عدد الأحداث، صافي ٢٥٠ من ٤٠٠، الرسوم ما اتخصمتش مرتين، تاريخ الدفعة ثابت، `idempotency_key` عليه UNIQUE في القاعدة، والرصيد المعاد بناؤه = الدفتر بصفر فرق.

طريقة التشغيل (قاعدة معزولة، مثال محلي):

```bash
createdb -h /tmp/pgsock -p 55432 -U postgres lifec
psql -h /tmp/pgsock -p 55432 -U postgres -d lifec -f supabase/tests/financial_events_lifecycle.sql
```

كل تأكيد فاشل بيرفع استثناء ويرجّع المعاملة كلها.

### النتيجة الحالية (٨ ديسمبر)

كل التأكيدات بتعدّي: ٦٠ حدث دفع، ٥٩ حدث رسوم، مرتجعين، ٥٩٠٠٠ قرش رسوم (مش مضاعفة)، صافي ٢٥٠٠٠ قرش على الدفعة، تاريخ الدفعة ثابت، والرصيد المعاد بناؤه = الدفتر (٦٠ صف، صفر فرق).

**بعد v250 القراءة الظلية بترجع صفر فرق** على نفس الاختبار (كانت ١٢ فرق قبل الإصلاح: refunds ١٥٠٠٠ مقابل ٠، teachers −١٠٥٠٠، platform_gross و net_profit −٤٥٠٠).

اللي اتغير في v250: الـview بقى بيطلّع `refunded_cents` / `refunded_teacher_cents` / `refunded_platform_cents` لكل صف، والتعبئة الرجعية بقت بتعمل حدث لكل مرتجع جزئي مكتمل، والقراءة الظلية بقت تخصم الجزء المرتجع من جانب الدفتر كمان. وفي الكود: `classifyRow` بقى بياخد `RefundInfo` و`summarize` / `trendPoints` بيخصموا نصيب المعلم والمنصة من الجزء اللي رجع، و`loadRefundInfo` في `ledger-summary.ts` بيقرا `refunds` للصفوف اللي على الشاشات.

## اختبار الـcheckout بأكتر من مقرر

`supabase/tests/multi_course_checkout_lifecycle.sql` — بيشتغل على قاعدة معزولة برضه، من غير أي دفع حقيقي.

المسار الحقيقي اللي بيحاكيه: الـwebhook بيتحقق من `SUM(orders.grand_total)` للجلسة ضد مبلغ العملية الواحدة، وبعدين بينادي `activate_subscription_after_payment()` لكل طلب شقيق بـ`provider_payment_id = '<txId>:<orderUuid>'`. الاسترداد بينده `finalize_refund()`.

اللي بيتأكد منه:
- جلسة واحدة فيها مقررين (٤٠٠ و٣٠٠) = معاملة واحدة بـ٧٠٠، وكل طلب بياخد payment وصف دفتر لوحده بمعرّفه الصح، والتفعيلين بيتموا.
- استرداد مقرر واحد بيرجع الـ٤٠٠ كاملة، والمقرر التاني (٣٠٠ / مدرس ٢١٠ / منصة ٩٠) ما بيتلمسش.
- التقارير: ٧٠٠ محصّل، ٤٠٠ مسترد، مدرس ٢١٠، منصة ٩٠، والقراءة الظلية صفر فرق.
- استرداد المقررين مع بعض: مدرس ٠ ومنصة ٠ والقراءة الظلية صفر.
- إعادة الـwebhook مرتين + فشل في نص الجلسة: مفيش صف ولا حدث بيتكرر.

```bash
psql -h /tmp/pgsock -p 55432 -U postgres -d lifec -f supabase/tests/multi_course_checkout_lifecycle.sql
```

ملاحظة: تغيير حالة الطلب (`orders.status = 'refunded'`) وإلغاء التفعيل بيتموا في التطبيق (`lib/finance/refund-status.ts`)، و`finalize_refund` مش بيلمسهم —所以他们 مش جزء من اختبار SQL، ومغطّيين في اختبارات الوحدة (`refund-status.test.ts` فيه حالة "one course refunded in a two-course checkout does not touch the other").
