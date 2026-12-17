/**
 * The fee a gateway actually took, asked of the gateway itself.
 *
 * Today the ledger's `gateway_fee` is computed from our own configured rules at
 * order time, so it is an estimate. Each provider publishes the real figure per
 * transaction:
 *
 *   Paymob  — auth token, then GET /api/acceptance/transactions/{id}.
 *             The transaction object carries `merchant_commission`,
 *             `accept_fees`, `purchase_fees`, `commission_fees`, and `fees`/`vat`.
 *   Kashier — GET /v2/aggregator/transactions/{id} with the secret key.
 *             `order.feeTrxAmount` and `order.feeVatAmount` are the fee and its VAT.
 *
 * Nothing here writes to financial_ledger: the result belongs in
 * gateway_fee_actuals, keyed by ledger id and source.
 */

export interface GatewayCredentialsLike {
  secretKey?: string;
  apiKey?: string;
  apiBase?: string;
}

export interface ActualFee {
  fee: number | null;
  vat: number | null;
  currency: string | null;
  source: 'paymob_inquiry' | 'paymob_trx' | 'kashier_trx';
  /**
   * The provider's own order id for this payment, when it reports one: Kashier's
   * `body.order.orderId`, which is what their dashboard shows and what a person
   * quotes when they call support. Our own order uuid is what we sent as
   * `merchantOrderId`, so the two are different ids for the same payment.
   */
  gatewayOrderId?: string | null;
  raw: unknown;
}

export class GatewayFeeUnavailableError extends Error {
  constructor(
    public readonly provider: string,
    public readonly reason: string,
    /** What the provider actually answered, kept so a failure can be diagnosed. */
    public readonly detail?: { status?: number; body?: string; kind?: 'provider_unavailable' | 'fee_components_missing' | 'provider_not_wired' },
  ) {
    super(`${provider}: ${reason}`);
    this.name = 'GatewayFeeUnavailableError';
  }
}

/** Longest provider body we keep: enough to see the shape, never a whole payload. */
const BODY_KEEP = 300;

function truncateBody(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > BODY_KEEP ? `${flat.slice(0, BODY_KEEP)}…` : flat;
}

const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v);
    return Number.isFinite(n) && v.trim() !== '' && v.trim().toUpperCase() !== 'N/A' ? n : null;
  }
  return null;
};

/** Paymob reports amounts in cents; the ledger keeps EGP. */
const fromCents = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(n) / 100;
};

