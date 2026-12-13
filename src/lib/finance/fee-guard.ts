/**
 * The fee guard: a save that would leave the platform paying to sell is refused.
 *
 * On a 1000 EGP sale the platform earns gross × commission% and pays the gateway's share of the
 * fee. When the first is smaller than the second the platform loses money on every sale, so the
 * number is refused at the moment it is saved — in the form and again on the server — unless the
 * person saving sends an explicit, per-save acknowledgement that the platform carries the fees.
 *
 * Nothing here moves the fee to the teacher. That decision belongs to each contract, so the only
 * two outcomes are "saved as it is" and "refused with the numbers".
 */

/** The example every warning is written against. */
export const FEE_GUARD_EXAMPLE_GROSS = 1000;

/** The flag a form must send with the same request to accept a loss-making setting. */
export const PLATFORM_LOSS_ACK = 'acknowledgePlatformLoss';

export interface FeeSettingInput {
  /** The teacher's commission percentage (users.commission_rate). */
  commissionPercent: number | null | undefined;
  /** The platform's share of the gateway fee, in percent. Takes precedence when given. */
  platformFeeSharePercent?: number | null;
  /** The teacher's share of the gateway fee, in percent (users.gateway_fee_teacher_share / fee_catalog.teacher_share_percent). */
  gatewayFeeShareTeacherPercent?: number | null;
  /** The gateway fee the platform pays on the example sale, when it is known. */
  gatewayFeeAmount?: number | null;
  /** The gateway fee as a percentage of the sale, used when no amount is known. */
  gatewayFeePercent?: number | null;
}

export interface FeeSettingAssessment {
  /** What the platform keeps on the example sale, after the teacher's share and its own fee share. */
  platformNet: number;
  /** Platform share of the sale before the gateway fee. */
  platformGross: number;
  /** The part of the gateway fee the platform carries. */
  platformFee: number;
  /** True when the platform does not lose money: net > 0. */
  ok: boolean;
  /** The numbers, ready to show: «بالإعداد ده المنصة بتخسر X في كل عملية». */
  message: string;
}

const num = (v: number | null | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** The platform's share of the gateway fee, from the teacher's share percent. */
export function platformFeeSharePercent(teacherSharePercent: number | null | undefined): number {
  const teacher = Math.min(100, Math.max(0, num(teacherSharePercent)));
  return 100 - teacher;
}

export function assessFeeSetting(input: FeeSettingInput): FeeSettingAssessment {
  const gross = FEE_GUARD_EXAMPLE_GROSS;
  const commission = Math.min(100, Math.max(0, num(input.commissionPercent)));
  const platformGross = Math.round(gross * (commission / 100) * 100) / 100;

  const feeShare = input.platformFeeSharePercent != null
    ? Math.min(100, Math.max(0, num(input.platformFeeSharePercent)))
    : platformFeeSharePercent(input.gatewayFeeShareTeacherPercent ?? 0);
  const gatewayFee = input.gatewayFeeAmount != null
    ? num(input.gatewayFeeAmount)
    : Math.round(gross * (Math.max(0, num(input.gatewayFeePercent)) / 100) * 100) / 100;
  const platformFee = Math.round(gatewayFee * (feeShare / 100) * 100) / 100;

  const platformNet = Math.round((platformGross - platformFee) * 100) / 100;
  const ok = platformNet > 0;
  const message = ok
    ? `على عملية ${gross} ${'EGP'}: صافي المنصة ${platformNet.toFixed(2)}.`
    : `بالإعداد ده المنصة بتخسر ${Math.abs(platformNet).toFixed(2)} في كل عملية ${gross} ${'EGP'} (حصة المنصة ${platformGross.toFixed(2)} والرسوم عليها ${platformFee.toFixed(2)}).`;
  return { platformNet, platformGross, platformFee, ok, message };
}

/**
 * The commission a catalog save is measured against.
 *
 * The platform's general commission lives in the fee catalog itself, as the row with code
 * `platform_commission`. When that row exists its value is the reference; when it does not, the
 * save has to bring one, because a share with nothing to measure it against cannot be judged.
 */
export interface CatalogGuardInput {
  /** The teacher's share of the gateway fee being saved (fee_catalog.teacher_share_percent). */
  teacherSharePercent: number | null | undefined;
  /** The general commission found in the catalog, if any. */
  generalCommissionPercent: number | null;
  /** The commission sent with this save, used only when there is no general one. */
  providedCommissionPercent: number | null;
  /** The gateway fee this row carries, as a percentage of the sale, when it is a percentage fee. */
  gatewayFeePercent: number | null;
}

export type CatalogGuardResult =
  | { ok: true; assessment: FeeSettingAssessment; commissionUsed: number }
  | { ok: false; reason: 'needs_commission'; message: string }
  | { ok: false; reason: 'platform_loses_money'; message: string; assessment: FeeSettingAssessment; commissionUsed: number };

export const CATALOG_NEEDS_COMMISSION_MESSAGE =
  'مفيش عمولة عامة محفوظة، فمش ممكن نعرف إذا كانت المنصة بتخسر في كل عملية. اضبط نسبة عمولة المنصة في صف «عمولة المنصة»، أو ابعت نسبة العمولة مع الحفظ.';

export function guardCatalogShare(input: CatalogGuardInput): CatalogGuardResult {
  const commission = input.generalCommissionPercent ?? input.providedCommissionPercent;
  if (commission === null || commission === undefined) {
    return { ok: false, reason: 'needs_commission', message: CATALOG_NEEDS_COMMISSION_MESSAGE };
  }
  const assessment = assessFeeSetting({
    commissionPercent: commission,
    gatewayFeeShareTeacherPercent: input.teacherSharePercent ?? 0,
    gatewayFeePercent: input.gatewayFeePercent ?? 0,
  });
  if (!assessment.ok) {
    return { ok: false, reason: 'platform_loses_money', message: assessment.message, assessment, commissionUsed: commission };
  }
  return { ok: true, assessment, commissionUsed: commission };
}
