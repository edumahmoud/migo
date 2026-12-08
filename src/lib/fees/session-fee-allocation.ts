/**
 * v252: gateway fees across a multi-order checkout session.
 *
 * A fee with charge_mode = 'deducted' (the Paymob gateway fee) is snapshotted
 * per order when the order is created, using the formula
 *   amount = base x value / 100 + fixed_value
 * so a session made of two orders carried the fixed part (3 EGP) twice:
 * 400 -> 14.00 and 300 -> 11.25 = 25.25 recorded, while the gateway charges
 * ONE transaction on 700: 700 x 2.75% + 3 = 22.25.
 *
 * This module reallocates the deducted fee across the orders of one session so
 * the recorded total equals the fee on the single transaction:
 *   - each order carries its own percentage part (base x value / 100);
 *   - the fixed part is charged once, on the LARGEST order of the session
 *     (ties go to the older order), so the cheaper course never shows a higher
 *     fee than the dearer one, and the largest order keeps the same number it
 *     would carry on its own;
 *   - that same order also absorbs the rounding remainder, so no piastre is
 *     created or lost and the total matches the formula exactly.
 *
 * A single-order session is unchanged: percentage part + fixed = the formula.
 *
 * The snapshot itself (value, fixed_value, base_amount) is never re-read from
 * fee_catalog here: the allocation only redistributes what was already
 * snapshotted, so a later catalog change cannot move an existing session.
 */

export interface DeductedFeeSnapshot {
  /** fee_catalog code, e.g. 'paymob'. */
  code: string;
  fee_kind: string;
  /** percentage (0-100) for fee_kind = 'percentage', or the EGP amount for 'flat'. */
  value: number;
  /** extra fixed EGP added to a percentage fee. */
  fixed_value: number;
  /** the basis this row was snapshotted on (the order's price). */
  base_amount: number;
  /** what the row currently holds. */
  calculated_amount: number;
}

export interface SessionOrderFees {
  orderId: string;
  /** The order's deducted-mode fee rows (one per code). */
  deducted: DeductedFeeSnapshot[];
}

export interface AllocatedFee {
  orderId: string;
  code: string;
  /** The amount this order should carry for this code. */
  calculatedAmount: number;
  /** What it carried before (from the snapshot). */
  previousAmount: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The fee on ONE gateway transaction over `baseTotal`, using a snapshotted row. */
export function sessionFeeTotal(row: DeductedFeeSnapshot, baseTotal: number): number {
  if (row.fee_kind === 'percentage') {
    return r2((baseTotal * Number(row.value)) / 100 + (Number(row.fixed_value) || 0));
  }
  // flat fee: charged once per session
  return r2(Number(row.value) || 0);
}

/**
 * The amount one order should carry for each of its deducted fees when it is
 * charged as its own transaction (also the target when an order leaves a
 * session). Equal to the snapshot formula, so it never moves a fresh order.
 */
export function singleOrderDeductedFees(order: SessionOrderFees): AllocatedFee[] {
  return order.deducted.map((row) => ({
    orderId: order.orderId,
    code: row.code,
    calculatedAmount: sessionFeeTotal(row, Number(row.base_amount) || 0),
    previousAmount: Number(row.calculated_amount) || 0,
  }));
}

/**
 * Redistribute every deducted fee code across the session's orders.
 *
 * `orders` must be passed oldest first: the largest order of the session
 * carries the fixed part plus the rounding remainder for each code, and ties on
 * amount go to the earliest order in that list.
 *
 * Returns null when the split cannot be done safely (an order would end up
 * with a negative fee, or a code has no usable base); the caller must then
 * leave the rows exactly as they are.
 */
export function allocateSessionDeductedFees(orders: SessionOrderFees[]): AllocatedFee[] | null {
  if (orders.length === 0) return null;

  // code -> the orders that carry it, in session order
  const byCode = new Map<string, Array<{ orderId: string; row: DeductedFeeSnapshot }>>();
  for (const order of orders) {
    for (const row of order.deducted) {
      const list = byCode.get(row.code) ?? [];
      list.push({ orderId: order.orderId, row });
      byCode.set(row.code, list);
    }
  }

  const out: AllocatedFee[] = [];

  for (const members of byCode.values()) {
    // One order carrying the code: the snapshot already is the formula for a
    // single transaction.
    if (members.length === 1) {
      const m = members[0];
      out.push({
        orderId: m.orderId,
        code: m.row.code,
        calculatedAmount: sessionFeeTotal(m.row, Number(m.row.base_amount) || 0),
        previousAmount: Number(m.row.calculated_amount) || 0,
      });
      continue;
    }

    const baseTotal = r2(members.reduce((s, m) => s + (Number(m.row.base_amount) || 0), 0));
    if (!(baseTotal > 0)) return null;

    const total = sessionFeeTotal(members[0].row, baseTotal);
    const isPercentage = members[0].row.fee_kind === 'percentage';

    // The anchor carries the fixed part and the rounding remainder: the largest
    // order of the session (ties -> the earliest in the given list).
    let anchor = 0;
    for (let i = 1; i < members.length; i += 1) {
      const base = Number(members[i].row.base_amount) || 0;
      const anchorBase = Number(members[anchor].row.base_amount) || 0;
      if (base > anchorBase) anchor = i;
    }

    const parts: number[] = [];
    let allocated = 0;
    for (let i = 0; i < members.length; i += 1) {
      if (i === anchor) { parts.push(0); continue; }
      const base = Number(members[i].row.base_amount) || 0;
      const part = isPercentage ? r2((base * Number(members[i].row.value)) / 100) : 0;
      parts.push(part);
      allocated = r2(allocated + part);
    }
    const anchorAmount = r2(total - allocated);
    if (anchorAmount < 0) return null;
    parts[anchor] = anchorAmount;

    members.forEach((m, i) => {
      out.push({
        orderId: m.orderId,
        code: m.row.code,
        calculatedAmount: parts[i],
        previousAmount: Number(m.row.calculated_amount) || 0,
      });
    });
  }

  return out;
}
