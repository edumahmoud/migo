import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { buildReceiptPdf, parseReceiptLang } from '@/lib/pdf/receipt';
import { resolveTransactionCode } from '@/lib/pdf/tx-code';
import { getReceiptLogo } from '@/lib/pdf/institution-logo';
import { adminReceiptTotals } from '@/lib/finance/receipt-totals';
import { receiptLineDescription } from '@/lib/finance/receipt-line';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * GET /api/admin/financial-ledger/[id]/receipt
 *
 * Generates a PDF receipt for a single financial ledger row.
 * Useful for audit / record-keeping / sending to teachers.
 *
 * Receipt content:
 *   - Payer: the student (name + email)
 *   - Payee: the teacher (name + email)
 *   - Line item: subject name + gross_amount
 *   - Totals: gross, platform_share, teacher_share
 *   - Metadata: receipt ID (= ledger row ID), transaction code
 *     (= provider_payment_id), issue date = created_at
 *
 * Authorization: admin/superadmin only.
 */
export async function GET(request: NextRequest, ctx: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id: ledgerId } = await ctx.params;
  const lang = parseReceiptLang(request.url);

  // Fetch the ledger row + JOIN student + teacher + subject names
  const { data: ledger, error } = await supabaseServer
    .from('financial_ledger')
    .select(`
      id, order_id, student_id, subject_id, teacher_id,
      provider_payment_id, currency,
      gross_amount, platform_share, teacher_share,
      gateway_fee, gateway_fee_mode, gateway_fee_teacher, gateway_fee_platform, gateway_order_id,
      commission_rate, status, created_at
    `)
    .eq('id', ledgerId)
    .maybeSingle();

  if (error || !ledger) {
    return NextResponse.json(
      { success: false, error: 'السجل المالي غير موجود' },
      { status: 404 },
    );
  }

  const l = ledger as {
    id: string;
    order_id: string;
    student_id: string;
    subject_id: string;
    teacher_id: string;
    provider_payment_id: string;
    currency: string;
    gross_amount: number | string;
    platform_share: number | string;
    teacher_share: number | string;
    gateway_fee: number | string | null;
    gateway_fee_mode: string | null;
    gateway_order_id: string | null;
    gateway_fee_teacher: number | string | null;
    gateway_fee_platform: number | string | null;
    commission_rate: number | string;
    status: string;
    created_at: string;
  };

  // Batch-fetch student + teacher + subject display names
  const userIds = [l.student_id, l.teacher_id].filter(Boolean);
  const userMap = new Map<string, { name: string | null; email: string | null; teacher_code: string | null }>();
  if (userIds.length > 0) {
    const { data: users } = await supabaseServer
      .from('users')
      .select('id, name, email, teacher_code')
      .in('id', userIds);
    for (const u of (users ?? []) as Array<{ id: string; name: string | null; email: string | null; teacher_code: string | null }>) {
      userMap.set(u.id, { name: u.name, email: u.email, teacher_code: u.teacher_code });
    }
  }

  const { data: subjectRow } = await supabaseServer
    .from('subjects')
    .select('name, join_code')
    .eq('id', l.subject_id)
    .maybeSingle();
  const subjectRec = subjectRow as { name: string; join_code: string | null } | null;
  const subjectName = `${subjectRec?.name ?? 'Unknown subject'}${subjectRec?.join_code?.trim() ? ` (${subjectRec.join_code.trim()})` : ''}`;

  // The plan that was bought: the course alone does not say what the student paid for, and the
  // plan label is what the teacher and the student recognise on the receipt.
  let planLabel: string | null = null;
  {
    const { data: orderRow } = await supabaseServer
      .from('orders')
      .select('plan_id')
      .eq('id', l.order_id)
      .maybeSingle();
    const planId = (orderRow as { plan_id: string | null } | null)?.plan_id ?? null;
    if (planId) {
      const { data: planRow } = await supabaseServer
        .from('subject_subscription_plans')
        .select('period_label, period_type, duration_days')
        .eq('id', planId)
        .maybeSingle();
      const plan = planRow as { period_label: string | null; period_type: string | null; duration_days: number | null } | null;
      const label = plan?.period_label?.trim();
      planLabel = label || (plan?.duration_days ? `${plan.duration_days} يوم` : null);
    }
  }

  const student = userMap.get(l.student_id) ?? { name: 'Student', email: null, teacher_code: null };
  const teacher = userMap.get(l.teacher_id) ?? { name: 'Teacher', email: null, teacher_code: null };

  // Build the receipt
  const pdfBytes = await buildReceiptPdf({
    logo: await getReceiptLogo(),
    receiptType: 'admin_transaction',
    lang,
    receiptId: l.id,
    transactionCode: await resolveTransactionCode(l.order_id, l.provider_payment_id),
    providerOrderId: l.gateway_order_id ?? undefined,
    status: l.status === 'settled' ? 'settled' : (l.status === 'paid' ? 'paid' : undefined),
    issuedAt: l.created_at,
    currency: l.currency,
    payer: {
      name: student.name ?? 'Student',
      email: student.email ?? undefined,
      id: l.student_id,
    },
    payee: {
      name: teacher.name ?? 'Teacher',
      email: teacher.teacher_code ?? undefined, // teacher code replaces the email line
      id: l.teacher_id,
    },
    lineItems: [
      {
        description: receiptLineDescription(subjectName, planLabel),
        amount: Number(l.gross_amount),
      },
    ],
    // Every line is the money each side actually keeps, plus the gateway fee on its
    // own line: a deducted fee posted after the row was priced is still inside the
    // stored platform share, so it is taken out here instead of being added back.
    ...adminReceiptTotals(l),
    notes: undefined,
  });

  // Return as application/pdf
  const buf = Buffer.from(pdfBytes);
  const filename = `receipt_${l.id.slice(0, 8)}.pdf`;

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
