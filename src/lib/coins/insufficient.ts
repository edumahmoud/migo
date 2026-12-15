/**
 * The 402 the Coins gate answers with, read on the client.
 *
 * The server refuses a billable action with 402 and `code: 'INSUFFICIENT_COINS'`, carrying the
 * balance the caller has and the coins the action needs. The screens turn that into a dialog that
 * names both numbers and offers the way to «الكوينز», instead of a bare sentence in a toast.
 */

export interface InsufficientCoinsInfo {
  /** What the account has right now. */
  balance: number;
  /** What the action needs, as priced by the server. */
  needed: number;
}

export const INSUFFICIENT_COINS_CODE = 'INSUFFICIENT_COINS';

/** The refusal, or null for any other response — so a caller can keep its own error path. */
export function readInsufficientCoins(status: number, body: unknown): InsufficientCoinsInfo | null {
  if (status !== 402) return null;
  const payload = body as { code?: unknown; balance?: unknown; coins_needed?: unknown } | null;
  if (!payload || payload.code !== INSUFFICIENT_COINS_CODE) return null;
  const balance = Number(payload.balance);
  const needed = Number(payload.coins_needed);
  return {
    balance: Number.isFinite(balance) ? balance : 0,
    needed: Number.isFinite(needed) ? needed : 0,
  };
}

/**
 * Thrown from a fetch site so the enclosing catch can open the dialog.
 *
 * It exists because several call sites sit deep inside flows that turn every failure into a
 * generic message ("فشل استخراج النص"), which hides the real reason from the user.
 */
export class InsufficientCoinsError extends Error {
  readonly info: InsufficientCoinsInfo;

  constructor(info: InsufficientCoinsInfo) {
    super('رصيد الكوينز غير كافٍ');
    this.name = 'InsufficientCoinsError';
    this.info = info;
  }
}
