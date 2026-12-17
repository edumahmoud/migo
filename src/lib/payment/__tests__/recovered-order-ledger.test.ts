import { describe, test, expect } from 'bun:test';
import { bookRecoveredOrderLedger, type LedgerCommissionDeps } from '@/lib/payment/recovered-order-ledger';

// Injected commission stubs — the real module is left untouched for other suites.
const effectiveRate = { rate: 0.1, source: 'global' as const };
const shares = {
  kind: 'v88' as const,
  grossAmount: 1000,
  platformShare: 100,
  teacherShare: 800,
  netAmount: 800,
  subscriptionTotal: 900,
  taxAmount: 100,
  otherFeesAmount: 0,
  gatewayFee: 100,
  gatewayFeeTeacher: 0,
  gatewayFeePlatform: 100,
  gatewayFeeMode: 'deducted' as const,
  feesBreakdown: { note: 'test' },
};

class FakeOrderFeesSnapshotError extends Error {
  reason = 'missing';
}

const deps = {
  getEffectiveCommissionRate: async () => effectiveRate,
  calculateSharesFromOrderFees: async () => shares,
  OrderFeesSnapshotError: FakeOrderFeesSnapshotError,
} as unknown as LedgerCommissionDeps;

interface Inserted { table: string; payload?: Record<string, unknown> }

function fakeClient(opts: { teacherId?: string | null; paymentId?: string | null; insertError?: string | null } = {}) {
  const inserted: Inserted[] = [];
  return {
    inserted,
    from(table: string) {
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      builder.select = chain;
      builder.eq = chain;
      builder.maybeSingle = async () => {
        if (table === 'subjects') {
          return { data: opts.teacherId === undefined ? { teacher_id: 't-1' } : opts.teacherId === null ? null : { teacher_id: opts.teacherId }, error: null };
        }
        if (table === 'payments') {
          return { data: opts.paymentId === undefined ? { id: 'pay-1' } : opts.paymentId === null ? null : { id: opts.paymentId }, error: null };
        }
        return { data: null, error: null };
      };
      builder.insert = async (payload: Record<string, unknown>) => {
        inserted.push({ table, payload });
        return { error: opts.insertError ? { message: opts.insertError } : null };
      };
      return builder;
    },
  };
}

const order = {
  id: 'order-1',
  student_id: 'stu-1',
  subject_id: 'sub-1',
  amount: 1000,
  base_amount: 900,
  grand_total: 1000,
  currency: 'EGP',
  gateway_id: 'paymob',
};

describe('bookRecoveredOrderLedger', () => {
  test('writes the same ledger row shape as the verify fallback', async () => {
    const client = fakeClient();
    const result = await bookRecoveredOrderLedger(client as never, order, 'txn-1', '[test]', deps);
    expect(result.booked).toBe(true);

    const ledger = client.inserted.find((i) => i.table === 'financial_ledger');
    expect(ledger).toBeDefined();
    const payload = ledger!.payload!;
    expect(payload.payment_id).toBe('pay-1');
    expect(payload.order_id).toBe('order-1');
    expect(payload.student_id).toBe('stu-1');
    expect(payload.subject_id).toBe('sub-1');
    expect(payload.teacher_id).toBe('t-1');
    expect(payload.gateway_id).toBe('paymob');
    expect(payload.provider_payment_id).toBe('txn-1');
    expect(payload.currency).toBe('EGP');
    expect(payload.gross_amount).toBe(1000);
    expect(payload.platform_share).toBe(100);
    expect(payload.teacher_share).toBe(800);
    expect(payload.net_amount).toBe(800);
    expect(payload.commission_rate).toBe(0.1);
    expect(payload.status).toBe('paid');
    // v88 snapshot fields carried over
    expect(payload.subscription_total).toBe(900);
    expect(payload.tax_amount).toBe(100);
    expect(payload.gateway_fee).toBe(100);
    expect(payload.gateway_fee_mode).toBe('deducted');
  });

  test('no payments row means no ledger row', async () => {
    const client = fakeClient({ paymentId: null });
    const result = await bookRecoveredOrderLedger(client as never, order, 'txn-2', '[test]', deps);
    expect(result).toEqual({ booked: false, reason: 'no_payment_row' });
    expect(client.inserted).toHaveLength(0);
  });

  test('a failed insert is reported, not thrown', async () => {
    const client = fakeClient({ insertError: 'duplicate key' });
    const result = await bookRecoveredOrderLedger(client as never, order, 'txn-3', '[test]', deps);
    expect(result.booked).toBe(false);
    if (!result.booked) expect(result.reason).toBe('insert_failed');
  });

  test('a missing subject teacher falls back to the nil uuid', async () => {
    const client = fakeClient({ teacherId: null });
    await bookRecoveredOrderLedger(client as never, order, 'txn-4', '[test]', deps);
    const ledger = client.inserted.find((i) => i.table === 'financial_ledger');
    expect(ledger!.payload!.teacher_id).toBe('00000000-0000-0000-0000-000000000000');
  });
});
