import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
/**
 * A gateway refund callback can arrive twice, arrive before we saved our own
 * refund id, or arrive for a refund we never started (made in the gateway's
 * dashboard). Each of those must land on exactly one booking row: no second
 * refund, no second deduction, and a replay has to answer "duplicate" instead
 * of writing again.
 *
 * `reconcileRefundEvent` is the function the webhook calls, so the test drives
 * it directly against an in-memory database instead of a copy of its rules.
 */
import { describe, expect, it, beforeEach, afterAll, mock } from 'bun:test';
import * as realRefundStatus from '../refund-status';

type Row = Record<string, unknown>;
const store: Record<string, Row[]> = { refunds: [], financial_ledger: [], subject_students: [] };
let idSeq = 0;
let rpcCalls: Array<{ name: string; args: Row }> = [];
let rpcError: { message: string } | null = null;

// Only the two database-touching helpers are stubbed; everything the other
// tests assert on (resolveRefundStatus, the types) stays the real module, so a
// module mock here cannot change what another test file sees.
mock.module('@/lib/finance/refund-status', () => ({
  ...realRefundStatus,
  syncRefundStatusByRefund: async () => ({ order_ids: [] }),
  syncRefundStatusForPayment: async () => ({ order_ids: [] }),
}));

mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient(({ supabaseServer: { from, rpc } })));

function matches(row: Row, filters: Array<[string, string, unknown]>): boolean {
  return filters.every(([k, op, v]) => {
    const cell = row[k];
    if (op === 'eq') return cell === v;
    if (op === 'neq') return cell !== v;
    if (op === 'in') return (v as unknown[]).includes(cell as never);
    if (op === 'is') return v === null ? cell === null || cell === undefined : cell === v;
    return true;
  });
}

function matchesOr(row: Row, clauses: string[]): boolean {
  if (clauses.length === 0) return true;
  return clauses.every((clause) =>
    clause.split(',').some((part) => {
      const [col, op, ...rest] = part.split('.');
      const value = rest.join('.');
      const cell = row[col];
      if (op === 'eq') return cell === value;
      if (op === 'like') return String(cell ?? '').startsWith(value.replace(/%$/, ''));
      return false;
    })
  );
}

function from(table: string) {
  const state = {
    filters: [] as Array<[string, string, unknown]>,
    ors: [] as string[],
    mode: 'select' as 'select' | 'update' | 'insert',
    values: undefined as Row | undefined,
    limit: undefined as number | undefined,
    single: '' as '' | 'single' | 'maybe',
    wantCount: false,
  };

  const exec = () => {
    const rows = (store[table] ??= []);
    if (state.mode === 'update') {
      for (const row of rows) if (matches(row, state.filters)) Object.assign(row, state.values);
      return { data: null, error: null, count: null };
    }
    if (state.mode === 'insert') {
      const v = state.values ?? {};
      if (v.provider_refund_id && rows.some((r) => r.provider_refund_id === v.provider_refund_id)) {
        return { data: null, error: { code: '23505', message: 'duplicate key value' }, count: null };
      }
      const row = { id: `gen-${++idSeq}`, status: 'pending', ...v };
      rows.push(row);
      return { data: state.single ? row : [row], error: null, count: null };
    }
    let out = rows.filter((r) => matches(r, state.filters) && matchesOr(r, state.ors));
    if (state.limit !== undefined) out = out.slice(0, state.limit);
    return {
      data: state.single ? (out[0] ?? null) : out,
      error: null,
      count: state.wantCount ? out.length : null,
    };
  };

  const api: Record<string, unknown> = {
    select: (_cols?: string, opts?: { count?: string }) => {
      if (opts?.count) state.wantCount = true;
      return api;
    },
    eq: (k: string, v: unknown) => { state.filters.push([k, 'eq', v]); return api; },
    neq: (k: string, v: unknown) => { state.filters.push([k, 'neq', v]); return api; },
    in: (k: string, v: unknown[]) => { state.filters.push([k, 'in', v]); return api; },
    is: (k: string, v: unknown) => { state.filters.push([k, 'is', v]); return api; },
    or: (clause: string) => { state.ors.push(clause); return api; },
    limit: (n: number) => { state.limit = n; return api; },
    maybeSingle: () => { state.single = 'maybe'; return Promise.resolve(exec()); },
    single: () => { state.single = 'single'; return Promise.resolve(exec()); },
    update: (v: Row) => { state.mode = 'update'; state.values = v; return api; },
    insert: (v: Row) => { state.mode = 'insert'; state.values = v; return api; },
    then: (onOk: (x: unknown) => unknown, onErr: (e: unknown) => unknown) => Promise.resolve(exec()).then(onOk, onErr),
  };
  return api;
}

function rpc(name: string, args: Row) {
  rpcCalls.push({ name, args });
  if (rpcError) return Promise.resolve({ data: null, error: rpcError });
  return Promise.resolve({ data: { already: false, fully_refunded: false }, error: null });
}

const { reconcileRefundEvent } = await import('../refunds');

