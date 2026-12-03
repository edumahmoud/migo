import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { buildReceiptPdf, parseReceiptLang } from '@/lib/pdf/receipt';
import { resolveTransactionCode } from '@/lib/pdf/tx-code';
import { getReceiptLogo } from '@/lib/pdf/institution-logo';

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
      gateway_fee, gateway_fee_teacher, gateway_fee_platform,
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

  const student = userMap.get(l.student_id) ?? { name: 'Student', email: null, teacher_code: null };
  const teacher = userMap.get(l.teacher_id) ?? { name: 'Teacher', email: null, teacher_code: null };

  // Build the receipt
  const pdfBytes = await buildReceiptPdf({
    logo: await getReceiptLogo(),
    receiptType: 'admin_transaction',
    lang,
    receiptId: l.id,
    transactionCode: await resolveTransactionCode(l.order_id, l.provider_payment_id),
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
        description: subjectName,
        amount: Number(l.gross_amount),
      },
    ],
    grossAmount: Number(l.gross_amount),
    platformShare: Number(l.platform_share),
    teacherShare: Number(l.teacher_share),
    // Deducted-mode rows carry the per-side fee split; show the full breakdown only
    // then, so legacy on_top rows (all zeros) keep the simple 3-line totals.
    ...(Number(l.gateway_fee_teacher ?? 0) + Number(l.gateway_fee_platform ?? 0) > 0
      ? {
          gatewayFee: {
            total: Number(l.gateway_fee ?? 0),
            teacher: Number(l.gateway_fee_teacher ?? 0),
            platform: Number(l.gateway_fee_platform ?? 0),
          },
          // platform_share is stored net of the platform's fee share; add it back to
          // show the commission (percentage + fixed) the platform charged.
          platformCommission: Number(l.platform_share) + Number(l.gateway_fee_platform ?? 0),
        }
      : {}),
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
