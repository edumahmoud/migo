import { describe, expect, it } from 'bun:test';
import { payoutReceiptDeductions } from '../receipt-deductions';

describe('payoutReceiptDeductions', () => {
  it('itemizes the refund deduction that was stored', () => {
    expect(payoutReceiptDeductions({ refund_deduction: '50.00' })).toEqual([{ label: 'خصم مستردات', amount: 50 }]);
  });

  it('itemizes fee and VAT only when the teacher bore them', () => {
    const row = { transfer_fee: '25.00', transfer_vat: '3.50', fee_bearer: 'teacher' as const };
    expect(payoutReceiptDeductions(row)).toEqual([
      { label: 'رسوم تحويل التسوية', amount: 25 },
      { label: 'ضريبة على رسوم التحويل', amount: 3.5 },
    ]);
  });

  it('shows nothing the platform bore', () => {
    expect(payoutReceiptDeductions({ transfer_fee: '25.00', transfer_vat: '3.50', fee_bearer: 'platform' })).toEqual([]);
  });

  it('shows nothing when the stored fee is zero', () => {
    expect(payoutReceiptDeductions({ transfer_fee: '0', transfer_vat: '0', fee_bearer: 'teacher' })).toEqual([]);
  });

  it('returns an empty list for a settlement with no deductions', () => {
    expect(payoutReceiptDeductions({ refund_deduction: '0', transfer_fee: null, transfer_vat: null, fee_bearer: null })).toEqual([]);
  });

  it('labels in English when asked', () => {
    expect(payoutReceiptDeductions({ refund_deduction: '10', fee_bearer: 'teacher', transfer_fee: '5' }, 'en')).toEqual([
      { label: 'Refund deduction', amount: 10 },
      { label: 'Settlement transfer fee', amount: 5 },
    ]);
  });
});
