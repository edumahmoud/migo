import { refundWindowCutoffIso } from '@/lib/finance/refund-window';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { supabaseServer } from '@/lib/supabase-server';
import { getKashierTransferConfig } from '@/lib/payment/payout-domain/adapters/kashier-transfer-config';
import { kashierTransferAdapter } from '@/lib/payment/payout-domain/adapters/kashier-transfer-adapter';
import { requireCapability, requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { generateTransactionCode, generateInternalReference } from '@/lib/payment/utils';
import { notifyUser } from '@/lib/notifications-service';
import { logPaymentEvent } from '@/lib/payment/logger';
import { isAutoPayoutLive } from '@/lib/payment/payout-domain/adapters/paymob-payout-config';
import { runAutoPayout } from '@/lib/payment/payout-domain/auto-payout-run';
import { getOpenDebitCents, applyDebitsFromPayout, toCents as debitToCents, fromCents as debitFromCents } from '@/lib/finance/teacher-debits';
import { pickWholeEntries, splitSettlement } from '@/lib/finance/settlement-plan';
import { netCompletedRefunds } from '@/lib/payment/payout-domain/repository';

/**
 * POST /api/admin/teachers/[id]/settle
 *
 * Manual settlement — the admin records that they sent money to the
 * teacher OUTSIDE the system (bank transfer, cash, wallet, etc.).
 *
 * This does:
 *   1. Find eligible financial_ledger rows (status='paid', not linked
 *      to any payout) for this teacher, up to the requested amount.
 *   2. Mark them as status='settled'.
 *   3. Create a teacher_payouts record with status='completed'
 *      (manual settlement, not through a payout provider).
 *   4. Link the ledger entries to the payout.
 *
 * Body: { amount: number, payout_method_id?: string, notes?: string }
 *
 * Returns: { success, payout_id, settled_amount, ledger_count, transaction_code }
 */

interface RouteContext { params: Promise<{ id: string }> }

const BodySchema = z.object({
  amount: z.number().positive(),
  payout_method_id: z.string().uuid().optional(),
  notes: z.string().max(500).optional(),
  // The settlement's own transfer fee (bank/wallet). Never the payment gateway
  // fee: that one is already inside teacher_share at payment time.
  transfer_fee: z.number().min(0).max(100000).optional(),
  transfer_vat: z.number().min(0).max(100000).optional(),
  // True when the admin typed the fee instead of taking it from the settings.
  fee_manual: z.boolean().optional(),
  fee_bearer: z.enum(['platform', 'teacher']).optional(),
  // The bank/wallet reference the admin fills in after making the transfer.
  transfer_reference: z.string().max(120).optional(),
});

export async function POST(request: NextRequest, ctx: RouteContext) {
  const auth = await requireCapability(request, 'payouts.execute');
  if (!auth.success) return authErrorResponse(auth);

  const adminId = auth.user.id;
  const { id: teacherId } = await ctx.params;

  // ── AUTO-PAYOUT FEATURE GATE (v87) ──
  // If the teacher has auto_payout_enabled=true AND the platform-wide
  // AUTO_PAYOUT_FEATURE_ENABLED env var is true AND Paymob disbursement
  // creds are configured → route through the REAL Paymob disbursement
  // adapter (money actually moves). Otherwise → use the existing
  // manual settle flow (DB-only status change, no real money transfer).
  const { data: teacherRow } = await supabaseServer
    .from('users')
    .select('auto_payout_enabled')
    .eq('id', teacherId)
    .maybeSingle();
  const autoPayoutEnabledForTeacher =
    (teacherRow as { auto_payout_enabled: boolean | null } | null)?.auto_payout_enabled === true;
  const useAutoPayout = autoPayoutEnabledForTeacher && isAutoPayoutLive();

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: 'المبلغ مطلوب ويجب أن يكون موجبًا' }, { status: 400 });
  }

  const { amount: requestedAmountRaw, payout_method_id, notes } = parsed.data;
  let transferFee = Math.round((parsed.data.transfer_fee ?? 0) * 100) / 100;
  let transferVat = Math.round((parsed.data.transfer_vat ?? 0) * 100) / 100;
  const feeManual = parsed.data.fee_manual === true;
  const feeBearer: 'platform' | 'teacher' = parsed.data.fee_bearer ?? 'platform';
  const transferReference = (parsed.data.transfer_reference ?? '').trim() || null;
  // The admin asks for a GROSS amount out of the ledger. What the teacher still
  // owes us (a refund of an already-settled share, or a gateway fee he bore)
  // comes off the transfer only — see settlement-plan.ts for why the ledger has
  // to be consumed in full. Nothing is withheld when he owes nothing.
  const openDebitCents = await getOpenDebitCents(teacherId, 'EGP');
  const requestedCents = debitToCents(requestedAmountRaw);
  if (requestedCents <= 0) {
    return NextResponse.json({
      success: false,
      error: 'المبلغ مطلوب ويجب أن يكون موجبًا',
    }, { status: 400 });
  }
  if (openDebitCents >= requestedCents) {
    return NextResponse.json({
      success: false,
      error: `كل المبلغ المطلوب مسوّى بالفعل في صورة مديونية مستحقة (${debitFromCents(openDebitCents).toFixed(2)} EGP).`,
    }, { status: 400 });
  }

  // ── AUTO-PAYOUT (real money, no confirmation click) ──
  // Only when: teacher toggle ON + AUTO_PAYOUT_FEATURE_ENABLED + Paymob
  // Payouts credentials. The safety check lives on the payout method
  // (active + admin-verified). Amount is computed server-side (teacher
  // share, net of commission); the client amount is ignored.
  if (useAutoPayout) {
    const out = await runAutoPayout(teacherId, adminId);
    if (out.status === 'sent' || out.status === 'already') {
      return NextResponse.json({
        success: true,
        auto_payout: true,
        payout_id: out.payoutId,
        status: out.payoutStatus,
        settled_amount: out.amount,
        currency: 'EGP',
        message:
          out.status === 'already'
            ? 'هذا التحويل أُرسل بالفعل ولم يُرسل مرة أخرى'
            : out.payoutStatus === 'completed'
            ? `تم تحويل ${out.amount.toFixed(2)} EGP للمعلم`
            : `بدأ تحويل ${out.amount.toFixed(2)} EGP، في انتظار تأكيد Paymob`,
        notes: notes ?? null,
      });
    }
    const msg =
      out.status === 'skipped'
        ? out.issues?.[0] ?? 'التحويل التلقائي غير متاح الآن'
        : `فشل التحويل التلقائي: ${out.error}`;
    return NextResponse.json({ success: false, auto_payout: true, error: msg }, { status: out.status === 'skipped' ? 400 : 500 });
  }

  const now = new Date().toISOString();

  // 1. Find eligible ledger entries (status='paid', not linked to any payout)
  const { data: eligibleEntries, error: eligibleErr } = await supabaseServer
    .from('financial_ledger')
    .select('id, teacher_share, order_id, student_id, subject_id, currency, gross_amount, platform_share, gateway_fee, net_amount, commission_rate, gateway_id, provider_payment_id')
    .eq('teacher_id', teacherId)
    .eq('status', 'paid')
    .lte('created_at', await refundWindowCutoffIso()) // pending until the refund window passes
    .order('created_at', { ascending: true });

  if (eligibleErr) {
    return NextResponse.json({ success: false, error: 'تعذّر جلب السجلات المالية' }, { status: 500 });
  }

  // Filter out entries already linked to payouts
  const eligibleIds = (eligibleEntries ?? []).map((e: { id: string }) => e.id);
  if (eligibleIds.length === 0) {
    return NextResponse.json({ success: false, error: 'لا توجد مبالغ متاحة للتسوية لهذا المعلم' }, { status: 400 });
  }

  const { data: linkedIds } = await supabaseServer
    .from('teacher_payout_ledger_entries')
    .select('ledger_id')
    .in('ledger_id', eligibleIds);

  const linkedSet = new Set((linkedIds ?? []).map((l: { ledger_id: string }) => l.ledger_id));
  const unlinkedEntries = (eligibleEntries ?? []).filter((e: { id: string }) => !linkedSet.has(e.id));

  if (unlinkedEntries.length === 0) {
    return NextResponse.json({ success: false, error: 'كل المبالغ تمت تسويتها بالفعل' }, { status: 400 });
  }

  // A sale keeps its full share in the ledger after a partial refund, so the
  // refunded part is netted out here — the payout must not pay it back out.
  // Same call the batch route and the teacher statement use.
  const nettedEntries = await netCompletedRefunds(unlinkedEntries as Array<{ id: string; teacher_share: unknown; gross_amount?: unknown }>);
  if (nettedEntries.length === 0) {
    return NextResponse.json({ success: false, error: 'كل المبالغ المتاحة اتردت للطلاب بالفعل' }, { status: 400 });
  }

  // 2. Select whole entries up to the requested (gross) amount. A row bigger
  //    than what is left is skipped, never part-settled: the row is marked
  //    settled as a whole, so a partial pick would delete the rest of its money
  //    from the teacher's balance.
  const { picked: selectedEntries } = pickWholeEntries(
    (nettedEntries as unknown as Array<{ id: string; teacher_share: number; order_id: string; student_id: string; subject_id: string; currency: string; gross_amount: number; platform_share: number; gateway_fee: number; net_amount: number; commission_rate: number; gateway_id: string | null; provider_payment_id: string }>),
    requestedCents,
  );

  if (selectedEntries.length === 0) {
    return NextResponse.json({ success: false, error: 'لا توجد مبالغ كافية للتسوية' }, { status: 400 });
  }

  // Gross = what leaves the ledger. The debt comes off the transfer.
  const settledAmount = selectedEntries.reduce((sum, e) => sum + Number(e.teacher_share), 0);
  const split = splitSettlement({ grossCents: debitToCents(settledAmount), openDebitCents });
  if (split.transferCents <= 0) {
    return NextResponse.json({
      success: false,
      error: `كل المبلغ المطلوب مسوّى بالفعل في صورة مديونية مستحقة (${debitFromCents(openDebitCents).toFixed(2)} EGP).`,
    }, { status: 400 });
  }
  const withheldCents = split.withheldCents;
  const transferAmount = debitFromCents(split.transferCents);
  // What actually leaves the platform's account to the teacher.
  // The fee comes from the payment gateway, never from a percentage typed by
  // hand. Kashier quotes it before the transfer (fee-inquiry); Paymob returns
  // it with the transfer itself, so when no quote is possible we record no fee
  // rather than a made-up one.
  if (parsed.data.transfer_fee === undefined && parsed.data.transfer_vat === undefined) {
    if (getKashierTransferConfig()) {
      try {
        const quote = await kashierTransferAdapter.inquireFee(transferAmount, 'wallet');
        transferFee = quote.feeAmount;
        transferVat = quote.vatAmount;
      } catch {
        transferFee = 0;
        transferVat = 0;
      }
    }
  }
  const transferFeeTotal = Math.round((transferFee + transferVat) * 100) / 100;
  const netTransferAmount = Math.round((transferAmount - (feeBearer === 'teacher' ? transferFeeTotal : 0)) * 100) / 100;
  if (netTransferAmount <= 0) {
    return NextResponse.json({
      success: false,
      error: 'رسوم التحويل أكبر من أو تساوي المبلغ المستحق — خلّي المنصة تتحمل الرسوم.',
    }, { status: 400 });
  }
  const currency = selectedEntries[0].currency;
  const transactionCode = generateTransactionCode();
  const internalReference = generateInternalReference();

  // 3. Get teacher's default payout method (for snapshot)
  let methodType = 'bank_account';
  let methodLabel = 'تحويل يدوي';
  let methodMasked = '—';
  if (payout_method_id) {
    const { data: method } = await supabaseServer
      .from('teacher_payout_methods')
      .select('method_type, display_label, details_masked')
      .eq('id', payout_method_id)
      .eq('teacher_id', teacherId)
      .maybeSingle();
    if (method) {
      const m = method as { method_type: string; display_label: string; details_masked: string };
      methodType = m.method_type;
      methodLabel = m.display_label;
      methodMasked = m.details_masked;
    }
  } else {
    // Try to get the default method
    const { data: defaultMethod } = await supabaseServer
      .from('teacher_payout_methods')
      .select('id, method_type, display_label, details_masked')
      .eq('teacher_id', teacherId)
      .eq('is_default', true)
      .eq('is_active', true)
      .maybeSingle();
    if (defaultMethod) {
      const m = defaultMethod as { id: string; method_type: string; display_label: string; details_masked: string };
      methodType = m.method_type;
      methodLabel = m.display_label;
      methodMasked = m.details_masked;
    }
  }

  // 4. Create teacher_payouts record (status='completed' — manual settlement)
  const { data: payout, error: payoutErr } = await supabaseServer
    .from('teacher_payouts')
    .insert({
      teacher_id: teacherId,
      payout_method_id: payout_method_id ?? null,
      payout_method_type: methodType,
      payout_method_display_label: methodLabel,
      payout_method_masked: methodMasked,
      // The payout records the money that moved, not the ledger it consumed.
      amount: transferAmount,
      currency,
      status: 'completed',
      idempotency_key: `settle_${teacherId}_${transferAmount.toFixed(2)}_${selectedEntries.map(e=>e.id).sort().join(',')}_${Date.now()}`,
      internal_reference: internalReference,
      provider_reference: transactionCode,
      transfer_fee: transferFee,
      transfer_vat: transferVat,
      transfer_fee_manual: feeManual,
      fee_bearer: feeBearer,
      transfer_reference: transferReference,
      initiated_by: adminId,
      initiated_at: now,
      executed_at: now,
    })
    .select('id')
    .single();

  if (payoutErr) {
    console.error('[settle] payout insert failed', payoutErr);
    return NextResponse.json({ success: false, error: `فشل إنشاء سجل التسوية: ${payoutErr.message}` }, { status: 500 });
  }

  const payoutId = (payout as { id: string }).id;

  // The platform bore the transfer fee: book it as a platform expense so it
  // shows in the accounts. The teacher's share is untouched.
  if (transferFeeTotal > 0 && feeBearer === 'platform') {
    try {
      const { data: teacherRow } = await supabaseServer
        .from('users')
        .select('name')
        .eq('id', teacherId)
        .maybeSingle();
      const teacherName = (teacherRow as { name?: string } | null)?.name ?? 'معلم';
      const { data: expense } = await supabaseServer
        .from('platform_expenses')
        .insert({
          title: `رسوم تحويل تسوية — ${teacherName}`.slice(0, 120),
          category: 'other',
          amount: transferFeeTotal,
          expense_date: new Date().toISOString().slice(0, 10),
          recurrence: 'none',
          note: `رسوم تحويل التسوية ${transferFee.toFixed(2)} + ضريبة ${transferVat.toFixed(2)} — ${transactionCode} (وليست رسوم بوابة على عملية دفع).`.slice(0, 500),
          created_by: adminId,
        })
        .select('id')
        .single();
      const expenseId = (expense as { id?: string } | null)?.id;
      if (expenseId) {
        await supabaseServer
          .from('teacher_payouts')
          .update({ fee_expense_id: expenseId })
          .eq('id', payoutId);
      }
    } catch (e) {
      console.warn('[settle] transfer fee expense failed (non-fatal)', e instanceof Error ? e.message : e);
    }
  }

  // The withheld part clears the open debits, oldest first — same call the
  // auto-payout completion uses, so both paths leave the same balance.
  if (withheldCents > 0) {
    try {
      await applyDebitsFromPayout({ teacherId, currency, payoutCents: withheldCents });
    } catch (e) {
      console.warn('[settle] clearing withheld debits failed (non-fatal):', e instanceof Error ? e.message : e);
    }
  }

  // 5. Mark the settled ledger rows. The link insert can only succeed for a
  //    payout that is still 'pending' (trigger check_payout_ledger_integrity),
  //    and this route writes the payout as completed — so the ledger status is
  //    the record of what a manual settlement consumed. The error is logged
  //    instead of swallowed so a rejected link is never invisible.
  for (const entry of selectedEntries) {
    const { error: linkErr } = await supabaseServer
      .from('teacher_payout_ledger_entries')
      .insert({
        payout_id: payoutId,
        ledger_id: entry.id,
        teacher_id: teacherId,
        amount_settled: Number(entry.teacher_share),
        currency: entry.currency,
        settled_at: now,
      });
    if (linkErr) {
      console.warn('[settle] ledger link not written (payout is already completed):', linkErr.message);
    }

    // Mark as settled
    await supabaseServer
      .from('financial_ledger')
      .update({ status: 'settled', updated_at: now })
      .eq('id', entry.id)
      .eq('status', 'paid');
  }

  // 5b. Take pending refund amounts (refunds of already-settled sales) out of this payout
  const { data: dedRaw } = await supabaseServer.rpc('apply_refund_recoveries', {
    p_teacher_id: teacherId, p_payout_id: payoutId, p_available: transferAmount,
  });
  const refundDeduction = Number(dedRaw ?? 0);
  const netTransfer = transferAmount - refundDeduction;

  // 6. Write audit log
  await supabaseServer
    .from('teacher_payout_audit_log')
    .insert({
      payout_id: payoutId,
      teacher_id: teacherId,
      event: 'payout.completed',
      actor_id: adminId,
      details: {
        action: 'manual_settlement',
        amount: transferAmount,
        settled_gross: settledAmount,
        withheld: debitFromCents(withheldCents),
        currency,
        ledger_count: selectedEntries.length,
        notes: notes ?? null,
        transaction_code: transactionCode,
        refund_deduction: refundDeduction,
        net_transfer: netTransfer,
      },
    });

  // The payout audit table above is the payout's own trail; this is the platform-wide log entry,
  // in the same shape as every other privileged action.
  await recordAuditEvent({
    request,
    category: 'finance',
    action: 'teacher_payout.settled',
    severity: 'notice',
    actor: { id: adminId, email: auth.user.email ?? null, role: auth.role ?? null },
    target: { type: 'teacher', id: teacherId, label: transactionCode },
    after: {
      payout_id: payoutId,
      settled_gross: settledAmount,
      withheld_debit: debitFromCents(withheldCents),
      refund_deduction: refundDeduction,
      transfer_amount: transferAmount,
      net_transfer: netTransfer,
      currency,
      ledger_count: selectedEntries.length,
    },
    metadata: { transaction_code: transactionCode, notes: notes ?? null },
  });

  console.info('[settle] settlement complete', {
    teacherId, payoutId, settledAmount, ledgerCount: selectedEntries.length, transactionCode,
  });

  // 7. Notify the teacher (G6) — non-blocking, best-effort. Failures are logged
  //    but never fail the settlement itself.
  notifyUser(
    teacherId,
    'payout',
    'تم تسجيل تسوية دفعتك',
    `تم تسجيل تسوية ${settledAmount.toFixed(2)} ${currency} لصالحك، والتحويل بيتم من المنصة. رمز العملية: ${transactionCode}. عدد العمليات: ${selectedEntries.length}.` +
    (withheldCents > 0 ? ` خُصم ${debitFromCents(withheldCents).toFixed(2)} ${currency} مديونية مستردات.` : '') +
    (refundDeduction > 0 ? ` خُصم ${refundDeduction.toFixed(2)} ${currency} مستردات، والصافي المحوَّل ${netTransfer.toFixed(2)} ${currency}.` : ''),
    'financialManagement:history',
  ).catch((err) => {
    console.warn('[settle] notifyUser failed (non-fatal):', err?.message || err);
  });

  return NextResponse.json({
    success: true,
    payout_id: payoutId,
    transaction_code: transactionCode,
    settled_amount: Number(settledAmount.toFixed(2)),
    transfer_amount: Number(transferAmount.toFixed(2)),
    withheld_amount: Number(debitFromCents(withheldCents).toFixed(2)),
    currency,
    ledger_count: selectedEntries.length,
    refund_deduction: Number(refundDeduction.toFixed(2)),
    net_transfer: Number(netTransfer.toFixed(2)),
    transfer_fee: transferFee,
    transfer_vat: transferVat,
    transfer_fee_total: transferFeeTotal,
    fee_manual: feeManual,
    fee_bearer: feeBearer,
    transfer_reference: transferReference,
    net_transfer_after_fee: netTransferAmount,
    message: `تم تسجيل التسوية — التحويل يدوي: ${netTransferAmount.toFixed(2)} ${currency} (${selectedEntries.length} عملية)` +
      (withheldCents > 0 ? ` · خُصم ${debitFromCents(withheldCents).toFixed(2)} مديونية` : '') +
      (refundDeduction > 0 ? ` · خُصم ${refundDeduction.toFixed(2)} مستردات، الصافي ${netTransfer.toFixed(2)}` : ''),
  });
}

import { apiNotFound } from '@/lib/api-not-found';
import { recordAuditEvent } from '@/lib/audit/record';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
