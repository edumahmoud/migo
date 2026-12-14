import { getDefaultGatewayProvider, feeAppliesToProvider } from '@/lib/payment/fee-gateway';
import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { getBannedTeacherIds } from '@/lib/banned-teachers';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { isDuplicatePendingOrderError } from '@/lib/orders/pending-dedupe';
import {
  freeActivationPayload,
  ordersMessage,
  claimFreePlan,
  attachFreeClaimOrder,
  releaseFreeClaim,
} from '@/lib/orders/free-plan';
import { supabaseServer } from '@/lib/supabase-server';
import { requireEligibleStudent, authErrorResponse } from '@/lib/auth-helpers';
import { calculateFees, breakdownToJsonb } from '@/lib/fees/calculator';
import { type PlanPriceRow, resolveCoursePrice } from '@/lib/pricing/course-price';

/**
 * POST /api/student/orders
 *
 * Body: { subjectIds: string[] (UUID array — multi-course),
 *          planId?: string (UUID — optional subscription plan) }
 *
 * If planId is provided, the order uses the plan's price + duration
 * instead of the default subject.price. The plan must be active and
 * belong to one of the specified subjects.
 *
 * Creates one order per selected course.
 *
 * Two paths:
 *   - FREE course (price=0): creates a 'pending' order then immediately
 *     calls activate_subscription_after_payment RPC → marks 'paid' +
 *     creates enrollment + activates student. No payment gateway needed.
 *   - PAID course (price>0): creates a 'pending' order. Activation will
 *     happen later via /api/payment/webhook when the payment gateway
 *     (Paymob) confirms a real payment.
 *
 * The old manual proof-of-payment + supervisor approval + mock gateway
 * paths have been REMOVED. Only the webhook (called by the real payment
 * gateway) can transition a paid order to 'paid' status.
 *
 * Server-side source of truth: student_id from session, price from DB.
 *
 * Response: { success, created_orders, skipped, message }
 */
// fee_catalog changes rarely: keep it 30s per instance instead of one query per order.
let feeCatalogCache: { at: number; rows: Array<{ id: string; code: string; name_ar: string; name_en: string; fee_kind: 'percentage' | 'flat'; value: number; fixed_value?: number; sort_order: number; charge_mode?: 'on_top' | 'deducted'; teacher_share_percent?: number; gateway_provider?: string | null }> } | null = null;
async function getActiveFeeCatalog() {
  if (feeCatalogCache && Date.now() - feeCatalogCache.at < 30_000) return feeCatalogCache.rows;
  const { data } = await supabaseServer
    .from('fee_catalog')
    .select('id, code, name_ar, name_en, fee_kind, value, fixed_value, sort_order, charge_mode, teacher_share_percent, gateway_provider')
    .eq('is_active', true)
    .order('sort_order', { ascending: true });
  const rows = (data ?? []) as NonNullable<typeof feeCatalogCache>['rows'];
  feeCatalogCache = { at: Date.now(), rows };
  return rows;
}

const BodySchema = z.object({
  subjectIds: z.array(z.string().uuid()).min(1),
  // v113: optional subscription plan ID (monthly/term/yearly) — used when
  // the student subscribes to ONE subject with a specific plan.
  planId: z.string().uuid().optional(),
  // v116: per-subject plan assignments — used when the student subscribes
  // to MULTIPLE subjects at once, each with its own selected plan.
  // Format: { "subjectId1": "planId1", "subjectId2": "planId2", ... }
  // The API validates each planId belongs to the specified subjectId.
  planIds: z.record(z.string().uuid(), z.string().uuid()).optional(),
});

