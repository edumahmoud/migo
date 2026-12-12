import { NextRequest, NextResponse } from 'next/server';
import { teacherPayoutReference } from '@/lib/payment/payout-domain/teacher-reference';
import { payoutReceiptDeductions } from '@/lib/payment/payout-domain/receipt-deductions';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';
import { buildReceiptPdf, parseReceiptLang } from '@/lib/pdf/receipt';
import { getReceiptLogo } from '@/lib/pdf/institution-logo';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * GET /api/teacher/payouts/[id]/receipt
 *
 * Generates a PDF receipt for a teacher's own payout. The teacher
 * must be the owner of the payout (payout.teacher_id = auth.uid()).
 * Admin/superadmin can also access any payout's receipt.
 *
 * Receipt content:
 *   - Payer: the platform (AttenDo)
 *   - Payee: the teacher (name + email)
 *   - Line items: one row per linked ledger entry (subject name + share)
 *   - Totals: gross = payout.amount, platform_share = 0 (already
 *     deducted before payout), teacher_share = payout.amount
 *
 * Authorization: any authenticated user, but payout must belong to
 * the caller (teacher) OR caller must be admin/superadmin.
 */
export async function GET(request: NextRequest, ctx: RouteContext) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id: payoutId } = await ctx.params;
  const lang = parseReceiptLang(request.url);
  const callerId = auth.user.id;
  // authenticateRequest doesn't preload the role; fetch it from DB.
  const callerRole = await getUserRole(callerId);

  // 1. Fetch the payout + verify ownership (or admin override)
  const { data: payout, error } = await supabaseServer
    .from('teacher_payouts')
    .select(`
      id, teacher_id, amount, currency, status,
      payout_method_type, payout_method_display_label, payout_method_masked,
      internal_reference, provider_reference, transfer_reference,
      refund_deduction, transfer_fee, transfer_vat, fee_bearer,
      initiated_at, executed_at, created_at
    `)
    .eq('id', payoutId)
    .maybeSingle();

  if (error || !payout) {
    return NextResponse.json(
      { success: false, error: 'الدفعة غير موجودة' },
      { status: 404 },
    );
  }

  const p = payout as {
    id: string;
    teacher_id: string;
    amount: number | string;
    currency: string;
    status: string;
    payout_method_type: string;
    payout_method_display_label: string;
    payout_method_masked: string;
    internal_reference: string;
    provider_reference: string | null;
    initiated_at: string;
    executed_at: string | null;
    created_at: string;
    // Stored deduction columns, all NOT NULL with a default (v213 / v289 / v290).
    // They are selected above; the receipt reads them and never recomputes them.
    refund_deduction: number | string;
    transfer_fee: number | string;
    transfer_vat: number | string;
    fee_bearer: 'platform' | 'teacher';
  };

  const isOwner = p.teacher_id === callerId;
  const isAdmin = callerRole === 'admin' || callerRole === 'superadmin';
  if (!isOwner && !isAdmin) {
    return NextResponse.json(
      { success: false, error: 'غير مصرح — هذه الدفعة ليست ملكاً لك' },
      { status: 403 },
    );
  }

  // Refuse receipt for non-completed payouts (avoid fake receipts)
  if (p.status !== 'completed') {
    return NextResponse.json(
      { success: false, error: `لا يمكن إنشاء إيصال لدفعة بحالة: ${p.status}` },
      { status: 400 },
    );
  }

  // 2. Fetch linked ledger entries (for line items)
  const { data: linkedEntries } = await supabaseServer
    .from('teacher_payout_ledger_entries')
    .select(`
      amount_settled, currency, settled_at,
      ledger:financial_ledger!inner (
        id, order_id, subject_id, gross_amount, teacher_share,
        commission_rate, created_at
      )
    `)
    .eq('payout_id', payoutId);

  // 3. Fetch teacher display name
  const { data: teacherRow } = await supabaseServer
    .from('users')
    .select('name, teacher_code')
    .eq('id', p.teacher_id)
    .maybeSingle();
  const teacher = teacherRow as { name: string | null; teacher_code: string | null } | null;

  // 4. Fetch subject names for each linked entry (batch)
  const subjectIds = (linkedEntries ?? [])
    .map((e: any) => e?.ledger?.subject_id)
    .filter(Boolean) as string[];
  const subjectMap = new Map<string, string>();
  if (subjectIds.length > 0) {
    const { data: subjects } = await supabaseServer
      .from('subjects')
      .select('id, name, join_code')
      .in('id', subjectIds);
    for (const s of (subjects ?? []) as Array<{ id: string; name: string; join_code: string | null }>) {
      subjectMap.set(s.id, `${s.name}${s.join_code?.trim() ? ` (${s.join_code.trim()})` : ''}`);
    }
  }

  // 5. Build line items
  const lineItems = (linkedEntries ?? []).map((e: any) => {
    const ledger = e.ledger as { subject_id: string; gross_amount: number } | null;
    const subjectName = ledger ? (subjectMap.get(ledger.subject_id) ?? 'Subject') : 'Subject';
    return {
      description: lang === 'ar' ? `${subjectName} (الإجمالي ${Number(ledger?.gross_amount ?? 0).toFixed(2)})` : `${subjectName} (gross ${Number(ledger?.gross_amount ?? 0).toFixed(2)})`,
      amount: Number(e.amount_settled),
    };
  });

  // 6. Deductions actually taken from the teacher, from stored fields only.
  const deductions = payoutReceiptDeductions(p, lang);
  const deductedTotal = Math.round(deductions.reduce((sum, d) => sum + d.amount, 0) * 100) / 100;
  const grossAmount = Math.round(Number(p.amount) * 100) / 100;

  // 7. Build the PDF
  const pdfBytes = await buildReceiptPdf({
    logo: await getReceiptLogo(),
    receiptType: 'teacher_payout',
    lang,
    receiptId: p.id,
    // What the teacher can match in their bank statement: the transfer number the
    // admin typed for a manual settlement, or the gateway's reference for an
    // automatic one. Our generated codes stay internal, and a blank row stays blank.
    transactionCode: teacherPayoutReference(p) ?? '—',
    issuedAt: p.executed_at ?? p.created_at,
    currency: p.currency,
    payer: {
      name: lang === 'ar' ? 'AttenDo (المنصة)' : 'AttenDo (Platform)',
      email: 'payouts@attendo.local',
      id: 'platform',
    },
    payee: {
      name: teacher?.name ?? 'Teacher',
      email: teacher?.teacher_code ?? undefined, // teacher code replaces the email line
      id: p.teacher_id,
    },
    lineItems: lineItems.length > 0 ? lineItems : [
      { description: lang === 'ar' ? `تحويل عبر ${p.payout_method_display_label} (${p.payout_method_masked})` : `Payout via ${p.payout_method_display_label} (${p.payout_method_masked})`, amount: Number(p.amount) },
    ],
    grossAmount,
    platformShare: 0, // Platform's share was already deducted before the payout
    // The net the teacher received: the stored gross minus the stored deductions.
    teacherShare: Math.round((grossAmount - deductedTotal) * 100) / 100,
    ...(deductions.length > 0 ? { deductions } : {}),
    notes: lang === 'ar' ? `الطريقة: ${p.payout_method_display_label} (${p.payout_method_masked})` : `Method: ${p.payout_method_display_label} (${p.payout_method_masked}) • Initiated: ${p.initiated_at}`,
  });

  // 8. Return as PDF
  const buf = Buffer.from(pdfBytes);
  const filename = `payout_receipt_${p.id.slice(0, 8)}.pdf`;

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
