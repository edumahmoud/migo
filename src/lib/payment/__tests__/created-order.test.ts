// =====================================================
// POST /api/student/orders — reading the answer
// =====================================================
// The "link a teacher, then subscribe" screen opens the payment dialog from
// this response. A new order is keyed `id`, an order the student already had
// pending is keyed `order_id`; both must reach the dialog, or the student sees
// an error over an order that is sitting there waiting to be paid.

import { describe, test, expect } from 'bun:test';
import { resolveCreatedOrder } from '../created-order';

describe('resolveCreatedOrder', () => {
  test('a brand-new order is read from created_orders', () => {
    const resolved = resolveCreatedOrder(
      { created_orders: [{ id: 'order-new', subject_id: 'sub-1', amount: 500, grand_total: 515, currency: 'EGP' }] },
      'sub-1',
    );
    expect(resolved?.orderId).toBe('order-new');
    expect(resolved?.amount).toBe(500);
    expect(resolved?.grandTotal).toBe(515);
    expect(resolved?.currency).toBe('EGP');
  });

  test('a pending order the server skipped is read from skipped_orders', () => {
    const resolved = resolveCreatedOrder(
      {
        created_orders: [],
        skipped_orders: [{ order_id: 'order-pending', subject_id: 'sub-1', amount: 500, base_amount: 500, fees_total: 0, grand_total: 500, currency: 'EGP' }],
      },
      'sub-1',
    );
    expect(resolved?.orderId).toBe('order-pending');
    expect(resolved?.baseAmount).toBe(500);
    expect(resolved?.feesTotal).toBe(0);
  });

  test('another subject in the same answer is ignored', () => {
    const resolved = resolveCreatedOrder(
      { created_orders: [{ id: 'order-other', subject_id: 'sub-2', amount: 300 }] },
      'sub-1',
    );
    expect(resolved).toBeNull();
  });

  test('a row with no usable id is not treated as an order', () => {
    expect(resolveCreatedOrder({ created_orders: [{ subject_id: 'sub-1', amount: 500 }] }, 'sub-1')).toBeNull();
  });

  test('a free order keeps amount 0 so the caller can activate it directly', () => {
    const resolved = resolveCreatedOrder({ created_orders: [{ id: 'order-free', subject_id: 'sub-1', amount: 0 }] }, 'sub-1');
    expect(resolved?.orderId).toBe('order-free');
    expect(resolved?.amount).toBe(0);
  });
});
