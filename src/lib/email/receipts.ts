/**
 * Receipt emails for students: one for each purchase, one for each completed refund.
 *
 * A sweep looks at recent paid purchases / completed refunds that have no row in
 * email_receipts, claims each one (unique kind + ref_key, so two parallel sweeps never
 * send twice), sends it, and records the result. A failed send is retried by the next
 * sweep (at most 3 attempts). Never throws and never blocks a payment or a refund:
 * callers run it after the response with triggerReceiptSweep().
 */
import { paymentMethodRows } from '@/lib/payment/payment-method';
import '@/lib/payment/providers/all';
import { resolveGatewayById } from '@/lib/payment/resolver';
import { inspectProviderPayment, providerTransactionRef } from '@/lib/payment/provider-bridge';
import { fileServeUrl } from '@/lib/serve-url';
import { after } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { isMailConfigured, sendMail } from './mailer';
import { buildPurchaseReceipt, buildRefundReceipt } from './receipt-templates';
import { getRefundWindowHours } from '@/lib/finance/refund-window';

const PURCHASE_WINDOW_HOURS = 12;
const REFUND_WINDOW_HOURS = 24;
const MAX_ATTEMPTS = 3;
const STALE_SENDING_MS = 10 * 60 * 1000;
const MAX_PER_SWEEP = 15;

type Kind = 'purchase' | 'refund';

function baseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || 'https://attendo-lms.netlify.app').replace(/\/+$/, '');
}

/**
 * Current institution logo as an absolute URL an email client can load (public branding route).
 *
 * This is the ONLY source of the mark in an email: there is no built-in platform icon to fall
 * back to. Callers resolve it when the mail is built, so the delivered message carries the logo
 * that was current at send time; each upload is stored under its own filename, so an older
 * email keeps pointing at the older image after the institution changes it.
 */
export async function institutionLogoUrl(): Promise<string | null> {
  try {
    const { data } = await supabaseServer.from('institution_settings').select('logo_url').limit(1).maybeSingle();
    const stored = (data as { logo_url?: string | null } | null)?.logo_url;
    if (!stored) return null;
    const served = fileServeUrl(stored);
    if (!served) return null;
    return /^https?:\/\//i.test(served) ? served : `${baseUrl()}${served}`;
  } catch {
    return null;
  }
}

/**
 * Read-only backfill: payments that have no stored payment method yet get it from Paymob's
 * Transaction Inquiry (a GET; no refund, void or other write call). Only the MASKED method is
 * saved (last 4 digits), under payments.raw_payload.paymentMethod. Each payment is tried once
 * (raw_payload.paymentMethodChecked), at most 5 per sweep, so Paymob is never polled.
 * Rollback: UPDATE payments SET raw_payload = raw_payload - 'paymentMethod' - 'paymentMethodChecked'.
 */
async function backfillPaymentMethods(): Promise<void> {
  try {
    const { data: rows } = await supabaseServer
      .from('financial_ledger')
      .select('payment_id, gateway_id, provider_payment_id')
      .in('status', ['paid', 'settled', 'refunded']).not('gateway_id', 'is', null).not('provider_payment_id', 'is', null)
      .order('created_at', { ascending: false }).limit(60);
    const seen = new Set<string>();
    let done = 0;
    for (const r of (rows ?? []) as Array<{ payment_id: string | null; gateway_id: string; provider_payment_id: string }>) {
      if (done >= 5) break;
      if (!r.payment_id || seen.has(r.payment_id)) continue;
      seen.add(r.payment_id);
      const { data: p } = await supabaseServer.from('payments').select('raw_payload').eq('id', r.payment_id).maybeSingle();
      const raw = ((p as { raw_payload?: Record<string, unknown> | null } | null)?.raw_payload ?? {}) as Record<string, unknown>;
      if (raw.paymentMethod || raw.paymentMethodChecked) continue;
      // The gateway's own adapter names the payment method; no provider is
      // hardcoded here, so a new gateway's receipts carry its method too.
      const txId = providerTransactionRef(null, r.provider_payment_id);
      if (!txId) continue;
      done++;
      let method: unknown = undefined;
      try {
        const gw = await resolveGatewayById(r.gateway_id);
        method = (await inspectProviderPayment(gw, txId)).paymentMethod;
      } catch {
        // best effort: a failed lookup is not retried and never blocks anything
      }
      await supabaseServer.from('payments').update({
        raw_payload: { ...raw, ...(method ? { paymentMethod: method } : {}), paymentMethodChecked: true },
      }).eq('id', r.payment_id);
    }
  } catch {
    // never throws
  }
}

