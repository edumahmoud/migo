/**
 * The gateway's record of a period against our books. Every case here is one
 * that would otherwise be found by a teacher asking why his money is short.
 */
import { describe, expect, it } from 'bun:test';
import { reconcile, parseGatewayCsv, transactionHead, gatewayStatus, type GatewayTxn } from '../paymob-reconcile';

const sale = (over: Partial<GatewayTxn> = {}): GatewayTxn => ({
  id: 'tx-1', kind: 'sale', amount: 300, success: true, pending: false, createdAt: '2026-12-02T10:00:00Z', ...over,
});
const refundTxn = (over: Partial<GatewayTxn> = {}): GatewayTxn => ({
  id: 'rf-1', kind: 'refund', parentId: 'tx-1', amount: 300, success: true, pending: false, createdAt: '2026-12-06T10:00:00Z', ...over,
});
const ledgerRow = (over: Record<string, unknown> = {}) => ({
  providerPaymentId: 'tx-1', amount: 300, status: 'paid', createdAt: '2026-12-02T10:00:00Z', ...over,
});

describe('transactionHead', () => {
  it('reads the transaction id out of "<txId>:<orderUuid>"', () => {
    expect(transactionHead('778899:3f1a')).toBe('778899');
    expect(transactionHead('778899')).toBe('778899');
    expect(transactionHead('')).toBeNull();
  });
});

describe('gatewayStatus', () => {
  it('translates the gateway flags into our words', () => {
    expect(gatewayStatus(sale())).toBe('paid');
    expect(gatewayStatus(sale({ pending: true }))).toBe('pending');
    expect(gatewayStatus(sale({ success: false }))).toBe('failed');
    expect(gatewayStatus(sale({ refunded: true }))).toBe('refunded');
    expect(gatewayStatus(sale({ voided: true }))).toBe('reversed');
  });
});

describe('reconcile', () => {
  it('a clean period has no differences', () => {
    const out = reconcile({ gateway: [sale()], ledger: [ledgerRow()], refunds: [] });
    expect(out.diffs).toEqual([]);
    expect(out.summary.matchedSales).toBe(1);
  });

  it('treats a settled ledger row as paid', () => {
    const out = reconcile({ gateway: [sale()], ledger: [ledgerRow({ status: 'settled' })], refunds: [] });
    expect(out.diffs).toEqual([]);
  });

  it('reports a gateway payment we never booked', () => {
    const out = reconcile({ gateway: [sale({ id: 'tx-9' })], ledger: [], refunds: [] });
    expect(out.diffs.length).toBe(1);
    expect(out.diffs[0].kind).toBe('missing_in_db');
    expect(out.diffs[0].txnId).toBe('tx-9');
  });

  it('reports a booked payment the gateway does not have in the period', () => {
    const out = reconcile({ gateway: [], ledger: [ledgerRow({ providerPaymentId: 'tx-77' })], refunds: [] });
    expect(out.diffs[0].kind).toBe('missing_in_gateway');
    expect(out.diffs[0].txnId).toBe('tx-77');
  });

  it('reports an amount that does not match', () => {
    const out = reconcile({ gateway: [sale({ amount: 350 })], ledger: [ledgerRow({ amount: 300 })], refunds: [] });
    const kinds = out.diffs.map((d) => d.kind);
    expect(kinds).toContain('amount_mismatch');
    expect(out.diffs[0].gateway?.amount).toBe(350);
    expect(out.diffs[0].db?.amount).toBe(300);
  });

  it('reports a refund at the gateway that our ledger still calls paid', () => {
    const out = reconcile({
      gateway: [sale({ refunded: true }), refundTxn()],
      ledger: [ledgerRow({ status: 'paid' })],
      refunds: [{ providerRefundId: 'rf-1', parentTxnId: 'tx-1', amount: 300, status: 'completed', createdAt: '2026-12-06T10:00:00Z' }],
    });
    const kinds = out.diffs.map((d) => d.kind);
    expect(kinds).toContain('status_mismatch');
    expect(out.summary.matchedRefunds).toBe(1);
  });

  it('ignores rounding, flags real money', () => {
    const ok = reconcile({ gateway: [sale({ amount: 300.004 })], ledger: [ledgerRow({ amount: 300 })], refunds: [] });
    expect(ok.diffs).toEqual([]);
    const off = reconcile({ gateway: [sale({ amount: 300.5 })], ledger: [ledgerRow({ amount: 300 })], refunds: [] });
    expect(off.diffs.map((d) => d.kind)).toContain('amount_mismatch');
  });

  it('counts a manual refund instead of calling it missing', () => {
    const out = reconcile({
      gateway: [],
      ledger: [],
      refunds: [{ providerRefundId: null, parentTxnId: null, amount: 100, status: 'completed', mode: 'manual', createdAt: '' }],
    });
    expect(out.diffs).toEqual([]);
    expect(out.summary.manualRefunds).toBe(1);
  });

  it('reports a gateway refund we never booked', () => {
    const out = reconcile({ gateway: [refundTxn({ id: 'rf-9' })], ledger: [ledgerRow()], refunds: [] });
    expect(out.diffs.some((d) => d.kind === 'missing_in_db' && d.txnId === 'rf-9')).toBe(true);
  });

  it('summarises both sides so the totals can be compared at a glance', () => {
    const out = reconcile({
      gateway: [sale({ id: 'a', amount: 300 }), sale({ id: 'b', amount: 200 }), refundTxn({ id: 'rf', amount: 100 })],
      ledger: [ledgerRow({ providerPaymentId: 'a', amount: 300 }), ledgerRow({ providerPaymentId: 'b', amount: 200 })],
      refunds: [{ providerRefundId: 'rf', parentTxnId: 'a', amount: 100, status: 'completed', createdAt: '' }],
    });
    expect(out.summary.gatewayGross).toBe(500);
    expect(out.summary.ledgerGross).toBe(500);
    expect(out.summary.gatewayRefunded).toBe(100);
    expect(out.summary.ledgerRefunded).toBe(100);
    expect(out.diffs).toEqual([]);
  });
});

describe('parseGatewayCsv', () => {
  it('reads the dashboard export and normalises the columns', () => {
    const csv = [
      'Transaction ID,Order ID,Amount,Status,Created At,Type',
      '778899,ord-1,300,success,2026-12-02 10:00:00,sale',
      '778900,ord-1,120,failed,2026-12-02 10:05:00,sale',
      '778950,ord-1,300,success,2026-12-06 10:00:00,refund',
    ].join('\n');
    const rows = parseGatewayCsv(csv);
    expect(rows.length).toBe(3);
    expect(rows[0]).toMatchObject({ id: '778899', amount: 300, success: true, kind: 'sale' });
    expect(rows[1].success).toBe(false);
    expect(rows[2].kind).toBe('refund');
  });

  it('converts an amount_cents column to pounds', () => {
    const rows = parseGatewayCsv('id,amount_cents,success\n1,30000,true');
    expect(rows[0].amount).toBe(300);
  });

  it('honours quoted values and skips blank lines', () => {
    const rows = parseGatewayCsv('id,amount,success,created_at\n"1","300","success","2026-12-02"\n\n');
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ id: '1', amount: 300, success: true });
  });

  it('refuses a file without a transaction id column', () => {
    expect(() => parseGatewayCsv('amount,status\n300,success')).toThrow();
  });
});
