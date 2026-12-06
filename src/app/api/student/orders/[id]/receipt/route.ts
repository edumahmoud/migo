import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';
import { buildReceiptPdf, parseReceiptLang } from '@/lib/pdf/receipt';
import { getRefundWindowHours } from '@/lib/finance/refund-window';
import { resolveTransactionCode } from '@/lib/pdf/tx-code';
import { getReceiptLogo } from '@/lib/pdf/institution-logo';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * GET /api/student/orders/[id]/receipt
 *
 * Generates a PDF receipt for a student's own paid order. The student
 * must be the owner of the order (order.student_id = auth.uid()).
 *
 * Receipt content:
 *   - Payer: the student (name + email)
 *   - Payee: the teacher of the subject (name + email)
 *   - Line item: subject name + gross_amount
 *   - Totals: gross = order amount, platform_share + teacher_share
 *     are taken from the financial_ledger row linked to this order
 *     (if it exists). If no ledger row exists (e.g., order paid
 *     before v85 fix and not yet backfilled), we fall back to just
 *     showing the gross amount + zero platform/teacher shares.
 *
 * Authorization: any authenticated user, but the order must belong
 * to the caller (student) OR the caller must be admin/superadmin.
 */
// Fixed part of a percentage fee, derived from the stored amounts
// (the ledger breakdown does not carry fixed_value).
function fixedPart(fee: { value: number; base_amount: number; calculated_amount: number }): number {
  const f = Math.round((Number(fee.calculated_amount) - (Number(fee.base_amount) * Number(fee.value)) / 100) * 100) / 100;
  return f > 0.005 ? f : 0;
}

