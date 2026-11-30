/**
 * Paymob Payouts configuration (server-side env only).
 *
 * Paymob's Payouts product (separate from the payment gateway) uses
 * OAuth2 "password" grant: client_id + client_secret + a dashboard
 * username/password. Docs: https://payouts.paymobsolutions.com/docs/
 *
 * Env vars (none are ever logged or returned to a client):
 *   PAYMOB_PAYOUT_BASE_URL       e.g. https://stagingpayouts.paymobsolutions.com/api/secure
 *                                (production: https://payouts.paymobsolutions.com/api/secure)
 *   PAYMOB_PAYOUT_CLIENT_ID
 *   PAYMOB_PAYOUT_CLIENT_SECRET
 *   PAYMOB_PAYOUT_USERNAME
 *   PAYMOB_PAYOUT_PASSWORD
 *   PAYMOB_PAYOUT_CUSTOMER_BEARS_FEES  optional, 'true' = Paymob fees are
 *                                deducted from the teacher's transfer
 *                                (default: the platform pays the fees)
 */

export interface PaymobPayoutConfig {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  username: string;
  password: string;
  customerBearsFees: boolean;
}

/** Only Paymob's own payout hosts are accepted (typo / SSRF guard). */
function isAllowedBaseUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && /(^|\.)paymobsolutions\.com$/i.test(u.hostname);
  } catch {
    return false;
  }
}

export function getPaymobPayoutConfig(): PaymobPayoutConfig | null {
  const baseUrl = (process.env.PAYMOB_PAYOUT_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const clientId = process.env.PAYMOB_PAYOUT_CLIENT_ID ?? '';
  const clientSecret = process.env.PAYMOB_PAYOUT_CLIENT_SECRET ?? '';
  const username = process.env.PAYMOB_PAYOUT_USERNAME ?? '';
  const password = process.env.PAYMOB_PAYOUT_PASSWORD ?? '';
  if (!baseUrl || !clientId || !clientSecret || !username || !password) return null;
  if (!isAllowedBaseUrl(baseUrl)) return null;
  return {
    baseUrl,
    clientId,
    clientSecret,
    username,
    password,
    customerBearsFees: process.env.PAYMOB_PAYOUT_CUSTOMER_BEARS_FEES === 'true',
  };
}

export function isPaymobPayoutConfigured(): boolean {
  return getPaymobPayoutConfig() !== null;
}

/**
 * True only when real auto-payout may run: the platform flag is on AND
 * Paymob Payouts credentials are present and valid-looking.
 */
export function isAutoPayoutLive(): boolean {
  return process.env.AUTO_PAYOUT_FEATURE_ENABLED === 'true' && isPaymobPayoutConfigured();
}