export async function POST(request: NextRequest) {
  // Rate-limit counter and auth are independent: run them together.
  const [rl, auth] = await Promise.all([
    checkRateLimitDistributed(request, { maxRequests: 30, windowMs: 10 * 60_000, scope: 'student-orders' }),
    requireEligibleStudent(request),
  ]);
  if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000) || 60) } });
  if (!auth.success) return authErrorResponse(auth);

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: 'البيانات غير صالحة' }, { status: 400 });
  }

  const studentId = auth.user.id;
  const requestedSubjectIds = Array.from(new Set(parsed.data.subjectIds));
  const planId = parsed.data.planId;
  const planIdsMap = parsed.data.planIds ?? {};

  // Start every independent read now so they run in parallel instead of one after another
  // (about ten sequential round trips before: this was the slow part under load).
  const subjectsP = Promise.resolve(supabaseServer
    .from('subjects')
    .select('id, name, teacher_id, price, currency, is_paused, subscription_open')
    .in('id', requestedSubjectIds));
  const existingP = Promise.resolve(supabaseServer
    .from('orders')
    .select('id, subject_id, amount, base_amount, fees_total, grand_total, currency, fees_breakdown')
    .eq('student_id', studentId)
    .in('subject_id', requestedSubjectIds)
    .eq('status', 'pending'));
  const enrolledP = Promise.resolve(supabaseServer
    .from('subject_students')
    .select('subject_id, status, current_period_end, grant_expires_at')
    .eq('student_id', studentId)
    .in('subject_id', requestedSubjectIds)
    .eq('status', 'approved'));
  const feesP = getActiveFeeCatalog();
  const gatewayProviderP = getDefaultGatewayProvider();

  // v116: fetch ALL plans referenced in either planId (single) or planIds
  // (per-subject map) in ONE query. This replaces the old single-planId-only
  // fetch + allows the activation page to send per-subject plan assignments
  // when the student subscribes to multiple subjects at once (each with its
  // own plan — e.g., subject A with yearly plan, subject B with free plan).
  const allPlanIdsToFetch = new Set<string>();
  if (planId) allPlanIdsToFetch.add(planId);
  for (const pid of Object.values(planIdsMap)) allPlanIdsToFetch.add(pid);

  // Map: subjectId → plan details (price, duration, etc.)
  const plansBySubjectId = new Map<string, {
    id: string; price: number; duration_days: number;
    period_type: string; period_label: string;
  }>();

  if (allPlanIdsToFetch.size > 0) {
    const { data: plansData, error: plansErr } = await supabaseServer
      .from('subject_subscription_plans')
      .select('id, subject_id, period_type, period_label, duration_days, price, is_active')
      .in('id', Array.from(allPlanIdsToFetch));

    if (plansErr || !plansData) {
      return NextResponse.json(
        { success: false, error: 'تعذّر جلب بيانات خطط الاشتراك' },
        { status: 500 },
      );
    }

    for (const p of plansData as Array<{ id: string; subject_id: string; period_type: string; period_label: string; duration_days: number; price: number; is_active: boolean }>) {
      if (!p.is_active) continue;
      if (!requestedSubjectIds.includes(p.subject_id)) continue;
      plansBySubjectId.set(p.subject_id, {
        id: p.id,
        price: Number(p.price),
        duration_days: p.duration_days,
        period_type: p.period_type,
        period_label: p.period_label,
      });
    }
  }

  // Every plan row of the requested subjects — the inactive ones included.
  // Pricing a course needs to see them: a course whose plans are all switched
  // off must be refused, never quietly repriced from the legacy subject price
  // (which is 0 on every course that prices through plans, so the fallback
  // handed out free seats).
  const plansBySubject = new Map<string, PlanPriceRow[]>();
  if (requestedSubjectIds.length > 0) {
    const { data: allPlanRows } = await supabaseServer
      .from('subject_subscription_plans')
      .select('id, subject_id, period_type, period_label, duration_days, price, is_active')
      .in('subject_id', requestedSubjectIds)
      .order('sort_order', { ascending: true });

    for (const p of (allPlanRows ?? []) as Array<PlanPriceRow & { subject_id: string }>) {
      const list = plansBySubject.get(p.subject_id) ?? [];
      list.push(p);
      plansBySubject.set(p.subject_id, list);
    }
  }

  // v116 FIX: if NO plans were explicitly selected (allPlanIdsToFetch is
  // empty), auto-pick each subject's DEFAULT plan — the first active one in
  // display order. Subjects with no active plan get no entry, and the order
  // loop refuses them instead of falling back to the legacy price.
  if (allPlanIdsToFetch.size === 0) {
    for (const [sid, rows] of plansBySubject.entries()) {
      const resolved = resolveCoursePrice(0, rows);
      if (resolved.source === 'plan' && resolved.plan) {
        console.log('[student/orders] AUTO-FETCH: found plan for subject', sid, '→ price:', resolved.price, 'type:', resolved.plan.period_type);
        plansBySubjectId.set(sid, {
          id: resolved.plan.id,
          price: resolved.price,
          duration_days: Number(resolved.plan.duration_days ?? 0),
          period_type: String(resolved.plan.period_type ?? ''),
          period_label: String(resolved.plan.period_label ?? ''),
        });
      }
    }
  }

  // A plan the client named that did not survive the filters is a stale choice: the plan was
  // switched off, deleted, or belongs to another course. Skipping it quietly left the subject with
  // no plan and the price fell back to the course's own field, which is 0 on every course priced
  // by plans — a paid course activated for free. The order is refused instead.
  const resolvedPlanIds = new Set(Array.from(plansBySubjectId.values()).map((p) => p.id));
  const unresolvedPlanIds = Array.from(allPlanIdsToFetch).filter((pid) => !resolvedPlanIds.has(pid));
  if (unresolvedPlanIds.length > 0) {
    return NextResponse.json(
      {
        success: false,
        error: 'خطة الاشتراك المختارة غير مفعّلة أو لا تنتمي لهذا المقرر — اختر خطة متاحة من جديد',
        unavailable_plan_ids: unresolvedPlanIds,
      },
      { status: 400 },
    );
  }

  // Legacy single-planId support: if planId is provided, use it for ALL
  // subjects (backward compat with old callers that send a single planId).
  // But only if the plan's subject is in the requested list.
  let planPriceOverride: number | null = null;
  let planDurationDays: number | null = null;
  let planPeriodType: string | null = null;
  let planPeriodLabel: string | null = null;
  let legacyPlanId: string | null = null;
  if (planId) {
    for (const [sid, p] of plansBySubjectId.entries()) {
      if (p.id === planId) {
        legacyPlanId = planId;
        planPriceOverride = p.price;
        planDurationDays = p.duration_days;
        planPeriodType = p.period_type;
        planPeriodLabel = p.period_label;
        break;
      }
    }
    if (!legacyPlanId) {
      return NextResponse.json(
        { success: false, error: 'خطة الاشتراك غير موجودة أو غير مفعّلة أو لا تنتمي لأحد المقررات المطلوبة' },
        { status: 400 },
      );
    }
  }

  // 1. Fetch subjects (server-side price source of truth).
  const { data: subjectsData } = await subjectsP;

  // New subscriptions to a banned teacher's courses are refused (existing students keep access).
  const teacherIdsForLinks = [...new Set(((subjectsData ?? []) as Array<{ teacher_id: string }>).map((s) => s.teacher_id))];
  const [bannedTeachers, linksRes] = await Promise.all([
    getBannedTeacherIds(teacherIdsForLinks),
    teacherIdsForLinks.length === 0
      ? Promise.resolve({ data: [] as Array<{ teacher_id: string }> })
      : Promise.resolve(supabaseServer
          .from('teacher_student_links')
          .select('teacher_id')
          .in('teacher_id', teacherIdsForLinks)
          .eq('student_id', studentId)
          .in('status', ['approved', 'prospect'])),
  ]);

  const subjectsMap = new Map<string, { id: string; name: string; teacher_id: string; price: number; currency: string }>(
    ((subjectsData ?? []) as Array<{ id: string; name: string; teacher_id: string; price: number; currency: string; is_paused: boolean; subscription_open: boolean }>)
      .filter((s) => !s.is_paused && s.subscription_open && !bannedTeachers.has(s.teacher_id))
      .map((s) => [s.id, { id: s.id, name: s.name, teacher_id: s.teacher_id, price: Number(s.price), currency: s.currency }])
  );

  // v92+ — track which requested subjects were NOT available (paused or
  // subscription closed) so the UI can show a meaningful message instead
  // of silently returning success:true with no created/skipped orders.
  const notAvailableSubjects: Array<{ subject_id: string; reason: string }> = [];
  for (const sid of requestedSubjectIds) {
    if (!subjectsMap.has(sid)) {
      const raw = ((subjectsData ?? []) as Array<{ id: string; teacher_id: string; is_paused: boolean; subscription_open: boolean }>).find((s) => s.id === sid);
      notAvailableSubjects.push({
        subject_id: sid,
        reason: raw && bannedTeachers.has(raw.teacher_id) ? 'الاشتراك غير متاح حالياً في هذا المقرر' : raw?.is_paused ? 'المقرر متوقف مؤقتاً' : 'الاشتراك مغلق لهذا المقرر',
      });
    }
  }

  if (subjectsMap.size === 0) {
    return NextResponse.json({ success: false, error: 'لا توجد مقررات متاحة للاشتراك' }, { status: 400 });
  }

  // 2. Verify teacher links.
  const teacherIds = new Set<string>();
  for (const s of subjectsMap.values()) teacherIds.add(s.teacher_id);

  const linkRows = (linksRes as { data: Array<{ teacher_id: string }> | null }).data;
  // v186: a student is linked to a teacher only AFTER the first successful
  // purchase. Until then the teacher is looked up by code ('prospect' row),
  // which is enough to create the order but grants nothing else.
  const linkedTeachers = new Set((linkRows || []).map((r: { teacher_id: string }) => r.teacher_id));
  for (const teacherId of teacherIds) {
    if (!linkedTeachers.has(teacherId)) {
      return NextResponse.json({ success: false, error: 'ابحث عن المعلم برمزه أولاً للاطلاع على مقرراته' }, { status: 403 });
    }
  }

  // 3. Check for existing pending orders (idempotency — don't create duplicates).
  //    v88+ — return the existing order IDs so the UI can open the
  //    payment dialog on them (instead of silently skipping + showing
  //    a misleading "order created" toast).
  const { data: existingOrders } = await existingP;

  // Already subscribed (approved enrolment with a period still running, or no end date):
  // no new order, so a student who already paid cannot pile up duplicate pending orders.
  const { data: enrolledRows } = await enrolledP;
  // A seat still running blocks a second order. A grant carries its end date on
  // grant_expires_at instead of current_period_end, so an expired grant counts as
  // ended and the student can renew it.
  const alreadySubscribed = new Set(
    ((enrolledRows ?? []) as Array<{ subject_id: string; current_period_end: string | null; grant_expires_at: string | null }>)
      .filter((r) => {
        const endsAt = r.current_period_end ?? r.grant_expires_at;
        return !endsAt || new Date(endsAt).getTime() > Date.now();
      })
      .map((r) => r.subject_id),
  );

  // v186: pending orders created before the commission change carry a
  // platform_commission line on top of the price. Ignore those (unpaid)
  // so a fresh order at the exact price is created instead.
  const currentPending = ((existingOrders ?? []) as Array<{ id: string; fees_breakdown: unknown }>).filter((o) => {
    const fb = Array.isArray(o.fees_breakdown) ? (o.fees_breakdown as Array<{ code?: string }>) : [];
    const stale = fb.some((f) => f?.code === 'platform_commission');
    return !stale;
  });
  // (Stale ones are left untouched here; they are cancelled by the v186 data cleanup.)

  // Map: subject_id → existing pending order (full row)
  const existingBySubject = new Map<string, { id: string; amount: number; base_amount: number | null; fees_total: number | null; grand_total: number | null; currency: string; plan_duration_days?: number | null }>(
    (currentPending as unknown as Array<{ id: string; subject_id: string; amount: number; base_amount: number | null; fees_total: number | null; grand_total: number | null; currency: string }>)
      .map((o) => [o.subject_id, o])
  );

  // 4. Create new orders.
  //    - FREE courses (price=0): create 'pending' order then immediately
  //      call the RPC to activate (no payment gateway needed for free).
  //    - PAID courses (price>0): create 'pending' order. Activation will
  //      happen ONLY when the payment gateway calls /api/payment/webhook
  //      after a real successful payment. Until then, the order stays
  //      'pending' and the student sees it in their pending list.
  //
  // v117: if no active fee_catalog rows exist at all, synthesize a 0%
  // platform_commission fee so the order always has a fees_breakdown
  // snapshot. This fixes the "fees show 0" bug when the admin hasn't
  // configured fee_catalog yet — the student sees a real breakdown row
  // instead of an empty placeholder.
  // v210: only the fees of the gateway that will take this payment (or fees for every gateway).
  const checkoutProvider = await gatewayProviderP;
  const activeFees = { data: [...(await feesP)].filter((f) => feeAppliesToProvider(f.gateway_provider, checkoutProvider)) as Array<{
      id: string; code: string; name_ar: string; name_en: string;
      fee_kind: 'percentage' | 'flat'; value: number; fixed_value?: number; sort_order: number;
      charge_mode?: 'on_top' | 'deducted'; teacher_share_percent?: number; gateway_provider?: string | null;
    }> | null };

  if (!activeFees.data || activeFees.data.length === 0) {
    // v117: synthesize a 0% platform_commission placeholder so the order
    // always has a fees_breakdown snapshot. This will be replaced by
    // real fee_catalog rows when the admin configures them.
    activeFees.data = [{
      id: 'synthetic-platform-commission',
      code: 'platform_commission',
      name_ar: 'عمولة المنصة',
      name_en: 'Platform Commission',
      fee_kind: 'percentage',
      value: 0,
      sort_order: 0,
    }];
  }
  const feeRowsForAll = activeFees.data;
  const createdOrders: Array<Record<string, unknown>> = [];
  const skippedOrders: Array<{ subject_id: string; order_id: string; amount: number; base_amount: number | null; fees_total: number | null; grand_total: number | null; currency: string; plan_duration_days?: number | null }> = [];
  for (const subjectId of requestedSubjectIds) {
    if (alreadySubscribed.has(subjectId)) {
      notAvailableSubjects.push({ subject_id: subjectId, reason: 'أنت مشترك بالفعل في هذا المقرر' });
      continue;
    }
    if (existingBySubject.has(subjectId)) {
      // v88+ — include the existing order's full data so the UI can
      // open the payment dialog on it (with fees breakdown) instead
      // of silently skipping + showing a misleading success toast.
      const existing = existingBySubject.get(subjectId)!;
      skippedOrders.push({
        subject_id: subjectId,
        order_id: existing.id,
        amount: Number(existing.amount),
        base_amount: existing.base_amount,
        fees_total: existing.fees_total,
        grand_total: existing.grand_total,
        currency: existing.currency,
      });
      continue;
    }
    const subject = subjectsMap.get(subjectId);
    if (!subject) continue;

    // The course's plans decide its price. A course with plans and no active
    // one has nothing for sale — refusing it here is what stops the legacy 0
    // from becoming a free activation.
    const coursePrice = resolveCoursePrice(subject.price, plansBySubject.get(subjectId) ?? []);
    if (coursePrice.source === 'unavailable') {
      notAvailableSubjects.push({
        subject_id: subjectId,
        reason: 'الاشتراك غير متاح في هذا المقرر حالياً — لا توجد خطة مفعّلة',
      });
      continue;
    }

    // v116: resolve the per-subject plan (from planIds map) OR fall back
    // to the legacy single planId (applied to all subjects). This ensures
    // each subject uses its own selected plan — critical for multi-subject
    // subscriptions where subject A might have a free plan and subject B
    // might have a yearly plan.
    const subjectPlan = plansBySubjectId.get(subjectId);
    // A course that has plan rows is priced by them and nothing else. The legacy subject price is
    // only for courses that never had plans, so a plan id going stale can never turn a paid course
    // into a free activation.
    const subjectPlanRows = plansBySubject.get(subjectId) ?? [];
    const pricedByPlans = subjectPlanRows.length > 0;
    const effectivePlanId = subjectPlan?.id ?? legacyPlanId ?? null;
    const effectivePriceOverride = subjectPlan?.price ?? planPriceOverride ?? null;
    const effectiveDurationDays = subjectPlan?.duration_days
      ?? planDurationDays
      ?? (pricedByPlans && coursePrice.plan ? Number(coursePrice.plan.duration_days ?? 0) : null);
    const effectivePeriodType = subjectPlan?.period_type ?? planPeriodType ?? null;
    const effectivePeriodLabel = subjectPlan?.period_label ?? planPeriodLabel ?? null;

    console.log('[student/orders] SUBJECT', subjectId, '→ subject.price:', subject.price, 'effectivePriceOverride:', effectivePriceOverride, 'subjectPlan:', subjectPlan ? `found (price=${subjectPlan.price})` : 'NOT FOUND');

    // The price that matters is the one the student is buying: the chosen plan's price when there
    // is a plan, and for a course priced by plans the resolved plan price — never the legacy field.
    const effectivePrice = effectivePriceOverride !== null
      ? effectivePriceOverride
      : pricedByPlans
        ? coursePrice.price
        : Number(subject.price);

    if (effectivePrice === 0) {
      // One free activation per student per course, for good. The claim lives in
      // free_plan_claims, which outlives the enrollment: once it is taken, a second
      // free attempt on this course is refused instead of starting a new free period.
      // Teacher and admin grants do not come through here, so they are unaffected.
      const claim = await claimFreePlan(
        supabaseServer as unknown as Parameters<typeof claimFreePlan>[0],
        { studentId, subjectId, planId: effectivePlanId },
      );
      if (claim.kind === 'already_used') {
        notAvailableSubjects.push({
          subject_id: subjectId,
          reason: 'استخدمت التفعيل المجاني لهذا المقرر من قبل — لا يمكن تفعيله مجانًا مرة أخرى. اختر خطة مدفوعة للمتابعة.',
        });
        continue;
      }
      if (claim.kind === 'error') {
        console.error('[student/orders] free claim failed:', claim.message, 'student', studentId, 'subject', subjectId);
        notAvailableSubjects.push({
          subject_id: subjectId,
          reason: 'تعذّر التحقق من التفعيل المجاني — حاول مرة أخرى',
        });
        continue;
      }

      // A zero-price order is a real grant, not a request: it activates here and
      // now, with the plan's own number of days. No admin, no teacher, no queue.
      const orderRef = `free_${randomUUID()}`;
      // v116 FIX: try INSERT with plan_id/plan_duration_days first.
      // If the v116 migration hasn't been applied (columns don't exist),
      // the INSERT fails → retry WITHOUT those columns so the order is
      // still created (just without the plan snapshot).
      // v120 FIX: include base_amount + fees_total + grand_total (all = 0
      // for free orders). These columns are NOT NULL since v88, so without
      // them the INSERT fails silently and the order never appears in the
      // pending list at the teacher/agent.
      let freeOrder: { id: string } | null = null;
      const insertData: Record<string, unknown> = {
        student_id: studentId,
        subject_id: subjectId,
        amount: 0,
        base_amount: 0,
        fees_total: 0,
        grand_total: 0,
        currency: subject.currency,
        provider: 'free',
        provider_order_ref: orderRef,
        status: 'pending',
        plan_id: effectivePlanId,
        plan_duration_days: effectiveDurationDays,
      };
      const { data: ins1, error: err1 } = await supabaseServer
        .from('orders')
        .insert(insertData)
        .select('id')
        .single();
      if (err1) {
        // Fallback: retry WITHOUT plan_id + plan_duration_days (v116
        // migration might not be applied yet).
        console.warn('[student/orders] free INSERT with plan columns failed, retrying without:', err1.message);
        const { data: ins2 } = await supabaseServer
          .from('orders')
          .insert({
            student_id: studentId,
            subject_id: subjectId,
            amount: 0,
            base_amount: 0,
            fees_total: 0,
            grand_total: 0,
            currency: subject.currency,
            provider: 'free',
            provider_order_ref: orderRef,
            status: 'pending',
          })
          .select('id')
          .single();
        freeOrder = ins2 as { id: string } | null;
      } else {
        freeOrder = ins1 as { id: string } | null;
      }

      if (freeOrder) {
        // Activate now: mark the order paid and open the seat for the plan's days.
        const periodDays = effectiveDurationDays ?? 30;
        const { error: actErr } = await supabaseServer.rpc(
          'activate_subscription_after_payment',
          freeActivationPayload({
            orderId: freeOrder.id,
            currency: subject.currency,
            periodDays,
            planId: effectivePlanId,
            confirmedBy: studentId,
          }),
        );
        if (actErr) {
          console.error('[student/orders] ❌ FREE ACTIVATION FAILED:', actErr.message, 'order', freeOrder.id);
          // The seat never opened, so the student keeps their one free activation.
          await releaseFreeClaim(supabaseServer as unknown as Parameters<typeof releaseFreeClaim>[0], claim.claimId);
          notAvailableSubjects.push({ subject_id: subjectId, reason: 'تعذّر تفعيل الاشتراك المجاني — حاول مرة أخرى' });
          continue;
        }
        await attachFreeClaimOrder(
          supabaseServer as unknown as Parameters<typeof attachFreeClaimOrder>[0],
          claim.claimId,
          freeOrder.id,
        );
        console.log('[student/orders] ✅ FREE ORDER ACTIVATED:', freeOrder.id, 'for subject', subjectId, 'days:', periodDays);
        createdOrders.push({
          subject_id: subjectId,
          subject_name: subject.name,
          amount: 0,
          status: 'paid',
          free: true,
          activated: true,
          period_days: periodDays,
          plan_period_label: effectivePeriodLabel,
          order_id: freeOrder.id,
        });
      } else {
        console.error('[student/orders] ❌ FREE ORDER NOT CREATED — INSERT returned null for subject', subjectId);
        // v118: report the failure so the UI can show an error
        notAvailableSubjects.push({
          subject_id: subjectId,
          reason: 'تعذّر إنشاء الطلب المجاني — حاول مرة أخرى',
        });
      }
    } else {
      // PAID: the student pays the plan's amount; the seat opens on the plan's days.
      console.log('[student/orders] ⚠️ PAID BRANCH for subject', subjectId, '→ subject.price:', subject.price, 'effectivePriceOverride:', effectivePriceOverride);
      // Paymob after a real successful payment). There is NO manual
      // approval path, NO proof submission, NO admin bypass.
      //
      // v88 — fees-on-top model: fetch active fees from fee_catalog,
      // compute the breakdown, and store the snapshot in order_fees.
      // The order's `amount` field stays equal to `grand_total`
      // (= base_amount + fees_total) for backward compatibility with
      // the existing webhook/RPC code that uses `orders.amount`. The
      // new `base_amount`, `fees_total`, `grand_total` columns are
      // the structured source of truth going forward.
      //
      // v112 — per-teacher commission override:
      //   1. Read the subject's teacher_id (already in scope).
      //   2. Read users.commission_rate for that teacher.
      //   3. If NOT NULL → override the platform_commission fee's
      //      value with the teacher's rate.
      //   4. If NULL → keep the global fee_catalog value unchanged.
      //   5. If the teacher cannot be resolved → preserve the existing
      //      global behavior (do not invent a rate).
      //   6. calculateFees() then runs normally; the resulting
      //      calculated_amount is snapshotted into order_fees.
      //   7. NO existing order or order_fees row is modified — this
      //      flow only applies to NEW orders being created right now.
      //
      // v117 — feeRows are now fetched ONCE outside the loop
      // (feeRowsForAll) so we don't repeat the query per subject.
      // The synthetic 0% platform_commission fallback is already
      // applied if no rows exist.

      // v116: use per-subject plan price override when available
      const basePrice = effectivePriceOverride !== null ? effectivePriceOverride : Number(subject.price);
      // v117: clone the shared feeRows so per-teacher override doesn't
      // leak to the next iteration (feeRowsForAll is shared).
      // v186: the platform commission is NOT added on top of the student's
      // price. It is taken from the teacher's share at ledger time
      // (base x users.commission_rate), so it is excluded here.
      // v209: a fee with charge_mode 'deducted' is NOT added to the student's price: the student pays
      // the exact price and the fee is taken out of it when the payment is split (see the SQL function).
      // It is snapshotted in order_fees only, so it never shows up as an extra line for the student.
      const feeRows = feeRowsForAll
        .filter((f) => f.code !== 'platform_commission' && f.charge_mode !== 'deducted')
        .map(f => ({ ...f }));
      const deductedRows = feeRowsForAll
        .filter((f) => f.code !== 'platform_commission' && f.charge_mode === 'deducted')
        .map(f => ({ ...f }));

      const breakdown = calculateFees(basePrice, feeRows);
      const deductedBreakdown = calculateFees(basePrice, deductedRows);

      let { data: order, error: insertError } = await supabaseServer
        .from('orders')
        .insert({
          student_id: studentId,
          subject_id: subjectId,
          amount: breakdown.grand_total,
          base_amount: breakdown.base_total,
          fees_total: breakdown.fees_total,
          grand_total: breakdown.grand_total,
          fees_breakdown: breakdownToJsonb(breakdown),
          currency: subject.currency,
          provider: 'pending_gateway',
          provider_order_ref: `order_${randomUUID()}`,
          status: 'pending',
          plan_id: effectivePlanId,
          plan_duration_days: effectiveDurationDays,
        })
        .select('id, subject_id, amount, base_amount, fees_total, grand_total, currency, provider, status, created_at, fees_breakdown')
        .single();

      // v256: the unique index refused a second pending order for this subject —
      // that is the double-tap case. Hand back the order that already exists so
      // the UI opens payment on it instead of failing or paying twice.
      if (isDuplicatePendingOrderError(insertError)) {
        const { data: existingPending } = await supabaseServer
          .from('orders')
          .select('id, subject_id, amount, base_amount, fees_total, grand_total, currency, plan_duration_days')
          .eq('student_id', studentId)
          .eq('subject_id', subjectId)
          .eq('status', 'pending')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const ex = existingPending as { id: string; amount: number; base_amount: number | null; fees_total: number | null; grand_total: number | null; currency: string } | null;
        if (ex) {
          skippedOrders.push({
            subject_id: subjectId,
            order_id: ex.id,
            amount: Number(ex.amount),
            base_amount: ex.base_amount,
            fees_total: ex.fees_total,
            grand_total: ex.grand_total,
            currency: ex.currency,
          });
          continue;
        }
      }

      if (insertError || !order) {
        // v116 FIX: if the INSERT failed because plan_id/plan_duration_days
        // columns don't exist (v116 migration not applied), retry WITHOUT
        // those columns so the order is still created.
        console.warn('[student/orders] paid INSERT with plan columns failed, retrying without:', insertError?.message);
        const retryInsert: Record<string, unknown> = {
          student_id: studentId,
          subject_id: subjectId,
          amount: breakdown.grand_total,
          base_amount: breakdown.base_total,
          fees_total: breakdown.fees_total,
          grand_total: breakdown.grand_total,
          fees_breakdown: breakdownToJsonb(breakdown),
          currency: subject.currency,
          provider: 'pending_gateway',
          provider_order_ref: `order_${randomUUID()}`,
          status: 'pending',
        };
        const { data: retryOrder, error: retryErr } = await supabaseServer
          .from('orders')
          .insert(retryInsert)
          .select('id, subject_id, amount, base_amount, fees_total, grand_total, currency, provider, status, created_at, fees_breakdown')
          .single();
        if (isDuplicatePendingOrderError(retryErr)) {
          const { data: existingPending2 } = await supabaseServer
            .from('orders')
            .select('id, subject_id, amount, base_amount, fees_total, grand_total, currency, plan_duration_days')
            .eq('student_id', studentId)
            .eq('subject_id', subjectId)
            .eq('status', 'pending')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          const ex2 = existingPending2 as { id: string; amount: number; base_amount: number | null; fees_total: number | null; grand_total: number | null; currency: string } | null;
          if (ex2) {
            skippedOrders.push({
              subject_id: subjectId,
              order_id: ex2.id,
              amount: Number(ex2.amount),
              base_amount: ex2.base_amount,
              fees_total: ex2.fees_total,
              grand_total: ex2.grand_total,
              currency: ex2.currency,
              plan_duration_days: (ex2 as { plan_duration_days?: number | null }).plan_duration_days ?? null,
            });
            continue;
          }
        }
        if (retryErr || !retryOrder) {
          console.error('[student/orders] order INSERT failed (retry):', retryErr?.message, {
            subjectId, studentId, amount: breakdown.grand_total,
          });
          notAvailableSubjects.push({
            subject_id: subjectId,
            reason: `تعذّر إنشاء الطلب: ${insertError?.message ?? 'خطأ غير معروف'}`,
          });
          continue;
        }
        // Retry succeeded — use the retry order.
        order = retryOrder as typeof order;
      } else {
        // Original INSERT succeeded.
      }

      {
        const orderId = (order as { id: string }).id;
        // Snapshot each fee into order_fees (immutable)
        const allSnapshots = [
          ...breakdown.fees.map((f) => ({ f, mode: 'on_top' as const })),
          ...deductedBreakdown.fees.map((f) => ({ f, mode: 'deducted' as const })),
        ];
        if (allSnapshots.length > 0) {
          const orderFeesRows = allSnapshots.map(({ f, mode }) => ({
            order_id: orderId,
            fee_catalog_id: f.id,
            code: f.code,
            name_ar: f.name_ar,
            name_en: f.name_en,
            fee_kind: f.fee_kind,
            value: f.value,
            fixed_value: f.fixed_value ?? 0,
            base_amount: f.base_amount,
            calculated_amount: f.calculated_amount,
            sort_order: f.sort_order,
            charge_mode: mode,
            gateway_provider: (f as { gateway_provider?: string | null }).gateway_provider ?? null,
            teacher_share_percent: mode === 'deducted' ? Number((f as { teacher_share_percent?: number }).teacher_share_percent ?? 0) : 0,
          }));
          const { error: ofErr } = await supabaseServer
            .from('order_fees')
            .insert(orderFeesRows);
          if (ofErr) {
            console.error('[student/orders] order_fees insert failed:', ofErr.message);
            // Don't fail the order creation — the order row is already
            // created and the snapshot can be backfilled later. But log
            // loudly so the operator can investigate.
          }
        }

        createdOrders.push({
          ...(order as Record<string, unknown>),
          subject_name: subject.name,
          fees_breakdown: breakdownToJsonb(breakdown),
          // v113: include plan info in the response so the UI can display it
          ...(planPeriodType ? { plan_period_type: planPeriodType, plan_period_label: planPeriodLabel } : {}),
          // The plan's own duration, so checkout names the subscription the
          // student is buying instead of calling every plan monthly.
          plan_duration_days: effectiveDurationDays,
        });
      }
    }
  }

  // Build a clearer message based on the outcome.
  // v116 — distinguish free-plan reservations so the student understands
  // the order is now in pending state and they cannot re-book the same
  // plan while it's pending.
  const message = ordersMessage(createdOrders, skippedOrders, notAvailableSubjects.length);

  return NextResponse.json({
    success: true,
    created_orders: createdOrders,
    // v88+ — skipped now includes the existing order's full data
    skipped: skippedOrders.map((s) => s.subject_id),
    skipped_orders: skippedOrders,
    // v92+ — subjects that were not available (paused or subscription closed)
    not_available: notAvailableSubjects,
    message,
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