export async function GET(request: NextRequest, ctx: RouteContext) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id: orderId } = await ctx.params;
  const lang = parseReceiptLang(request.url);
  const callerId = auth.user.id;
  // authenticateRequest doesn't preload the role; fetch it from DB.
  const callerRole = await getUserRole(callerId);

  // 1. Fetch the order + verify ownership (or admin override)
  const { data: order, error } = await supabaseServer
    .from('orders')
    .select('id, student_id, subject_id, amount, base_amount, currency, status, paid_at, created_at, provider_order_ref')
    .eq('id', orderId)
    .maybeSingle();

  if (error || !order) {
    return NextResponse.json(
      { success: false, error: 'الطلب غير موجود' },
      { status: 404 },
    );
  }

  const o = order as {
    id: string;
    student_id: string;
    subject_id: string;
    amount: number | string;
    base_amount: number | string | null;
    currency: string;
    status: string;
    paid_at: string | null;
    created_at: string;
    provider_order_ref: string | null;
  };

  // Ownership check — student must own the order; admin can override
  const isOwner = o.student_id === callerId;
  const isAdmin = callerRole === 'admin' || callerRole === 'superadmin';
  if (!isOwner && !isAdmin) {
    return NextResponse.json(
      { success: false, error: 'غير مصرح — هذا الطلب ليس ملكاً لك' },
      { status: 403 },
    );
  }

  // Refuse receipt generation for unpaid orders (avoid fake receipts)
  if (o.status !== 'paid' && o.status !== 'settled') {
    return NextResponse.json(
      { success: false, error: `لا يمكن إنشاء إيصال لطلب بحالة: ${o.status}` },
      { status: 400 },
    );
  }

  // 2. Fetch the linked financial_ledger row (for platform/teacher shares)
  //    + the payment row (for the transaction code)
  //    v88 — also fetch fees_breakdown for the invoice display.
  const { data: ledger } = await supabaseServer
    .from('financial_ledger')
    .select('id, teacher_id, provider_payment_id, gross_amount, platform_share, teacher_share, commission_rate, created_at, subscription_total, tax_amount, other_fees_amount, fees_breakdown')
    .eq('order_id', orderId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  // 3. Fetch subject + teacher + student display names
  const { data: subjectRow } = await supabaseServer
    .from('subjects')
    .select('name, teacher_id, join_code')
    .eq('id', o.subject_id)
    .maybeSingle();
  const subject = subjectRow as { name: string; teacher_id: string; join_code: string | null } | null;
  const courseCode = subject?.join_code?.trim() ? ` (${subject.join_code.trim()})` : '';

  const teacherId = ledger && (ledger as Record<string, unknown>).teacher_id
    ? String((ledger as Record<string, unknown>).teacher_id)
    : subject?.teacher_id;

  const userIds = [o.student_id, teacherId].filter(Boolean) as string[];
  const userMap = new Map<string, { name: string | null; email: string | null; phone?: string | null; teacher_code?: string | null }>();
  if (userIds.length > 0) {
    const { data: users } = await supabaseServer
      .from('users')
      .select('id, name, email, phone, teacher_code')
      .in('id', userIds);
    for (const u of (users ?? []) as Array<{ id: string; name: string | null; email: string | null; phone: string | null; teacher_code: string | null }>) {
      userMap.set(u.id, { name: u.name, email: u.email, phone: u.phone, teacher_code: u.teacher_code });
    }
  }

  const student = userMap.get(o.student_id) ?? { name: 'Student', email: null, phone: null };
  const teacher = teacherId ? (userMap.get(teacherId) ?? { name: 'Teacher', email: null }) : { name: 'Teacher', email: null };

  const l = ledger as {
    id: string;
    provider_payment_id: string;
    gross_amount: number | string;
    platform_share: number | string;
    teacher_share: number | string;
    commission_rate: number | string;
    created_at: string;
    subscription_total: number | string | null;
    tax_amount: number | string | null;
    other_fees_amount: number | string | null;
    fees_breakdown: Array<{
      code: string;
      name_ar: string;
      name_en: string;
      fee_kind: string;
      value: number;
      base_amount: number;
      calculated_amount: number;
    }> | null;
  } | null;

  const gross = l ? Number(l.gross_amount) : Number(o.amount);
  const platform = l ? Number(l.platform_share) : 0;
  const teacherShare = l ? Number(l.teacher_share) : Number(o.amount);
  const subscriptionTotal = l?.subscription_total ? Number(l.subscription_total) : Number(o.base_amount ?? o.amount);
  // Paymob gateway fees are not charged to the student, so never list them on the student receipt.
  const feesBreakdown = (l?.fees_breakdown ?? []).filter(
    (f) => !/paymob|gateway|commission|platform/i.test(`${f.code} ${f.name_en} ${f.name_ar}`) && !/بيموب|بوابة|عمولة المنصة|عمولة/.test(f.name_ar ?? ''),
  );

  // Transaction number: the real Paymob transaction id when there is one; manual/forced payments
  // (no gateway) fall back to their ledger reference so a paid receipt never shows '-'.
  const txCode = await resolveTransactionCode(orderId, l?.provider_payment_id, o.provider_order_ref);

  // 4. Build the PDF
  const pdfBytes = await buildReceiptPdf({
    logo: await getReceiptLogo(),
    receiptType: 'student_payment',
    refundWindowHours: await getRefundWindowHours(),
    totalOnly: true,
    lang,
    status: o.status === 'settled' ? 'settled' : 'paid',
    receiptId: o.id,
    // (see txCode above)
    // Transaction ID = real Paymob transaction (ledger provider_payment_id "<txId>:<orderId>");
    // never fall back to the order id, which exists even when payment failed.
    transactionCode: txCode,
    issuedAt: l?.created_at ?? o.paid_at ?? o.created_at,
    currency: o.currency,
    payer: {
      name: student.name ?? 'Student',
      email: student.email ?? undefined,
      phone: student.phone?.trim() || '-',
      id: o.student_id,
    },
    payee: {
      name: teacher.name ?? 'Teacher',
      // The teacher's code replaces the email line on the receipt.
      email: ('teacher_code' in teacher ? teacher.teacher_code : null) ?? undefined,
      id: teacherId,
    },
    lineItems: [
      // v88 — show subscription base as the first line
      {
        description: lang === 'ar' ? `${subject?.name ?? 'المقرر'}${courseCode} - اشتراك (شهر)` : `${subject?.name ?? 'Subject'}${courseCode} — subscription (1 month)`,
        amount: subscriptionTotal,
      },
      // v88 — show each fee as a separate line
      ...feesBreakdown.map((fee) => ({
        description: lang === 'ar'
          ? `${fee.name_ar || fee.name_en} (${fee.fee_kind === 'percentage' ? `${fee.value}% من ${Number(fee.base_amount).toFixed(2)}${fixedPart(fee) > 0 ? ` + ${fixedPart(fee)} جنيه` : ''}` : `${fee.value} جنيه ثابت`})`
          : `${fee.name_en || fee.name_ar} (${fee.fee_kind === 'percentage' ? `${fee.value}% of ${Number(fee.base_amount).toFixed(2)}${fixedPart(fee) > 0 ? ` + ${fixedPart(fee)} EGP` : ''}` : `${fee.value} EGP flat`})`,
        amount: Number(fee.calculated_amount),
      })),
    ],
    grossAmount: gross,
    platformShare: platform,
    teacherShare,
    notes: undefined,
  });

  // 5. Return as PDF
  const buf = Buffer.from(pdfBytes);
  const filename = `receipt_order_${o.id.slice(0, 8)}.pdf`;

  return new NextResponse(buf, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${filename}"`,
      'Content-Length': String(buf.length),
      'Cache-Control': 'private, no-cache',
    },
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