// Put the real modules back for whatever runs after this file.
afterAll(async () => {
  const [realStatus, realSupabase] = await Promise.all([
    import('../refund-status'),
    import('@/lib/supabase-server'),
  ]);
  mock.module('@/lib/finance/refund-status', () => realStatus);
  mock.module('@/lib/supabase-server', () => realSupabase);
});

const parentTxn = '99887766';       // the student's original Paymob transaction
const refundTxn = 'refund-txn-1';   // the refund's own Paymob transaction

function seedLedger(over: Row = {}) {
  store.financial_ledger.push({
    id: 'led-1', status: 'paid', payment_id: 'pay-1', order_id: 'ord-1', student_id: 'stu-1',
    subject_id: 'sub-1', teacher_id: 'tea-1', gateway_id: 'gw-1', currency: 'EGP',
    gross_amount: 400, teacher_share: 304.4, gateway_fee: 14, provider_payment_id: parentTxn,
    ...over,
  });
}

beforeEach(() => {
  store.refunds.length = 0;
  store.financial_ledger.length = 0;
  store.subject_students.length = 0;
  rpcCalls = [];
  rpcError = null;
});

describe('a refund callback that arrives twice', () => {
  it('books one refund, then answers duplicate on the replay', async () => {
    seedLedger();
    const first = await reconcileRefundEvent({
      refundTxnId: refundTxn, parentTxnId: parentTxn, succeeded: true, amountCents: 40000,
    });
    expect(first.outcome).toBe('recorded_external');
    expect(store.refunds.length).toBe(1);
    expect(rpcCalls.length).toBe(1);
    expect(rpcCalls[0].name).toBe('finalize_refund');

    const replay = await reconcileRefundEvent({
      refundTxnId: refundTxn, parentTxnId: parentTxn, succeeded: true, amountCents: 40000,
    });
    expect(replay.outcome).toBe('duplicate');
    expect(replay.refund_id).toBe(first.refund_id as string);
    // Nothing was booked, finalised or deducted a second time.
    expect(store.refunds.length).toBe(1);
    expect(rpcCalls.length).toBe(1);
  });

  it('confirms our own refund when the callback beats the API response, once', async () => {
    store.refunds.push({
      id: 'ref-ours', provider_transaction_id: parentTxn, status: 'pending',
      provider_refund_id: null, webhook_confirmed_at: null, amount: 400,
    });
    const first = await reconcileRefundEvent({
      refundTxnId: refundTxn, parentTxnId: parentTxn, succeeded: true, amountCents: 40000,
    });
    expect(first.outcome).toBe('matched_pending');
    expect(first.refund_id).toBe('ref-ours');
    expect(store.refunds[0].provider_refund_id).toBe(refundTxn);
    expect(store.refunds[0].webhook_confirmed_at).toBeTruthy();

    const replay = await reconcileRefundEvent({
      refundTxnId: refundTxn, parentTxnId: parentTxn, succeeded: true, amountCents: 40000,
    });
    expect(replay.outcome).toBe('duplicate');
    expect(store.refunds.length).toBe(1);
  });
});

describe('a refund callback that cannot be booked safely', () => {
  it('ignores a failed or zero-amount callback', async () => {
    seedLedger();
    expect((await reconcileRefundEvent({ refundTxnId: refundTxn, parentTxnId: parentTxn, succeeded: false, amountCents: 40000 })).outcome).toBe('ignored');
    expect((await reconcileRefundEvent({ refundTxnId: refundTxn, parentTxnId: parentTxn, succeeded: true, amountCents: 0 })).outcome).toBe('ignored');
    expect((await reconcileRefundEvent({ refundTxnId: undefined, parentTxnId: parentTxn, succeeded: true, amountCents: 40000 })).outcome).toBe('ignored');
    expect(store.refunds.length).toBe(0);
    expect(rpcCalls.length).toBe(0);
  });

  it('refuses a refund larger than what is left on the sale', async () => {
    seedLedger();
    store.refunds.push({ id: 'ref-done', ledger_id: 'led-1', status: 'completed', amount: 300 });
    const out = await reconcileRefundEvent({
      refundTxnId: refundTxn, parentTxnId: parentTxn, succeeded: true, amountCents: 20000,
    });
    expect(out.outcome).toBe('needs_review');
    expect(store.refunds.length).toBe(1);
    expect(rpcCalls.length).toBe(0);
  });

  it('asks for review when the transaction maps to more than one sale', async () => {
    seedLedger();
    seedLedger({ id: 'led-2', provider_payment_id: `${parentTxn}:ord-2` });
    const out = await reconcileRefundEvent({
      refundTxnId: refundTxn, parentTxnId: parentTxn, succeeded: true, amountCents: 40000,
    });
    expect(out.outcome).toBe('needs_review');
    expect(store.refunds.length).toBe(0);
  });

  it('leaves a failed booking marked failed instead of half-booked', async () => {
    seedLedger();
    rpcError = { message: 'boom' };
    const out = await reconcileRefundEvent({
      refundTxnId: refundTxn, parentTxnId: parentTxn, succeeded: true, amountCents: 40000,
    });
    expect(out.outcome).toBe('needs_review');
    expect(store.refunds.length).toBe(1);
    expect(store.refunds[0].status).toBe('failed');
    expect(store.refunds[0].error_message).toBeTruthy();
  });
});
