/**
 * Paymob Payouts Adapter (Instant Cashin)
 *
 * Implements PayoutProvider against Paymob's official Payouts API:
 *   - Auth:     POST {base}/o/token/   (OAuth2 password grant, Basic client auth)
 *   - Disburse: POST {base}/disburse/  (issuer: vodafone | etisalat | orange | instant_bank)
 *   - Inquire:  POST {base}/transaction/inquire/by-reference/
 * Docs: https://payouts.paymobsolutions.com/docs/instant_cashin_api/
 *
 * SAFETY RULES (this moves real money):
 *   1. Never send twice. Before sending, ask Paymob whether a transaction
 *      with our client reference (= our payout id) already exists. If the
 *      lookup itself fails we do NOT send (failed, retry-safe).
 *   2. A timeout / network error / HTTP 5xx / 429 on the disburse call is
 *      AMBIGUOUS (the transfer may have happened). It is reported as
 *      "accepted" (processing) with our payout id as the reference, and
 *      resolved later by a status sync. It is never reported as failed.
 *   3. Only a definite 4xx rejection from Paymob is reported as failed.
 *   4. Secrets and full recipient numbers are never logged.
 *
 * The recipient details arrive in `request.recipient` (decrypted just in
 * time by the payout service). They are used for the one API call and not
 * stored or logged.
 */

import type { PayoutProvider, PayoutCapabilities, PayoutRequest, PayoutResult } from '../provider';
import { buildFailedResult, buildCompletedResult, buildAcceptedResult } from '../provider';
import { PayoutExecutionRejectedError } from '../errors';
import { logPaymentEvent } from '@/lib/payment/logger';
import { getPaymobPayoutConfig, type PaymobPayoutConfig } from './paymob-payout-config';
import { buildRecipient, validateAmountForIssuer } from './paymob-recipient';

const CAPABILITIES: PayoutCapabilities = {
  supportedMethodTypes: ['wallet', 'bank_account'] as const,
  supportedCurrencies: ['EGP'] as const,
  supportsStatusLookup: true,
  supportsIdempotency: true,
  supportsCancellation: false,
};

const HTTP_TIMEOUT_MS = 20_000;

interface PaymobTxn {
  transaction_id?: string;
  disbursement_status?: string;
  status_code?: string | number;
  status_description?: string;
  reference?: string;
}

/** Paymob status strings → normalized execution status. */
export function mapPaymobDisbursementStatus(s: string | undefined): PayoutResult['status'] {
  const v = (s ?? '').toLowerCase();
  if (v === 'success' || v === 'successful' || v === 'completed') return 'completed';
  if (v === 'failed' || v === 'rejected' || v === 'error') return 'failed';
  return 'accepted'; // pending / unknown: never assume success or failure
}

// ── Token cache (per server instance; tokens last 60 min) ──
let cachedToken: { token: string; expiresAt: number; key: string } | null = null;

export function __resetPaymobTokenCacheForTests(): void {
  cachedToken = null;
}

async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
}

async function getAccessToken(cfg: PaymobPayoutConfig, forceFresh = false): Promise<string> {
  const key = `${cfg.baseUrl}|${cfg.clientId}|${cfg.username}`;
  if (!forceFresh && cachedToken && cachedToken.key === key && cachedToken.expiresAt > Date.now() + 60_000) {
    return cachedToken.token;
  }
  const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'password',
    username: cfg.username,
    password: cfg.password,
  });
  const res = await timedFetch(`${cfg.baseUrl}/o/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${basic}` },
    body: body.toString(),
  });
  const json = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
  if (!res.ok || !json?.access_token) {
    throw new Error(`PAYMOB_AUTH_FAILED_${res.status}`);
  }
  cachedToken = {
    token: json.access_token,
    expiresAt: Date.now() + Math.max(60, Number(json.expires_in ?? 3600)) * 1000,
    key,
  };
  return json.access_token;
}

