/**
 * Kashier Payouts (Transfers) Adapter
 *
 * Talks to Kashier's Transfers API:
 *   - fee inquiry:   POST {apiBase}/v2/transfers/fee-inquiry   (read host)
 *   - create:        POST {fepBase}/v3/transfers/single        (write host)
 *   - status:        GET  {apiBase}/v2/transfers/{merchantTransferId}
 * Docs: https://developers.kashier.io/docs/payouts
 *
 * SAFETY RULES (this moves real money):
 *   1. Never send twice: merchantTransferId is our payout id, and Kashier
 *      rejects a duplicate, so a retry after an ambiguous result is safe.
 *   2. A timeout / network error / HTTP 5xx / 429 on the create call is
 *      AMBIGUOUS. It is reported as "accepted" (processing) with our id as
 *      the reference and resolved later by the status lookup. Never failed.
 *   3. Only a definite 4xx rejection is reported as failed.
 *   4. The create call returns PENDING — the money has not moved yet. The
 *      final state arrives through the payouts webhook or the status lookup.
 *   5. Secrets, the signature key and full recipient numbers are never logged.
 */

import { createHmac } from 'crypto';
import type { PayoutProvider, PayoutCapabilities, PayoutRequest, PayoutResult } from '../provider';
import { buildFailedResult, buildAcceptedResult, buildCompletedResult } from '../provider';
import { getKashierTransferConfig, type KashierTransferConfig } from './kashier-transfer-config';

const CAPABILITIES: PayoutCapabilities = {
  supportedMethodTypes: ['wallet', 'bank_account'] as const,
  supportedCurrencies: ['EGP'] as const,
  supportsStatusLookup: true,
  supportsIdempotency: true,
  supportsCancellation: false,
};

const HTTP_TIMEOUT_MS = 20_000;

/** Domain method → Kashier `method` value. */
export function toKashierMethod(methodType: PayoutRequest['methodType']): 'wallet' | 'bank' {
  return methodType === 'wallet' ? 'wallet' : 'bank';
}

/**
 * The kashier-hash header: HMAC-SHA256 (hex) of
 *   /?transfer={merchantId}.{method}.{recipientName}.{recipientNumber}.{amount}.{merchantTransferId}
 * keyed by the `transfer` API key.
 */
export function buildKashierHash(input: {
  merchantId: string;
  method: string;
  recipientName: string;
  recipientNumber: string;
  amount: string;
  merchantTransferId?: string;
  apiKey: string;
}): string {
  const { merchantId, method, recipientName, recipientNumber, amount, merchantTransferId, apiKey } = input;
  const base = `/?transfer=${merchantId}.${method}.${recipientName}.${recipientNumber}.${amount}`;
  const payload = merchantTransferId ? `${base}.${merchantTransferId}` : base;
  return createHmac('sha256', apiKey).update(payload).digest('hex');
}

/** Kashier transfer status → normalized execution status. */
export function mapKashierTransferStatus(s: string | undefined): PayoutResult['status'] {
  const v = (s ?? '').toUpperCase();
  if (v === 'TRANSFERRED' || v === 'SUCCESS' || v === 'COMPLETED') return 'completed';
  if (v === 'FAILED' || v === 'REJECTED' || v === 'CANCELLED' || v === 'CANCELED') return 'failed';
  return 'accepted'; // PENDING / INITIATED / IN_TRANSIT / unknown
}

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export interface KashierFeeQuote {
  feeAmount: number;
  vatAmount: number;
  totalAmount: number;
  /** The raw response, for audit — never returned to a client as-is. */
  raw: unknown;
}

/**
 * Normalizes the fee-inquiry response. Kashier's reference page does not
 * spell the response fields out, so several spellings are accepted and the
 * caller is expected to log `raw` once during the test run to confirm them.
 */
export function normalizeKashierFeeQuote(body: unknown, amount: number): KashierFeeQuote {
  const pick = (o: any, keys: string[]): number | null => {
    for (const k of keys) {
      const v = num(o?.[k]);
      if (v !== null) return v;
    }
    return null;
  };
  const root: any = Array.isArray(body) ? body[0] : body;
  const node: any = root?.results?.[0] ?? root?.transfers?.[0] ?? root?.data?.[0] ?? root?.data ?? root;

  const fee = pick(node, ['fees', 'fee', 'transferFee', 'transfer_fees', 'feeAmount', 'fee_amount']) ?? 0;
  const vat = pick(node, ['vat', 'vatAmount', 'vat_amount', 'tax', 'taxAmount']) ?? 0;
  const total = pick(node, ['total', 'totalAmount', 'total_amount', 'totalFees']) ?? Math.round((fee + vat) * 100) / 100;
  void amount;
  return { feeAmount: fee, vatAmount: vat, totalAmount: total, raw: body };
}

async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
}

export class KashierTransferAdapter implements PayoutProvider {
  readonly providerId = 'kashier-transfers';
  readonly capabilities = CAPABILITIES;

