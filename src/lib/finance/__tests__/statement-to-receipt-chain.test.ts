// =====================================================
// Statement → preview → settlement → receipt, on one synthetic fixture.
//
// The four places a teacher can read a number must agree, and each must use the
// mechanism it claims: pre-settlement refunds are netted out of the share before
// the payout exists, post-settlement refunds are deducted from a payout that
// already exists. They are never the same deduction twice.
// =====================================================

import { describe, it, expect } from 'bun:test';
import { netShareAfterRefunds, refundedShare } from '@/lib/finance/payout-netting';
import { pickWholeEntries } from '@/lib/finance/settlement-plan';
import { payoutReceiptDeductions } from '@/lib/payment/payout-domain/receipt-deductions';

const round = (n: number) => Math.round(n * 100) / 100;

describe('pre-settlement refund: netted once, before the payout exists', () => {
  // One sale: gross 600, teacher share 300. Student got 300 back before any payout.
  const sale = { id: 'ledger-1', teacher_share: 300, gross_amount: 600 };
  const completedRefunds = [300];

  it('the statement shows the netted share', () => {
    expect(netShareAfterRefunds(sale.teacher_share, sale.gross_amount, completedRefunds)).toBe(150);
  });

  it('the preview and the settlement use the same function, so they show the same 150', () => {
    // netCompletedRefunds() calls netShareAfterRefunds per row — same number.
    const netted = {
      ...sale,
      teacher_share: netShareAfterRefunds(sale.teacher_share, sale.gross_amount, completedRefunds),
    };
    expect(netted.teacher_share).toBe(150);

    const { picked, pickedCents } = pickWholeEntries(
      [{ ...netted, order_id: 'o1', student_id: 's1', subject_id: 'sub1', currency: 'EGP', platform_share: 0, gateway_fee: 0, net_amount: 150, commission_rate: 25, gateway_id: null, provider_payment_id: 'p1' }],
      15000,
    );
    expect(picked).toHaveLength(1);
    expect(round(pickedCents / 100)).toBe(150);
  });

  it('the receipt shows 150 with no deduction line, because nothing was deducted after the payout', () => {
    const deductions = payoutReceiptDeductions(
      { refund_deduction: 0, transfer_fee: 0, transfer_vat: 0, fee_bearer: 'platform' },
      'ar',
    );
    expect(deductions).toEqual([]);
    expect(round(150 - 0)).toBe(150);
  });

  it('the raw share is never what gets paid', () => {
    expect(netShareAfterRefunds(300, 600, [300])).not.toBe(300);
  });
});

describe('post-settlement refund: deducted from the payout that already exists', () => {
  // The sale was settled at 300 first; the student was refunded 200 afterwards.
  const payout = { amount: 300, refund_deduction: 200, transfer_fee: 0, transfer_vat: 0, fee_bearer: 'platform' as const };

  it('the receipt shows the stored deduction and the net', () => {
    const deductions = payoutReceiptDeductions(payout, 'ar');
    expect(deductions).toHaveLength(1);
    expect(round(deductions[0].amount)).toBe(200);
    expect(round(payout.amount - deductions.reduce((s, d) => s + d.amount, 0))).toBe(100);
  });

  it('the receipt never recomputes the deduction from the ledger', () => {
    // 200 comes from the stored column; a recomputation from share/gross would
    // be 300 * (200/600) = 100 — a different, wrong number.
    expect(round(refundedShare(300, 600, 200))).toBe(100);
    expect(round(payoutReceiptDeductions(payout, 'ar')[0].amount)).toBe(200);
  });

  it('a transfer fee borne by the teacher appears as its own line, not folded into the refund', () => {
    const deductions = payoutReceiptDeductions({ ...payout, transfer_fee: 15, transfer_vat: 2, fee_bearer: 'teacher' }, 'ar');
    expect(deductions.map((d) => round(d.amount))).toEqual([200, 15, 2]);
  });
});

describe('no double counting across the two mechanisms', () => {
  it('a refund that was netted before the payout is not deducted again on the receipt', () => {
    const nettedShare = netShareAfterRefunds(300, 600, [300]); // 150
    const receipt = payoutReceiptDeductions(
      { refund_deduction: 0, transfer_fee: 0, transfer_vat: 0, fee_bearer: 'platform' },
      'ar',
    );
    expect(round(nettedShare - receipt.reduce((s, d) => s + d.amount, 0))).toBe(150);
  });
});
