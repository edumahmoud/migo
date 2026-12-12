import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { computeTransferFee, getTransferFeeSettings, setTransferFeeSettings } from '@/lib/finance/transfer-fee';

/**
 * The settlement transfer fee settings.
 *
 * GET  → { fee_percent, vat_percent, example } — admin only (the settlement
 *        dialog reads it to prefill the fee and its VAT).
 * PUT  → admin only; body { fee_percent?, vat_percent? }.
 *
 * The fee is a percentage of the payout amount; the VAT is a percentage of the
 * fee. Both are the platform's own rule for moving money, never the payment
 * gateway fee charged on the student's payment.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const settings = await getTransferFeeSettings();
  return NextResponse.json({
    success: true,
    fee_percent: settings.fee_percent,
    vat_percent: settings.vat_percent,
    // One worked example so the admin sees what the numbers mean before saving.
    example: computeTransferFee(100, settings),
  });
}

export async function PUT(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });
  }
  const payload = (body ?? {}) as { fee_percent?: unknown; vat_percent?: unknown };
  const num = (v: unknown): number | undefined => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : NaN;
  };
  const feePercent = num(payload.fee_percent);
  const vatPercent = num(payload.vat_percent);
  if (Number.isNaN(feePercent) || Number.isNaN(vatPercent)) {
    return NextResponse.json({ success: false, error: 'النسبة يجب أن تكون رقماً بين 0 و100' }, { status: 400 });
  }

  const saved = await setTransferFeeSettings({ fee_percent: feePercent, vat_percent: vatPercent });
  if (!saved.ok) {
    return NextResponse.json({ success: false, error: 'تعذر حفظ الإعداد', details: saved.error }, { status: 500 });
  }
  const settings = await getTransferFeeSettings();
  return NextResponse.json({ success: true, fee_percent: settings.fee_percent, vat_percent: settings.vat_percent });
}
