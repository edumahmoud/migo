import { describe, expect, it } from 'bun:test';
import { refundWindowText, buildPurchaseReceipt, buildRefundReceipt, esc } from '../receipt-templates';

const base = 'https://example.test';

describe('receipt emails', () => {
  it('purchase receipt has course, amount, transaction, date and the refund wording', () => {
    const m = buildPurchaseReceipt({
      studentName: 'أحمد', courses: [{ name: 'فيزياء', amount: 400 }], total: 400, currency: 'EGP',
      transactionId: '588023934', orderCode: '669989592', paidAt: '2026-12-04T13:01:00Z', baseUrl: base,
    });
    expect(m.subject).toContain('إيصال');
    for (const s of ['فيزياء', '400.00 EGP', '588023934', '669989592', refundWindowText(48), `${base}/refund`]) {
      expect(m.html).toContain(esc(s));
      expect(m.text).toContain(s);
    }
    expect(m.html).toContain('dir="rtl"');
  });

  it('refund receipt: same payment method for gateway, different wording for manual', () => {
    const input = {
      studentName: 'أحمد', courseName: 'كيمياء', amount: 350, currency: 'EGP', transactionId: '588023934',
      refundTransactionId: '588116974', paidAt: '2026-12-04T13:01:00Z', refundedAt: '2026-12-04T15:00:00Z', baseUrl: base,
    };
    const g = buildRefundReceipt({ ...input, mode: 'gateway' });
    expect(g.text).toContain('وسيلة الدفع نفسها');
    expect(g.text).toContain('588116974');
    expect(g.text).toContain(refundWindowText(48));
    const m = buildRefundReceipt({ ...input, mode: 'manual' });
    expect(m.text).not.toContain('وسيلة الدفع نفسها');
  });

  it('escapes html in names', () => {
    const m = buildPurchaseReceipt({
      studentName: '<b>x</b>', courses: [{ name: '<script>', amount: 1 }], total: 1, currency: 'EGP',
      transactionId: null, orderCode: null, paidAt: '2026-12-04T13:01:00Z', baseUrl: base,
    });
    expect(m.html).not.toContain('<script>');
  });
  it('header carries the institution logo it is given', () => {
    const m = buildPurchaseReceipt({
      studentName: 'a', courses: [{ name: 'c', amount: 1 }], total: 1, currency: 'EGP',
      transactionId: null, orderCode: null, paidAt: '2026-12-04T13:01:00Z', baseUrl: base,
      logoUrl: 'https://storage.test/institution/logo_1.png',
    });
    expect(m.html).toContain('src="https://storage.test/institution/logo_1.png"');
    expect(m.html).toContain('alt="AttenDo"');
  });

  it('header has no image at all when the institution has no logo', () => {
    // The platform icon used to stand in here. It is not the institution's mark, so with no
    // logo the header is the wordmark alone — never an <img> pointing at a substitute.
    const m = buildPurchaseReceipt({
      studentName: 'a', courses: [{ name: 'c', amount: 1 }], total: 1, currency: 'EGP',
      transactionId: null, orderCode: null, paidAt: '2026-12-04T13:01:00Z', baseUrl: base,
    });
    expect(m.html).not.toContain('<img');
    expect(m.html).toContain('AttenDo');
  });
  it('course row shows the course code instead of the price', () => {
    const m = buildPurchaseReceipt({
      studentName: 'a', courses: [{ name: 'ICT', amount: 400, code: 'RWDQ4F' }], total: 400, currency: 'EGP',
      transactionId: null, orderCode: null, paidAt: '2026-12-04T13:01:00Z', baseUrl: base,
    });
    expect(m.text).toContain('المقرر: ICT\nرمز المقرر: RWDQ4F');
    expect(m.text).not.toContain('(RWDQ4F)');
    const lg = buildPurchaseReceipt({
      studentName: 'a', courses: [{ name: 'ICT', amount: 400 }], total: 400, currency: 'EGP',
      transactionId: null, orderCode: null, paidAt: '2026-12-04T13:01:00Z', baseUrl: base, logoUrl: 'https://x.test/l.png',
    });
    expect(lg.html).toContain('src="https://x.test/l.png"');
  });
  it('shows payment method rows only when given', () => {
    const base0 = { studentName: 'a', courses: [{ name: 'c', amount: 1 }], total: 1, currency: 'EGP', transactionId: null, orderCode: null, paidAt: '2026-12-04T13:01:00Z', baseUrl: base };
    const withM = buildPurchaseReceipt({ ...base0, methodRows: [['وسيلة الدفع', 'بطاقة'], ['رقم البطاقة', '•••• 2346']] });
    expect(withM.text).toContain('وسيلة الدفع: بطاقة');
    expect(withM.text).toContain('رقم البطاقة: •••• 2346');
    expect(buildPurchaseReceipt(base0).text).not.toContain('وسيلة الدفع');
    const r = buildRefundReceipt({ studentName: 'a', courseName: 'c', amount: 1, currency: 'EGP', mode: 'gateway', transactionId: null, refundTransactionId: null, paidAt: null, refundedAt: '2026-12-04T13:01:00Z', baseUrl: base, methodRows: [['وسيلة الدفع', 'محفظة إلكترونية'], ['رقم المحفظة', '01•••••5678']] });
    expect(r.text).toContain('رقم المحفظة: 01•••••5678');
  });

  it('refund wording follows the platform setting', () => {
    const m = buildPurchaseReceipt({
      studentName: 'a', courses: [{ name: 'c', amount: 1 }], total: 1, currency: 'EGP',
      transactionId: null, orderCode: null, paidAt: '2026-12-04T13:01:00Z', baseUrl: base, refundWindowHours: 24,
    });
    expect(m.text).toContain('24 ساعة');
    expect(m.text).not.toContain('48 ساعة');
  });
});
