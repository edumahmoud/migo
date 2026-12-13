/**
 * Totals printed on the admin transaction receipt, from the stored ledger row.
 *
 * The receipt must show the money each side actually keeps. A deducted gateway fee is
 * posted to the ledger after the row was priced, so `platform_share` is the commission
 * the platform charged, not what it keeps; and when the row was priced with the fee
 * already known, `platform_share` is already net of it. `deductedFeeInShares` tells the
 * two apart, so neither shape is counted twice:
 *
 *   shares gross of the fee:  commission = platform_share,               net = platform_share − fee share
 *   shares net of the fee:    commission = platform_share + fee share,   net = platform_share
 *
 * The printed lines then add up: gross = teacher net + platform net + gateway fee.
 */
import { deductedFeeInShares } from './statement';

export interface AdminReceiptTotals {
  grossAmount: number;
  teacherShare: number;
  platformShare: number;
  gatewayFee?: { total: number; teacher: number; platform: number };
  platformCommission?: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function adminReceiptTotals(row: {
  gross_amount: number | string;
  teacher_share: number | string;
  platform_share: number | string;
  gateway_fee: number | string | null;
  gateway_fee_mode?: string | null;
  gateway_fee_teacher: number | string | null;
  gateway_fee_platform: number | string | null;
}): AdminReceiptTotals {
  const inside = deductedFeeInShares({ ...row, gateway_fee: row.gateway_fee ?? 0, gateway_fee_mode: row.gateway_fee_mode ?? null });
  const feePlatform = Number(row.gateway_fee_platform ?? 0);
  const feeTeacher = Number(row.gateway_fee_teacher ?? 0);
  const totals: AdminReceiptTotals = {
    grossAmount: Number(row.gross_amount),
    teacherShare: r2(Number(row.teacher_share) - (inside.insideC - inside.fromPlatformC) / 100),
    platformShare: r2(Number(row.platform_share) - inside.fromPlatformC / 100),
  };
  // Deducted-mode rows carry the per-side fee split; show the full breakdown only then,
  // so legacy on_top rows (all zeros) keep the simple 3-line totals.
  if (feeTeacher + feePlatform > 0) {
    totals.gatewayFee = { total: Number(row.gateway_fee ?? 0), teacher: feeTeacher, platform: feePlatform };
    totals.platformCommission = r2(Number(row.platform_share) + feePlatform - inside.fromPlatformC / 100);
  }
  return totals;
}