/** Payment method rows from the stored payment (set by the Paymob callback); [] when not stored. */
async function methodRowsFor(paymentId: string | null | undefined): Promise<Array<[string, string]>> {
  if (!paymentId) return [];
  try {
    const { data } = await supabaseServer.from('payments').select('raw_payload').eq('id', paymentId).maybeSingle();
    const raw = (data as { raw_payload?: Record<string, unknown> | null } | null)?.raw_payload;
    return paymentMethodRows(raw?.paymentMethod);
  } catch {
    return [];
  }
}

function validEmail(e: unknown): e is string {
  return typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
}

/** Returns true when this sweep owns the right to send this receipt. */
async function claim(kind: Kind, refKey: string, userId: string | null): Promise<boolean> {
  const { error } = await supabaseServer.from('email_receipts').insert({ kind, ref_key: refKey, user_id: userId, status: 'sending' });
  if (!error) return true;
  const { data: row } = await supabaseServer
    .from('email_receipts').select('id, status, attempts, updated_at').eq('kind', kind).eq('ref_key', refKey).maybeSingle();
  const r = row as { id: string; status: string; attempts: number; updated_at: string } | null;
  if (!r || r.attempts >= MAX_ATTEMPTS) return false;
  const stale = r.status === 'sending' && Date.now() - new Date(r.updated_at).getTime() > STALE_SENDING_MS;
  if (r.status !== 'failed' && !stale) return false;
  const { data: upd } = await supabaseServer
    .from('email_receipts')
    .update({ status: 'sending', attempts: r.attempts + 1, updated_at: new Date().toISOString() })
    .eq('id', r.id).eq('attempts', r.attempts).select('id');
  return Array.isArray(upd) && upd.length === 1;
}

async function finish(kind: Kind, refKey: string, ok: boolean, error?: string): Promise<void> {
  await supabaseServer.from('email_receipts')
    .update({ status: ok ? 'sent' : 'failed', error: ok ? null : (error ?? 'failed').slice(0, 300), updated_at: new Date().toISOString() })
    .eq('kind', kind).eq('ref_key', refKey);
}

interface LedgerLite {
  id: string; order_id: string | null; payment_id: string | null; student_id: string; subject_id: string;
  provider_payment_id: string | null; gross_amount: number | string; currency: string; created_at: string; status: string;
}