  private config(): KashierTransferConfig {
    const cfg = getKashierTransferConfig();
    if (!cfg) throw new Error('KASHIER_TRANSFERS_NOT_CONFIGURED');
    return cfg;
  }

  /** Fees for a prospective transfer, straight from Kashier. */
  async inquireFee(amount: number, methodType: PayoutRequest['methodType']): Promise<KashierFeeQuote> {
    const cfg = this.config();
    const res = await timedFetch(`${cfg.apiBase}/v2/transfers/fee-inquiry`, {
      method: 'POST',
      headers: {
        Authorization: cfg.secretKey,
        accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ transfers: [{ amount: amount.toFixed(2), method: toKashierMethod(methodType) }] }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`KASHIER_FEE_INQUIRY_FAILED_${res.status}`);
    return normalizeKashierFeeQuote(body, amount);
  }

  async executePayout(request: PayoutRequest): Promise<PayoutResult> {
    const cfg = this.config();
    const method = toKashierMethod(request.methodType);
    const recipient = (request.recipient ?? {}) as Record<string, any>;

    const recipientName = String(recipient.holder_name ?? recipient.recipient_name ?? '').trim();
    const recipientNumber = String(
      method === 'wallet' ? recipient.wallet_number ?? '' : recipient.account_number ?? recipient.iban ?? '',
    ).trim();
    if (!recipientName || !recipientNumber) {
      return buildFailedResult('MISSING_RECIPIENT', 'Recipient details are incomplete for this transfer.');
    }

    const amount = request.amount.toFixed(2);
    const merchantTransferId = request.payoutId; // unique per merchant = our idempotency key
    const hash = buildKashierHash({
      merchantId: cfg.merchantId,
      method,
      recipientName,
      recipientNumber,
      amount,
      merchantTransferId,
      apiKey: cfg.transferApiKey,
    });

    const payload: Record<string, unknown> = {
      amount: request.amount,
      method,
      recipientName,
      recipientNumber,
      merchantTransferId,
    };
    if (method === 'bank') {
      payload.recipientBank = {
        bankCode: recipient.bank_code ?? recipient.bankCode,
        accountNumber: recipient.account_number ?? recipient.iban,
        accountHolderName: recipientName,
      };
    }

    let res: Response;
    try {
      res = await timedFetch(`${cfg.fepBase}/v3/transfers/single`, {
        method: 'POST',
        headers: {
          Authorization: cfg.secretKey,
          'kashier-hash': hash,
          accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
    } catch {
      // Network error / timeout: the transfer may exist. Never report failed.
      return buildAcceptedResult(merchantTransferId);
    }

    const body = (await res.json().catch(() => null)) as any;
    const status = mapKashierTransferStatus(body?.status ?? body?.data?.status);
    const providerReference = String(body?.transferId ?? body?.data?.transferId ?? body?.id ?? merchantTransferId);

    if (res.status === 409) {
      // Duplicate merchantTransferId: an earlier identical call already exists.
      return buildAcceptedResult(merchantTransferId);
    }
    if (res.status >= 500 || res.status === 429) return buildAcceptedResult(merchantTransferId);
    if (res.status >= 400) {
      return buildFailedResult(
        String(body?.code ?? body?.errorCode ?? `HTTP_${res.status}`),
        String(body?.message ?? body?.error ?? 'Kashier rejected the transfer.'),
      );
    }
    if (status === 'failed') {
      return buildFailedResult(
        String(body?.code ?? 'KASHIER_TRANSFER_FAILED'),
        String(body?.message ?? 'Kashier reported the transfer as failed.'),
      );
    }
    if (status === 'completed') return buildCompletedResult(providerReference, new Date().toISOString());
    return buildAcceptedResult(providerReference);
  }

  async queryPayoutStatus(providerReference: string): Promise<PayoutResult> {
    const cfg = this.config();
    const res = await timedFetch(`${cfg.apiBase}/v2/transfers/${encodeURIComponent(providerReference)}`, {
      method: 'GET',
      headers: { Authorization: cfg.secretKey, accept: 'application/json' },
    });
    const body = (await res.json().catch(() => null)) as any;
    if (!res.ok) throw new Error(`KASHIER_STATUS_FAILED_${res.status}`);
    const node = body?.data ?? body;
    const status = mapKashierTransferStatus(node?.status);
    const reference = String(node?.transferId ?? node?.id ?? providerReference);
    const at = node?.updatedAt ?? node?.createdAt ?? null;
    if (status === 'completed') return buildCompletedResult(reference, at ?? new Date().toISOString());
    if (status === 'failed') {
      return buildFailedResult(String(node?.failureReason ?? 'KASHIER_TRANSFER_FAILED'), 'Kashier reported the transfer as failed.');
    }
    return buildAcceptedResult(reference);
  }
}

export const kashierTransferAdapter = new KashierTransferAdapter();
