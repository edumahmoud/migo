/**
 * Split of a payment when the gateway fee is DEDUCTED from the price the student paid
 * (fee_catalog.charge_mode = 'deducted'), v209. Mirrors activate_subscription_after_payment.
 *
 *   F  = the gateway fee (rounded to piastres)
 *   Ft = F x teacherSharePct / 100   (borne by the teacher)
 *   Fp = F - Ft                      (borne by the platform)
 *   base       = price - Ft
 *   commission = base x ratePct / 100 + fixed, capped at base
 *   teacher    = base - commission
 *   platform   = commission - Fp     (net of the fee it absorbs)
 *   teacher + platform + F = price
 */
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface GatewayFeeSplit {
  gatewayFee: number;
  gatewayFeeTeacher: number;
  gatewayFeePlatform: number;
  commission: number;
  teacherShare: number;
  platformShare: number;
}

export function splitWithGatewayFee(p: {
  price: number;
  ratePct: number;
  fixed: number;
  fee: number;
  teacherSharePct: number;
}): GatewayFeeSplit {
  const share = Math.min(Math.max(p.teacherSharePct, 0), 100);
  const fee = r2(Math.max(p.fee, 0));
  const ft = r2((fee * share) / 100);
  const fp = r2(fee - ft);
  const base = Math.max(r2(p.price - ft), 0);
  const commission = Math.min(r2(r2((base * p.ratePct) / 100) + Math.max(p.fixed, 0)), base);
  return {
    gatewayFee: fee,
    gatewayFeeTeacher: ft,
    gatewayFeePlatform: fp,
    commission,
    teacherShare: r2(base - commission),
    platformShare: r2(commission - fp),
  };
}
