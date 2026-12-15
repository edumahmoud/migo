import { NextResponse } from 'next/server';
import { coinsRolloutState } from './rollout';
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
  // A rollout blocker keeps the whole rail off: nothing is charged and nothing is given away.
  const state = coinsRolloutState();
  if (process.env.COINS_ENABLED === 'true' && state.blockers.length > 0) {
    console.warn('[coins] disabled by rollout blocker:', state.blockers.join(' | '));
  }
  return state.enabled;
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

/**
 * Hold before the work, then settle or release. This is the shape every billable route uses:
 * a short balance is refused before any model time is spent, a failure costs nothing, and a
 * success is charged exactly once.
 */
export interface HoldHandle { ref: string; action: CoinAction; coins: number; balance: number }

export async function holdCoins(options: ChargeOptions): Promise<{ block: NextResponse | null; hold: HoldHandle | null }> {
  if (!coinsEnabled()) return { block: null, hold: null };
  const { reserve } = await import('./service');
  const result = await reserve(options);
  if (!result.ok) {
    return {
      block: NextResponse.json(
        {
          success: false,
          error: 'رصيد الكوينز غير كافٍ. اشحن الكوينز من صفحة الرصيد ثم أعد المحاولة.',
          code: 'INSUFFICIENT_COINS',
          coins_needed: result.coins,
          balance: result.balance,
        },
        { status: 402 },
      ),
      hold: null,
    };
  }
  return { block: null, hold: { ref: options.ref, action: options.action, coins: result.coins, balance: result.balance } };
}

export async function settleHold(hold: HoldHandle | null): Promise<void> {
  if (!hold) return;
  const { settle } = await import('./service');
  await settle(hold.ref, hold.action);
}

export async function releaseHold(hold: HoldHandle | null): Promise<void> {
  if (!hold) return;
  const { release } = await import('./service');
  await release(hold.ref, hold.action);
}

/**
 * Wrap one piece of AI work in the coin lifecycle: hold → work → settle, or release on failure.
 * A route calls this instead of touching the wallet itself, so every billable route behaves the
 * same way and a thrown error never costs the user coins.
 */
export async function withCoins<T>(
  options: ChargeOptions,
  work: () => Promise<T>,
): Promise<{ block: NextResponse | null; value: T | null }> {
  const { block, hold } = await holdCoins(options);
  if (block) return { block, value: null };
  try {
    const value = await work();
    await settleHold(hold);
    return { block: null, value };
  } catch (error) {
    await releaseHold(hold);
    throw error;
  }
}