async function paymobToken(creds: GatewayCredentialsLike): Promise<string> {
  const apiKey = creds.apiKey ?? creds.secretKey;
  if (!apiKey) throw new GatewayFeeUnavailableError('paymob', 'missing api key');
  const base = creds.apiBase || 'https://accept.paymob.com';
  const r = await fetch(`${base}/api/auth/tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: apiKey }),
  });
  const j = (await r.json().catch(() => null)) as { token?: string } | null;
  if (!r.ok || !j?.token) throw new GatewayFeeUnavailableError('paymob', `auth failed (${r.status})`);
  return j.token;
}

/**
 * The fee Paymob reported inside the callback it just sent us.
 *
 * Paymob posts the transaction object either at the root or under `obj`, so both are
 * accepted. Field precedence matches the inquiry endpoint, because it is the same
 * transaction object: `merchant_commission` first, then the older names some
 * integrations still use. Returns null when the payload carries no fee at all, which
 * is the caller's cue to ask the inquiry endpoint instead.
 */
export function paymobFeeFromPayload(payload: Record<string, unknown> | null | undefined): ActualFee | null {
  if (!payload) return null;
  const wrapped = payload.obj;
  const t = (wrapped && typeof wrapped === 'object' ? wrapped : payload) as Record<string, unknown>;
  const fee =
    fromCents(t.merchant_commission) ?? fromCents(t.accept_fees) ?? fromCents(t.purchase_fees) ?? fromCents(t.commission_fees);
  const vat = fromCents(t.vat);
  if (fee === null && vat === null) return null;
  const order = (t.order ?? null) as Record<string, unknown> | null;
  const gatewayOrderId = order && (typeof order.id === 'number' || typeof order.id === 'string') ? String(order.id) : null;
  return { fee, vat, currency: typeof t.currency === 'string' ? t.currency : null, source: 'paymob_trx', gatewayOrderId, raw: t };
}

export async function fetchPaymobFee(txnId: string, creds: GatewayCredentialsLike): Promise<ActualFee> {
  const base = creds.apiBase || 'https://accept.paymob.com';
  const token = await paymobToken(creds);
  const r = await fetch(`${base}/api/acceptance/transactions/${encodeURIComponent(txnId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) throw new GatewayFeeUnavailableError('paymob', `transaction ${txnId} not retrievable (${r.status})`);
  const t = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  if (!t) throw new GatewayFeeUnavailableError('paymob', 'empty response');

  // merchant_commission is what Paymob charged us; accept_fees/purchase_fees are
  // the older names for the same idea on some integrations.
  const fee =
    fromCents(t.merchant_commission) ?? fromCents(t.accept_fees) ?? fromCents(t.purchase_fees) ?? fromCents(t.commission_fees);
  const vat = fromCents(t.vat);
  if (fee === null && vat === null) {
    throw new GatewayFeeUnavailableError('paymob', `transaction ${txnId} carries no fee fields`);
  }
  const order = (t.order ?? null) as Record<string, unknown> | null;
  const gatewayOrderId = order && (typeof order.id === 'number' || typeof order.id === 'string') ? String(order.id) : null;
  return { fee, vat, currency: typeof t.currency === 'string' ? t.currency : null, source: 'paymob_inquiry', gatewayOrderId, raw: t };
}

export async function fetchKashierFee(txnId: string, creds: GatewayCredentialsLike): Promise<ActualFee> {
  const key = creds.secretKey ?? creds.apiKey;
  if (!key) throw new GatewayFeeUnavailableError('kashier', 'missing secret key', { kind: 'provider_unavailable' });
  const base = creds.apiBase || 'https://api.kashier.io';
  const r = await fetch(`${base}/v2/aggregator/transactions/${encodeURIComponent(txnId)}`, {
    headers: { Authorization: key },
  });
  if (!r.ok) {
    // The status is the whole diagnosis: 404 says the path or the id is wrong,
    // 401 says the key is, 5xx says the gateway is. Keep the body too.
    const body = truncateBody(await r.text().catch(() => ''));
    throw new GatewayFeeUnavailableError(
      'kashier',
      `transaction ${txnId} not retrievable (${r.status})`,
      { status: r.status, body, kind: 'provider_unavailable' },
    );
  }
  const j = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  // Kashier answers a transaction detail as { body: { order: { feeTrxAmount, feeVatAmount } } }.
  // Reading only `data` or the root found no order block on a perfectly good 200, and the
  // drain recorded fee_components_missing for a transaction that did report its fee.
  const data = (j?.body ?? j?.data ?? j) as Record<string, unknown> | null;
  const order = (data?.order ?? null) as Record<string, unknown> | null;
  if (!order) {
    throw new GatewayFeeUnavailableError('kashier', `transaction ${txnId} has no order block`, {
      status: r.status,
      body: truncateBody(JSON.stringify(j ?? null)),
      kind: 'fee_components_missing',
    });
  }
  const fee = num(order.feeTrxAmount);
  const vat = num(order.feeVatAmount);
  if (fee === null && vat === null) {
    throw new GatewayFeeUnavailableError('kashier', `transaction ${txnId} carries no fee fields`, {
      status: r.status,
      body: truncateBody(JSON.stringify({ order: { feeTrxAmount: order.feeTrxAmount ?? null, feeVatAmount: order.feeVatAmount ?? null, status: order.status ?? null } })),
      kind: 'fee_components_missing',
    });
  }
  const currency = typeof (data?.currency ?? data?.amountCurrency) === 'string'
    ? ((data?.currency ?? data?.amountCurrency) as string)
    : null;
  const gatewayOrderId = typeof order.orderId === 'string' && order.orderId.trim() ? order.orderId.trim() : null;
  return { fee, vat, currency, source: 'kashier_trx', gatewayOrderId, raw: j };
}

/** Fetch the actual fee for one transaction, or throw GatewayFeeUnavailableError. */
export async function fetchActualGatewayFee(
  provider: string,
  txnId: string,
  creds: GatewayCredentialsLike,
): Promise<ActualFee> {
  if (provider === 'paymob') return fetchPaymobFee(txnId, creds);
  if (provider === 'kashier') return fetchKashierFee(txnId, creds);
  throw new GatewayFeeUnavailableError(provider, 'no fee API implemented for this provider');
}
