/**
 * Kashier Payouts (Transfers) configuration — server-side env only.
 *
 * Kashier splits the payout API over two hosts:
 *   - reads + fee inquiry:  api.kashier.io        (test: test-api.kashier.io)
 *   - transfer writes:      fep.kashier.io        (test: test-fep.kashier.io)
 * Docs: https://developers.kashier.io/docs/payouts
 *
 * Env vars (never logged, never returned to a client):
 *   KASHIER_TRANSFER_SECRET_KEY   secret key with the Transfers permission
 *                                 (test keys start with ksk_test_)
 *   KASHIER_TRANSFER_API_KEY      API key named `transfer` — signs the
 *                                 kashier-hash header (NOT the payment key)
 *   KASHIER_MERCHANT_ID           MID-… merchant id
 *   KASHIER_TRANSFER_MODE         'test' (default) or 'live'
 *
 * A key that holds Transfers must have at least one exact public IPv4 on
 * its allow-list, so the host calling these endpoints needs a fixed IP.
 */

export type KashierTransferMode = 'test' | 'live';

export interface KashierTransferConfig {
  mode: KashierTransferMode;
  /** Host for reads and fee inquiry. */
  apiBase: string;
  /** Host for transfer writes. */
  fepBase: string;
  secretKey: string;
  /** API key named `transfer`, used to sign kashier-hash. */
  transferApiKey: string;
  merchantId: string;
}

const HOSTS: Record<KashierTransferMode, { apiBase: string; fepBase: string }> = {
  test: { apiBase: 'https://test-api.kashier.io', fepBase: 'https://test-fep.kashier.io' },
  live: { apiBase: 'https://api.kashier.io', fepBase: 'https://fep.kashier.io' },
};

export function kashierHosts(mode: KashierTransferMode) {
  return HOSTS[mode];
}

/** Only Kashier's own hosts are accepted (typo / SSRF guard). */
function isAllowedHost(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && /(^|\.)kashier\.io$/i.test(u.hostname);
  } catch {
    return false;
  }
}

export function getKashierTransferConfig(): KashierTransferConfig | null {
  const secretKey = (process.env.KASHIER_TRANSFER_SECRET_KEY ?? '').trim();
  const transferApiKey = (process.env.KASHIER_TRANSFER_API_KEY ?? '').trim();
  const merchantId = (process.env.KASHIER_MERCHANT_ID ?? '').trim();
  const mode: KashierTransferMode = process.env.KASHIER_TRANSFER_MODE === 'live' ? 'live' : 'test';
  if (!secretKey || !transferApiKey || !merchantId) return null;

  // A test key must never be pointed at the live hosts, or the other way round.
  if (mode === 'test' && !secretKey.startsWith('ksk_test_')) return null;
  if (mode === 'live' && secretKey.startsWith('ksk_test_')) return null;

  const hosts = HOSTS[mode];
  const apiBase = (process.env.KASHIER_TRANSFER_API_BASE ?? hosts.apiBase).replace(/\/+$/, '');
  const fepBase = (process.env.KASHIER_TRANSFER_FEP_BASE ?? hosts.fepBase).replace(/\/+$/, '');
  if (!isAllowedHost(apiBase) || !isAllowedHost(fepBase)) return null;

  return { mode, apiBase, fepBase, secretKey, transferApiKey, merchantId };
}

export function isKashierTransfersConfigured(): boolean {
  return getKashierTransferConfig() !== null;
}