/** Authenticated JSON POST; refreshes the token once on 401. */
async function authedPost(cfg: PaymobPayoutConfig, path: string, payload: unknown): Promise<Response> {
  let token = await getAccessToken(cfg);
  const doCall = (t: string) =>
    timedFetch(`${cfg.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
      body: JSON.stringify(payload),
    });
  let res = await doCall(token);
  if (res.status === 401) {
    token = await getAccessToken(cfg, true);
    res = await doCall(token);
  }
  return res;
}

/**
 * Look up a transaction by our client reference. Returns:
 *   - PaymobTxn  : Paymob has it
 *   - null       : Paymob confirms it does not know this reference
 *   - throws     : lookup could not be completed (caller must NOT send)
 */
async function lookupByReference(cfg: PaymobPayoutConfig, reference: string): Promise<PaymobTxn | null> {
  for (const bank of [false, true]) {
    const res = await authedPost(cfg, '/transaction/inquire/by-reference/', {
      references_list: [reference],
      bank_transactions: bank,
    });
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`PAYMOB_INQUIRY_HTTP_${res.status}`);
    const json = (await res.json().catch(() => null)) as { results?: PaymobTxn[] } | null;
    if (!json || !Array.isArray(json.results)) throw new Error('PAYMOB_INQUIRY_BAD_RESPONSE');
    if (json.results.length > 0) return json.results[0];
  }
  return null;
}

function resultFromTxn(txn: PaymobTxn, fallbackRef: string): PayoutResult {
  const status = mapPaymobDisbursementStatus(txn.disbursement_status);
  const ref = txn.transaction_id ? String(txn.transaction_id) : fallbackRef;
  if (status === 'completed') return buildCompletedResult(ref, new Date().toISOString());
  if (status === 'failed') {
    return buildFailedResult(
      `PAYMOB_${txn.status_code ?? 'FAILED'}`,
      `Paymob: ${txn.status_description ?? 'transfer failed'}`,
    );
  }
  return buildAcceptedResult(ref);
}

export class PaymobDisbursementAdapter implements PayoutProvider {
  readonly providerId = 'paymob-disbursement';
  readonly capabilities = CAPABILITIES;

  async executePayout(request: PayoutRequest): Promise<PayoutResult> {
    const cfg = getPaymobPayoutConfig();
    if (!cfg) {
      throw new PayoutExecutionRejectedError(
        'Paymob Payouts is not configured (PAYMOB_PAYOUT_* environment variables).',
      );
    }
    if (!request.recipient) {
      throw new PayoutExecutionRejectedError('Recipient details were not provided by the payout service.');
    }

    const built = buildRecipient(request.methodType, request.recipient);
    if (!built.ok) return buildFailedResult('RECIPIENT_INVALID', built.reason);
    const r = built.recipient;

    const amount = Math.round(request.amount * 100) / 100;
    const amountErr = validateAmountForIssuer(r.issuer, amount);
    if (amountErr) return buildFailedResult('AMOUNT_INVALID', amountErr);

    const reference = request.payoutId;
    const started = Date.now();

    // 1) Never send twice: ask Paymob if this reference already exists.
    try {
      const existing = await lookupByReference(cfg, reference);
      if (existing) {
        logPaymentEvent({
          level: 'warn',
          operation: 'createPayment',
          provider: 'paymob-disbursement',
          success: true,
          message: `Payout ${reference} already exists at Paymob; adopting its status instead of sending again`,
        });
        return resultFromTxn(existing, reference);
      }
    } catch (err) {
      logPaymentEvent({
        level: 'error',
        operation: 'createPayment',
        provider: 'paymob-disbursement',
        success: false,
        errorCode: 'PAYMOB_PRECHECK_FAILED',
        message: `Could not verify duplicate before sending (${err instanceof Error ? err.message : 'error'}); nothing was sent`,
      });
      return buildFailedResult(
        'PRECHECK_UNAVAILABLE',
        'تعذّر التحقق من Paymob قبل الإرسال، لم يتم إرسال أي مبلغ. أعد المحاولة بعد قليل.',
      );
    }

    // 2) Send.
    const body: Record<string, unknown> = {
      issuer: r.issuer,
      amount,
      client_reference_id: reference,
      client_reference: reference,
      comment: `Attendo ${request.internalReference}`.slice(0, 100),
    };
    if (cfg.customerBearsFees) body.customer_bears_fees = true;
    if (r.msisdn) body.msisdn = r.msisdn;
    if (r.issuer === 'instant_bank') {
      body.full_name = r.fullName;
      body.bank_card_number = r.bankCardNumber;
      body.bank_code = r.bankCode;
    }
    if (r.nationalId) body.national_id = r.nationalId;

    let res: Response;
    try {
      res = await authedPost(cfg, '/disburse/', body);
    } catch (err) {
      // Timeout / network error: the transfer may or may not have happened.
      logPaymentEvent({
        level: 'error',
        operation: 'createPayment',
        provider: 'paymob-disbursement',
        success: false,
        errorCode: 'PAYMOB_AMBIGUOUS',
        message: `Disburse call did not complete (${err instanceof Error ? err.message : 'error'}); marked processing for status sync`,
        durationMs: Date.now() - started,
      });
      return buildAcceptedResult(reference);
    }

    const json = (await res.json().catch(() => null)) as PaymobTxn | null;

    if (res.status >= 500 || res.status === 429 || res.status === 408) {
      logPaymentEvent({
        level: 'error',
        operation: 'createPayment',
        provider: 'paymob-disbursement',
        success: false,
        errorCode: 'PAYMOB_AMBIGUOUS',
        message: `Disburse returned HTTP ${res.status}; marked processing for status sync`,
        durationMs: Date.now() - started,
      });
      return buildAcceptedResult(reference);
    }

    if (!res.ok && !json?.disbursement_status) {
      // Definite rejection (validation, bad credentials, no budget, ...)
      logPaymentEvent({
        level: 'error',
        operation: 'createPayment',
        provider: 'paymob-disbursement',
        success: false,
        errorCode: 'PAYMOB_REJECTED',
        message: `Disbursement rejected (HTTP ${res.status}) code=${json?.status_code ?? '-'}`,
        durationMs: Date.now() - started,
      });
      return buildFailedResult(
        `PAYMOB_HTTP_${res.status}`,
        `Paymob: ${json?.status_description ?? `HTTP ${res.status}`}`,
      );
    }

    const result = resultFromTxn(json ?? {}, reference);
    logPaymentEvent({
      level: result.status === 'failed' ? 'error' : 'info',
      operation: 'createPayment',
      provider: 'paymob-disbursement',
      success: result.status !== 'failed',
      paymentReference: result.providerReference ?? undefined,
      message: `Disbursement ${result.status} (issuer=${r.issuer})`,
      durationMs: Date.now() - started,
    });
    return result;
  }

  /**
   * Status lookup. `reference` is the payout's own id (our client
   * reference), which is what we send as client_reference_id.
   */
  async queryPayoutStatus(reference: string): Promise<PayoutResult> {
    const cfg = getPaymobPayoutConfig();
    if (!cfg) return buildFailedResult('NOT_CONFIGURED', 'Paymob Payouts is not configured');
    if (!reference) return buildFailedResult('INVALID_REFERENCE', 'reference is required');
    try {
      const txn = await lookupByReference(cfg, reference);
      if (!txn) return buildFailedResult('NOT_FOUND', 'Paymob has no transaction with this reference');
      return resultFromTxn(txn, reference);
    } catch {
      // Lookup problem is NOT a payout failure.
      return buildAcceptedResult(reference);
    }
  }
}

export const paymobDisbursementAdapter = new PaymobDisbursementAdapter();
