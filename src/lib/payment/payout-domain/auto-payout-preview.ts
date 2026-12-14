/**
 * Auto-payout preview: everything the admin must see (and confirm) before
 * real money is sent to a teacher, computed server-side.
 *
 * Amount = the teacher's share of all eligible (paid, unlinked) ledger
 * entries. `teacher_share` is already net of the platform commission, so
 * the platform's cut is never sent. The amount is NEVER taken from the
 * client; the client only echoes it back to confirm.
 */

import { createHash } from 'crypto';
import { supabaseServer } from '@/lib/supabase-server';
import { resolvePayoutMethod } from '@/lib/payment/payout-methods-repository';
import { getEligibleLedgerEntries } from './repository';
import { buildRecipient, validateAmountForIssuer } from './adapters/paymob-recipient';

export interface AutoPayoutPreview {
  ok: boolean;
  issues: string[];
  teacherName: string | null;
  currency: 'EGP';
  /** Net payout amount (teacher share, after commission and after the teacher's debts), 2 decimals. */
  amount: number;
  /** The part of the eligible balance that pays off open debts instead of being sent. */
  withheld: number;
  grossTotal: number;
  platformShareTotal: number;
  entryCount: number;
  ledgerEntryIds: string[];
  methodId: string | null;
  methodType: string | null;
  methodMasked: string | null;
  recipientName: string | null;
  verified: boolean;
  /** Deterministic: the same set of entries always yields the same key. */
  idempotencyKey: string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function normalizeName(s: string): string {
  return s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

export async function buildAutoPayoutPreview(teacherId: string): Promise<AutoPayoutPreview> {
  const issues: string[] = [];
  const out: AutoPayoutPreview = {
    ok: false,
    issues,
    teacherName: null,
    currency: 'EGP',
    amount: 0,
    withheld: 0,
    grossTotal: 0,
    platformShareTotal: 0,
    entryCount: 0,
    ledgerEntryIds: [],
    methodId: null,
    methodType: null,
    methodMasked: null,
    recipientName: null,
    verified: false,
    idempotencyKey: null,
  };

  const { data: teacher } = await supabaseServer
    .from('users')
    .select('name, role')
    .eq('id', teacherId)
    .maybeSingle();
  out.teacherName = (teacher as { name: string | null } | null)?.name ?? null;

  // Eligible balance (EGP only)
  const entries = (await getEligibleLedgerEntries(teacherId)).filter(
    (e) => String(e.currency ?? 'EGP').toUpperCase() === 'EGP',
  );
  if (entries.length === 0) issues.push('لا يوجد رصيد متاح للتحويل');
  if (entries.length >= 500) issues.push('عدد السجلات كبير جداً، قسّم التسوية يدوياً');
  out.ledgerEntryIds = entries.map((e) => String(e.id)).sort();
  out.entryCount = entries.length;
  // The payout consumes the whole eligible balance from the ledger; the debt it
  // withholds comes off the transfer, never off the ledger (see settlement-plan.ts).
  const eligibleCents = entries.reduce((s, e) => s + Math.round(Number(e.teacher_share) * 100), 0);
  const { data: debitRows } = await supabaseServer
    .from('teacher_debits')
    .select('amount, applied_amount, currency, status')
    .eq('teacher_id', teacherId)
    .eq('status', 'open');
  const openDebitCents = (debitRows ?? []).reduce((sum, d: { amount: number | string; applied_amount: number | string; currency: string | null }) => {
    if (String(d.currency ?? 'EGP').toUpperCase() !== 'EGP') return sum;
    return sum + Math.round(Number(d.amount) * 100) - Math.round(Number(d.applied_amount ?? 0) * 100);
  }, 0);
  const withheldCents = Math.min(Math.max(0, openDebitCents), eligibleCents);
  out.withheld = round2(withheldCents / 100);
  out.amount = round2((eligibleCents - withheldCents) / 100);
  if (entries.length > 0 && out.amount <= 0) {
    issues.push(`الرصيد كله مسوّى في صورة مديونية مستحقة (${(withheldCents / 100).toFixed(2)} جنيه) — لا يوجد مبلغ للتحويل`);
  }
  out.grossTotal = round2(entries.reduce((s, e) => s + Number(e.gross_amount ?? 0), 0));
  out.platformShareTotal = round2(entries.reduce((s, e) => s + Number(e.platform_share ?? 0), 0));

  // Default, active method
  const { data: m } = await supabaseServer
    .from('teacher_payout_methods')
    .select('id')
    .eq('teacher_id', teacherId)
    .eq('is_default', true)
    .eq('is_active', true)
    .maybeSingle();
  const methodId = (m as { id: string } | null)?.id ?? null;
  if (!methodId) {
    issues.push('لا توجد طريقة استلام افتراضية مفعّلة لهذا المعلم');
  } else {
    out.methodId = methodId;
    let resolved: Awaited<ReturnType<typeof resolvePayoutMethod>> = null;
    try {
      resolved = await resolvePayoutMethod(methodId, teacherId);
    } catch {
      resolved = null;
    }
    if (!resolved) {
      issues.push('تعذّر قراءة طريقة الاستلام');
    } else {
      out.methodType = resolved.method_type;
      out.methodMasked = resolved.details_masked;
      out.verified = !!resolved.verified_at;
      if (!resolved.verified_at) issues.push('طريقة الاستلام لم يتم توثيقها من الأدمن بعد');
      const built = buildRecipient(resolved.method_type, resolved.details as unknown as Record<string, unknown>);
      if (!built.ok) {
        issues.push(built.reason);
      } else {
        out.recipientName = built.recipient.fullName;
        const amountErr = out.amount > 0 ? validateAmountForIssuer(built.recipient.issuer, out.amount) : null;
        if (amountErr) issues.push(amountErr);
      }
    }
  }

  if (out.ledgerEntryIds.length > 0) {
    const h = createHash('sha256').update(out.ledgerEntryIds.join(',')).digest('hex').slice(0, 32);
    out.idempotencyKey = `auto_${teacherId}_${h}`;
  }
  out.ok = issues.length === 0;
  return out;
}

/** Safe-to-return view (no ledger ids, no internal key). */
export function publicPreview(p: AutoPayoutPreview) {
  return {
    ok: p.ok,
    issues: p.issues,
    teacher_name: p.teacherName,
    currency: p.currency,
    amount: p.amount,
    withheld: p.withheld,
    gross_total: p.grossTotal,
    platform_share_total: p.platformShareTotal,
    entry_count: p.entryCount,
    method_type: p.methodType,
    method_masked: p.methodMasked,
    recipient_name: p.recipientName,
    verified: p.verified,
  };
}
