/**
 * The identity of a gateway callback.
 *
 * A gateway retries a callback it thinks we did not get: the same transaction
 * arrives again, sometimes minutes later, sometimes with a different body
 * envelope. Nothing in the current path records "this exact transaction was
 * already handled" — the guards sit downstream (order status, ledger RPC,
 * unique refund ids), so a duplicate is only harmless while every one of them
 * happens to be idempotent. This gives the callback one key of its own, so a
 * repeat can be answered before any money code runs.
 *
 * The key is the provider plus the provider's transaction id, which is stable
 * across retries. When the body carries no id at all, the body hash stands in:
 * a byte-identical replay is then caught, and a differently-formatted body is
 * left to the downstream guards rather than being called a duplicate.
 */
import { createHash } from 'crypto';

export type WebhookEventKind = 'payment' | 'refund' | 'unknown';

export interface WebhookEventIdentity {
  /** Unique per gateway transaction; the idempotency key. */
  key: string;
  kind: WebhookEventKind;
  /** The gateway's transaction id when the body carries one. */
  transactionId: string | null;
  /** Hash of the exact bytes received, so the stored row can be verified later. */
  payloadHash: string;
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function firstId(...candidates: unknown[]): string | null {
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) return c.trim();
    if (typeof c === 'number' && Number.isFinite(c)) return String(c);
  }
  return null;
}

export function webhookEventIdentity(rawBody: string, provider: string | null): WebhookEventIdentity {
  const payloadHash = sha256Hex(rawBody);
  const providerKey = (provider ?? 'unknown').toLowerCase();

  let payload: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(rawBody) as unknown;
    payload = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    payload = null;
  }

  const obj = (payload?.obj ?? payload ?? {}) as Record<string, unknown>;
  const data = (payload?.data ?? {}) as Record<string, unknown>;

  const transactionId = firstId(
    obj.id,
    obj.transaction_id,
    obj.txn_id,
    data.transactionId,
    data.transaction_id,
    payload?.id,
  );

  const parent = firstId(
    (obj.parent_transaction as Record<string, unknown> | undefined)?.id,
    obj.parent_transaction_id,
    data.parentTransactionId,
  );

  // Paymob flags a refund both by its parent transaction and by its type.
  const typeCell = String(obj.type ?? data.type ?? '').toLowerCase();
  const isRefund = Boolean(parent) || typeCell.includes('refund') || obj.is_refund === true;

  const kind: WebhookEventKind = transactionId ? (isRefund ? 'refund' : 'payment') : 'unknown';
  const key = transactionId ? `${providerKey}:tx:${transactionId}` : `${providerKey}:sha:${payloadHash}`;

  return { key, kind, transactionId, payloadHash };
}
