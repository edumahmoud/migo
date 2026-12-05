import { describe, expect, it } from 'bun:test';
import { resolveRefundStatus } from '../refund-status';

describe('refund-status', () => {
  it('a fully refunded order marks the order and the payment', () => {
    const d = resolveRefundStatus([{ order_id: 'o1', gross: 400, refunded: 400 }]);
    expect(d.orders.get('o1')).toBe('refunded');
    expect(d.payment).toBe('refunded');
  });

  it('a partial refund leaves the order paid', () => {
    const d = resolveRefundStatus([{ order_id: 'o1', gross: 400, refunded: 100 }]);
    expect(d.orders.get('o1')).toBe('paid');
    expect(d.payment).toBe('paid');
  });

  it('one course refunded in a two-course checkout does not touch the other', () => {
    const d = resolveRefundStatus([
      { order_id: 'o1', gross: 400, refunded: 400 },
      { order_id: 'o2', gross: 250, refunded: 0 },
    ]);
    expect(d.orders.get('o1')).toBe('refunded');
    expect(d.orders.get('o2')).toBe('paid');
    expect(d.payment).toBe('paid');
  });

  it('the payment is refunded only when every order is', () => {
    const d = resolveRefundStatus([
      { order_id: 'o1', gross: 400, refunded: 400 },
      { order_id: 'o2', gross: 250, refunded: 250 },
    ]);
    expect(d.payment).toBe('refunded');
  });

  it('two ledger rows on one order add up', () => {
    const d = resolveRefundStatus([
      { order_id: 'o1', gross: 200, refunded: 200 },
      { order_id: 'o1', gross: 200, refunded: 0 },
    ]);
    expect(d.orders.get('o1')).toBe('paid');
  });

  it('rows without an order still count toward nothing, so the payment stays paid', () => {
    const d = resolveRefundStatus([{ order_id: null, gross: 400, refunded: 400 }]);
    expect(d.orders.size).toBe(0);
    expect(d.payment).toBe('paid');
  });

  it('rounds piastres so 0.1 + 0.2 counts as 0.3', () => {
    const d = resolveRefundStatus([
      { order_id: 'o1', gross: 0.3, refunded: 0.1 },
      { order_id: 'o1', gross: 0, refunded: 0.2 },
    ]);
    expect(d.orders.get('o1')).toBe('refunded');
  });
});
