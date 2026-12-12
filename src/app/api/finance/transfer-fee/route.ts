import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { getKashierTransferConfig } from '@/lib/payment/payout-domain/adapters/kashier-transfer-config';
import { kashierTransferAdapter } from '@/lib/payment/payout-domain/adapters/kashier-transfer-adapter';
import { getPaymobPayoutConfig } from '@/lib/payment/payout-domain/adapters/paymob-payout-config';

/**
 * The settlement transfer fee, asked from the payment gateway.
 *
 * GET ?amount=580.00
 *   → { available: true, gateway: 'kashier', fee, vat, total } when a payout
 *     gateway can quote the fee before the transfer;
 *   → { available: false, reason: 'gateway_not_enabled' | 'gateway_quotes_after_transfer' }
 *     otherwise. The dialog shows "غير متاح — البوابة مش مفعّلة" instead of a
 *     misleading zero, and the settlement can still be recorded by hand.
 *
 * There is no manual percentage any more: the number comes from the gateway.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const amount = Number(new URL(request.url).searchParams.get('amount') ?? '0');
  const safeAmount = Number.isFinite(amount) && amount > 0 ? amount : 0;

  // Kashier quotes fees before the transfer (fee-inquiry endpoint).
  if (getKashierTransferConfig()) {
    try {
      const quote = await kashierTransferAdapter.inquireFee(safeAmount, 'wallet');
      return NextResponse.json({
        success: true,
        available: true,
        gateway: 'kashier',
        fee: quote.feeAmount,
        vat: quote.vatAmount,
        total: quote.totalAmount,
      });
    } catch {
      return NextResponse.json({
        success: true,
        available: false,
        gateway: 'kashier',
        reason: 'gateway_error',
      });
    }
  }

  // Paymob returns the fee with the disbursement itself, not before it.
  if (getPaymobPayoutConfig()) {
    return NextResponse.json({
      success: true,
      available: false,
      gateway: 'paymob',
      reason: 'gateway_quotes_after_transfer',
    });
  }

  return NextResponse.json({ success: true, available: false, gateway: null, reason: 'gateway_not_enabled' });
}
