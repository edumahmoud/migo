import { supabaseServer } from '@/lib/supabase-server';

/**
 * A payment callback whose amount or currency does not match the order is the one
 * failure mode that used to be invisible: the provider is told 200 so it stops
 * retrying (correct), the order stays pending, and nothing anywhere says so.
 *
 * Recording it turns that into a row an admin can list and work through.
 *
 * v337: the write is no longer fire-and-forget. A callback whose anomaly could not
 * be recorded must NOT be answered 200, because 200 tells the provider "handled,
 * stop retrying" and the evidence would be gone forever. The caller answers a
 * retryable status instead, so the provider sends the same callback again.
 */
export interface PaymentAnomalyInput {
  kind: 'amount_mismatch' | 'currency_mismatch' | 'session_amount_mismatch' | 'session_currency_mismatch';
  provider?: string | null;
  orderId?: string | null;
  providerRef?: string | null;
  expected?: number | string | null;
  received?: number | string | null;
  currency?: string | null;
  detail?: string | null;
}

export type AnomalyRecordResult =
  | { recorded: true; duplicate: boolean }
  | { recorded: false; error: string };

type AnomalyClient = { from: (table: string) => any };

export async function recordPaymentAnomaly(
  entry: PaymentAnomalyInput,
  client: AnomalyClient = supabaseServer as never
): Promise<AnomalyRecordResult> {
  try {
    const { error } = await client.from('payment_anomalies').insert({
      kind: entry.kind,
      provider: entry.provider ?? null,
      order_id: entry.orderId ?? null,
      provider_ref: entry.providerRef ?? null,
      expected: entry.expected === null || entry.expected === undefined ? null : String(entry.expected),
      received: entry.received === null || entry.received === undefined ? null : String(entry.received),
      currency: entry.currency ?? null,
      detail: entry.detail ? entry.detail.slice(0, 500) : null,
    });

    if (error) {
      // A retry of the same callback hits the dedupe index: the evidence is already
      // stored, so this counts as recorded rather than as a failure.
      if (error.code === '23505') return { recorded: true, duplicate: true };
      console.error('[payment-anomaly] could not record', error.message);
      return { recorded: false, error: error.message };
    }
    return { recorded: true, duplicate: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[payment-anomaly] could not record', message);
    return { recorded: false, error: message };
  }
}

export interface AnomalyResolution {
  status: 'open' | 'resolved' | 'ignored';
  note?: string | null;
  resolvedBy?: string | null;
}

/** Closes an anomaly row. Used by the admin review endpoint. */
export async function resolvePaymentAnomaly(id: string, resolution: AnomalyResolution): Promise<{ ok: boolean; error?: string }> {
  const { error } = await supabaseServer
    .from('payment_anomalies')
    .update({
      status: resolution.status,
      resolution_note: resolution.note ?? null,
      resolved_by: resolution.resolvedBy ?? null,
      resolved_at: new Date().toISOString(),
    })
    .eq('id', id);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** Open anomalies, newest first. The review screen and the cron both read this. */
export async function listOpenAnomalies(limit = 50): Promise<Array<Record<string, unknown>>> {
  const { data, error } = await supabaseServer
    .from('payment_anomalies')
    .select('id, kind, provider, order_id, provider_ref, expected, received, currency, detail, status, created_at')
    .eq('status', 'open')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`could not list payment anomalies: ${error.message}`);
  return (data ?? []) as Array<Record<string, unknown>>;
}
