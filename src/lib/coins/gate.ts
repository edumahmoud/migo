import { NextResponse } from 'next/server';
import { spend } from './service';
import { coinsFor, type CoinAction } from './pricing';

/**
 * The Coins gate for a billable AI action.
 *
 * Off by default: with COINS_ENABLED unset the gate does nothing, so shipping this branch cannot
 * change what any live user experiences. Course-exam grading and explanations never call it —
 * they take the exempt path in the route itself.
 *
 * Returns null when the call may proceed, or a 402 response when the balance is short.
 */
export function coinsEnabled(): boolean {
  return process.env.COINS_ENABLED === 'true';
}

export interface ChargeOptions {
  userId: string;
  action: CoinAction;
  /** The produced item id (or request id) — the idempotency handle for this charge. */
  ref: string;
  chars?: number;
  questions?: number;
  pages?: number;
  note?: string;
}

export async function chargeCoins(options: ChargeOptions): Promise<NextResponse | null> {
  if (!coinsEnabled()) return null;
  const coins = coinsFor(options.action, options);
  const result = await spend({ ...options });
  if (result.ok) return null;
  return NextResponse.json(
    {
      success: false,
      error: 'رصيد الكوينز غير كافٍ. اشحن الكوينز من صفحة الرصيد ثم أعد المحاولة.',
      code: 'INSUFFICIENT_COINS',
      coins_needed: coins,
      balance: result.balance,
    },
    { status: 402 },
  );
}

/** Pre-flight: refuse before doing the work when the balance cannot cover it. */
export async function ensureAffordable(options: Omit<ChargeOptions, 'ref'>): Promise<NextResponse | null> {
  if (!coinsEnabled()) return null;
  const { getBalance } = await import('./service');
  const needed = coinsFor(options.action, options);
  const balance = await getBalance(options.userId);
  if (balance >= needed) return null;
  return NextResponse.json(
    {
      success: false,
      error: 'رصيد الكوينز غير كافٍ. اشحن الكوينز من صفحة الرصيد ثم أعد المحاولة.',
      code: 'INSUFFICIENT_COINS',
      coins_needed: needed,
      balance,
    },
    { status: 402 },
  );
}