async function sweepPurchases(): Promise<number> {
  const since = new Date(Date.now() - PURCHASE_WINDOW_HOURS * 3600_000).toISOString();
  const { data } = await supabaseServer
    .from('financial_ledger')
    .select('id, order_id, payment_id, student_id, subject_id, provider_payment_id, gross_amount, currency, created_at, status')
    .gte('created_at', since).in('status', ['paid', 'settled']).order('created_at', { ascending: true }).limit(100);
  const rows = ((data ?? []) as LedgerLite[]).filter((r) => Number(r.gross_amount) > 0);
  if (rows.length === 0) return 0;

  const groups = new Map<string, LedgerLite[]>();
  for (const r of rows) {
    const key = (r.provider_payment_id ?? r.id).split(':')[0];
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const { data: done } = await supabaseServer
    .from('email_receipts').select('ref_key, status, attempts').eq('kind', 'purchase').in('ref_key', Array.from(groups.keys()));
  const settled = new Set(((done ?? []) as Array<{ ref_key: string; status: string; attempts: number }>)
    .filter((d) => d.status === 'sent' || d.status === 'baseline' || d.attempts >= MAX_ATTEMPTS).map((d) => d.ref_key));

  let sent = 0;
  for (const [key, list] of groups) {
    if (sent >= MAX_PER_SWEEP) break;
    if (settled.has(key)) continue;
    const studentId = list[0].student_id;
    const [{ data: u }, { data: subs }, { data: ord }] = await Promise.all([
      supabaseServer.from('users').select('name, email').eq('id', studentId).maybeSingle(),
      supabaseServer.from('subjects').select('id, name, join_code').in('id', list.map((l) => l.subject_id)),
      list[0].order_id ? supabaseServer.from('orders').select('provider_order_ref').eq('id', list[0].order_id).maybeSingle() : Promise.resolve({ data: null }),
    ]);
    const user = u as { name?: string; email?: string } | null;
    if (!validEmail(user?.email)) continue;
    if (!(await claim('purchase', key, studentId))) continue;
    const names = new Map(((subs ?? []) as Array<{ id: string; name: string; join_code: string | null }>).map((s) => [s.id, s]));
    const mail = buildPurchaseReceipt({
      studentName: user?.name?.trim() || 'الطالب',
      courses: list.map((l) => ({ name: names.get(l.subject_id)?.name ?? 'مقرر', code: names.get(l.subject_id)?.join_code ?? null, amount: Number(l.gross_amount) })),
      total: list.reduce((s, l) => s + Number(l.gross_amount), 0),
      currency: list[0].currency || 'EGP',
      transactionId: list[0].provider_payment_id ? list[0].provider_payment_id.split(':')[0] : null,
      orderCode: (ord as { provider_order_ref?: string } | null)?.provider_order_ref ?? null,
      paidAt: list[0].created_at,
      baseUrl: baseUrl(),
      logoUrl: await institutionLogoUrl(),
      methodRows: await methodRowsFor(list[0].payment_id),
      refundWindowHours: await getRefundWindowHours(),
    });
    const res = await sendMail({ to: (user!.email as string).trim(), ...mail });
    await finish('purchase', key, res.ok, res.ok ? undefined : res.error);
    if (res.ok) sent++;
  }
  return sent;
}

interface RefundLite {
  id: string; ledger_id: string; payment_id: string | null; student_id: string; subject_id: string; amount: number | string; currency: string;
  mode: string; provider_transaction_id: string | null; provider_refund_id: string | null; completed_at: string | null; created_at: string;
}

async function sweepRefunds(): Promise<number> {
  const since = new Date(Date.now() - REFUND_WINDOW_HOURS * 3600_000).toISOString();
  const { data } = await supabaseServer
    .from('refunds')
    .select('id, ledger_id, payment_id, student_id, subject_id, amount, currency, mode, provider_transaction_id, provider_refund_id, completed_at, created_at')
    .eq('status', 'completed').gte('created_at', since).order('created_at', { ascending: true }).limit(50);
  const rows = (data ?? []) as RefundLite[];
  if (rows.length === 0) return 0;
  const { data: done } = await supabaseServer
    .from('email_receipts').select('ref_key, status, attempts').eq('kind', 'refund').in('ref_key', rows.map((r) => r.id));
  const settled = new Set(((done ?? []) as Array<{ ref_key: string; status: string; attempts: number }>)
    .filter((d) => d.status === 'sent' || d.status === 'baseline' || d.attempts >= MAX_ATTEMPTS).map((d) => d.ref_key));

  let sent = 0;
  for (const r of rows) {
    if (sent >= MAX_PER_SWEEP) break;
    if (settled.has(r.id)) continue;
    const [{ data: u }, { data: sub }, { data: led }] = await Promise.all([
      supabaseServer.from('users').select('name, email').eq('id', r.student_id).maybeSingle(),
      supabaseServer.from('subjects').select('name, join_code').eq('id', r.subject_id).maybeSingle(),
      supabaseServer.from('financial_ledger').select('created_at, provider_payment_id').eq('id', r.ledger_id).maybeSingle(),
    ]);
    const user = u as { name?: string; email?: string } | null;
    if (!validEmail(user?.email)) continue;
    if (!(await claim('refund', r.id, r.student_id))) continue;
    const ledger = led as { created_at?: string; provider_payment_id?: string | null } | null;
    const tx = r.provider_transaction_id || ledger?.provider_payment_id?.split(':')[0] || null;
    const mail = buildRefundReceipt({
      studentName: user?.name?.trim() || 'الطالب',
      courseName: (sub as { name?: string } | null)?.name ?? 'المقرر',
      courseCode: (sub as { join_code?: string | null } | null)?.join_code ?? null,
      amount: Number(r.amount),
      currency: r.currency || 'EGP',
      mode: r.mode === 'gateway' ? 'gateway' : 'manual',
      transactionId: tx,
      refundTransactionId: r.provider_refund_id,
      paidAt: ledger?.created_at ?? null,
      refundedAt: r.completed_at ?? r.created_at,
      baseUrl: baseUrl(),
      logoUrl: await institutionLogoUrl(),
      methodRows: await methodRowsFor(r.payment_id),
      refundWindowHours: await getRefundWindowHours(),
    });
    const res = await sendMail({ to: (user!.email as string).trim(), ...mail });
    await finish('refund', r.id, res.ok, res.ok ? undefined : res.error);
    if (res.ok) sent++;
  }
  return sent;
}

export async function sweepReceipts(): Promise<{ purchase: number; refund: number }> {
  if (!isMailConfigured()) return { purchase: 0, refund: 0 };
  try {
    await backfillPaymentMethods();
    const purchase = await sweepPurchases().catch((e) => { console.warn('[receipts] purchase sweep failed (non-fatal):', e instanceof Error ? e.message : e); return 0; });
    const refund = await sweepRefunds().catch((e) => { console.warn('[receipts] refund sweep failed (non-fatal):', e instanceof Error ? e.message : e); return 0; });
    return { purchase, refund };
  } catch {
    return { purchase: 0, refund: 0 };
  }
}

/** Run a sweep after the current response is sent. Safe to call from any route. */
export function triggerReceiptSweep(): void {
  if (!isMailConfigured()) return;
  try {
    after(async () => { await sweepReceipts(); });
  } catch {
    void sweepReceipts();
  }
}
