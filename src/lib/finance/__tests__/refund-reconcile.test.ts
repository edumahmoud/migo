import { describe, test, expect } from 'bun:test';
import { reconcileStuckRefundRequests, STUCK_AFTER_MINUTES } from '@/lib/finance/refund-reconcile';

const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const OLD = new Date(NOW - 60 * 60 * 1000).toISOString();

type Row = Record<string, unknown>;

function fakeClient(rows: { stuck?: Row[]; refunds?: Row[]; ledger?: Row | null }) {
  const updates: Array<{ table: string; payload: Row; id?: string }> = [];
  return {
    updates,
    from(table: string) {
      const b: Record<string, unknown> = {};
      let filterId: string | undefined;
      b.select = () => b;
      b.eq = (col: string, val: string) => { if (col === 'id') filterId = val; return b; };
      b.lt = () => b;
      b.limit = () => b;
      b.maybeSingle = async () => ({ data: table === 'financial_ledger' ? (rows.ledger ?? { id: 'led-1' }) : null, error: null });
      b.update = (payload: Row) => { updates.push({ table, payload, id: filterId }); return b; };
      b.then = (resolve: (v: unknown) => void) => {
        if (table === 'refund_requests') return resolve({ data: rows.stuck ?? [], error: null });
        if (table === 'refunds') return resolve({ data: rows.refunds ?? [], error: null });
        return resolve({ data: null, error: null });
      };
      return b;
    },
  };
}

const stuckRequest = (over: Row = {}): Row => ({
  id: 'req-1',
  ledger_id: 'led-1',
  order_id: 'ord-1',
  subject_id: 'sub-1',
  execution_status: 'executing',
  last_execution_at: OLD,
  idempotency_key: 'refundreq:req-1',
  ...over,
});

describe('refund request reconciliation', () => {
  test('closes the request when the gateway refund already completed (crash after the money moved)', async () => {
    const c = fakeClient({ stuck: [stuckRequest()], refunds: [{ id: 'r1', ledger_id: 'led-1', status: 'completed', provider_refund_id: 'pr-9' }] });
    const report = await reconcileStuckRefundRequests(c as never, { now: NOW });
    expect(report.closed).toBe(1);
    const update = c.updates.find((u) => u.table === 'refund_requests')!;
    expect(update.payload.status).toBe('refunded');
    expect(update.payload.execution_status).toBe('completed');
    expect(update.payload.provider_refund_id).toBe('pr-9');
    expect(report.details[0].outcome).toBe('closed_from_completed_refund');
  });

  test('never re-executes when a pending refund carries a provider id', async () => {
    const c = fakeClient({ stuck: [stuckRequest()], refunds: [{ id: 'r1', ledger_id: 'led-1', status: 'pending', provider_refund_id: 'pr-7' }] });
    const report = await reconcileStuckRefundRequests(c as never, { now: NOW });
    expect(report.awaitingProvider).toBe(1);
    expect(report.closed).toBe(0);
    expect(c.updates.filter((u) => u.table === 'refund_requests')).toHaveLength(0);
  });

  test('marks unknown when a pending refund has no provider id', async () => {
    const c = fakeClient({ stuck: [stuckRequest()], refunds: [{ id: 'r1', ledger_id: 'led-1', status: 'pending', provider_refund_id: null }] });
    const report = await reconcileStuckRefundRequests(c as never, { now: NOW });
    expect(report.unknown).toBe(1);
    const update = c.updates.find((u) => u.table === 'refund_requests')!;
    expect(update.payload.execution_status).toBe('unknown');
  });

  test('resets to failed only when no refund row exists at all', async () => {
    const c = fakeClient({ stuck: [stuckRequest()], refunds: [] });
    const report = await reconcileStuckRefundRequests(c as never, { now: NOW });
    expect(report.reset).toBe(1);
    const update = c.updates.find((u) => u.table === 'refund_requests')!;
    expect(update.payload.execution_status).toBe('failed');
  });

  test('resolves the ledger from the order when the request has none', async () => {
    const c = fakeClient({ stuck: [stuckRequest({ ledger_id: null })], refunds: [{ id: 'r1', ledger_id: 'led-1', status: 'completed', provider_refund_id: 'pr-2' }] });
    const report = await reconcileStuckRefundRequests(c as never, { now: NOW });
    expect(report.closed).toBe(1);
  });

  test('a read failure is reported, not swallowed', async () => {
    const c = { from: () => { const b: Record<string, unknown> = {}; b.select = () => b; b.eq = () => b; b.lt = () => b; b.limit = () => b; b.then = (r: (v: unknown) => void) => r({ data: null, error: { message: 'boom' } }); return b; } };
    await expect(reconcileStuckRefundRequests(c as never, { now: NOW })).rejects.toThrow('boom');
  });

  test('the stuck window is 15 minutes', () => {
    expect(STUCK_AFTER_MINUTES).toBe(15);
  });
});
