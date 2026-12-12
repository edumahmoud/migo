/**
 * The deductions a settlement receipt may itemize, each read from a stored
 * field on teacher_payouts. Nothing is calculated here: a line appears only
 * when the column holds a real amount.
 *
 * The transfer fee and its VAT are shown only when the teacher bore them
 * (fee_bearer = 'teacher'); when the platform bore them the teacher was never
 * charged, so they are not the teacher's deduction and stay off the receipt.
 */
export interface ReceiptDeduction {
  label: string;
  amount: number;
}

export function payoutReceiptDeductions(
  row: {
    refund_deduction?: number | string | null;
    transfer_fee?: number | string | null;
    transfer_vat?: number | string | null;
    fee_bearer?: 'platform' | 'teacher' | null;
  },
  lang: 'ar' | 'en' = 'ar',
): ReceiptDeduction[] {
  const out: ReceiptDeduction[] = [];
  const refund = Number(row.refund_deduction ?? 0);
  if (Number.isFinite(refund) && refund > 0) {
    out.push({ label: lang === 'ar' ? 'خصم مستردات' : 'Refund deduction', amount: refund });
  }
  if (row.fee_bearer === 'teacher') {
    const fee = Number(row.transfer_fee ?? 0);
    if (Number.isFinite(fee) && fee > 0) {
      out.push({ label: lang === 'ar' ? 'رسوم تحويل التسوية' : 'Settlement transfer fee', amount: fee });
    }
    const vat = Number(row.transfer_vat ?? 0);
    if (Number.isFinite(vat) && vat > 0) {
      out.push({ label: lang === 'ar' ? 'ضريبة على رسوم التحويل' : 'VAT on the transfer fee', amount: vat });
    }
  }
  return out;
}
