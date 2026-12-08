/**
 * Compare what the payment gateway says happened with what our ledger recorded.
 *
 * Read-only by construction: this module takes two lists and returns the
 * differences. It never calls the gateway, never writes to the database and
 * never starts a refund — the script that feeds it only issues GET requests.
 *
 * Two things are compared:
 *   - sales: a successful gateway transaction against its `financial_ledger` row
 *     (matched on the Paymob transaction id, which the ledger stores as
 *     `provider_payment_id`, sometimes as `<txId>:<orderUuid>` for one checkout
 *     that paid several courses);
 *   - refunds: a refund transaction against its `refunds` row (matched on
 *     `provider_refund_id`).
 *
 * Manual refunds (`refunds.mode = 'manual'`) have no gateway transaction, so
 * they are counted separately instead of reported as missing.
 */

export type GatewayKind = 'sale' | 'refund';

export interface GatewayTxn {
  /** The gateway's own transaction id. */
  id: string;
  kind: GatewayKind;
  /** For a refund: the transaction it reverses. */
  parentId?: string | null;
  /** Money in the sale currency, not cents. */
  amount: number;
  success: boolean;
  pending: boolean;
  refunded?: boolean;
  voided?: boolean;
  createdAt: string;
}

export interface LedgerTxn {
  providerPaymentId: string | null;
  amount: number;
  status: string;
  createdAt: string;
}

export interface RefundTxn {
  providerRefundId: string | null;
  parentTxnId: string | null;
  amount: number;
  status: string;
  mode?: string | null;
  createdAt: string;
}

export type DiffKind =
  | 'missing_in_db'        // the gateway has it, we do not
  | 'missing_in_gateway'   // we booked it, the gateway has no such transaction
  | 'amount_mismatch'
  | 'status_mismatch';

export interface Diff {
  kind: DiffKind;
  txnId: string;
  /** What the gateway says, when it has the transaction. */
  gateway?: { amount: number; status: string; createdAt: string };
  /** What our books say, when they have it. */
  db?: { amount: number; status: string; createdAt: string };
  note: string;
}

export interface ReconcileSummary {
  gatewaySales: number;
  gatewayRefunds: number;
  ledgerRows: number;
  refundRows: number;
  matchedSales: number;
  matchedRefunds: number;
  manualRefunds: number;
  /** Gateway gross for the period, from its own transactions. */
  gatewayGross: number;
  /** The same money as the ledger recorded it. */
  ledgerGross: number;
  gatewayRefunded: number;
  ledgerRefunded: number;
}

export interface ReconcileResult {
  diffs: Diff[];
  summary: ReconcileSummary;
}

const money = (n: number): number => Math.round(Number(n ?? 0) * 100) / 100;

/** The ledger stores `<txId>` or `<txId>:<orderUuid>`; compare on the head. */
export function transactionHead(providerPaymentId: string | null | undefined): string | null {
  const raw = (providerPaymentId ?? '').trim();
  if (!raw) return null;
  return raw.split(':')[0] || null;
}

/** What the gateway's flags say the transaction became, in our status words. */
export function gatewayStatus(t: GatewayTxn): string {
  if (t.kind === 'refund') return t.success ? 'completed' : 'failed';
  if (t.voided) return 'reversed';
  if (t.pending) return 'pending';
  if (!t.success) return 'failed';
  return t.refunded ? 'refunded' : 'paid';
}

/** `settled` is our own bookkeeping for money that did arrive: the same as `paid`. */
const sameState = (gateway: string, db: string): boolean => {
  if (gateway === db) return true;
  const paidLike = new Set(['paid', 'settled']);
  if (paidLike.has(gateway) && paidLike.has(db)) return true;
  if (gateway === 'completed' && (db === 'completed' || db === 'pending')) return true;
  return false;
};

export function reconcile(input: {
  gateway: GatewayTxn[];
  ledger: LedgerTxn[];
  refunds: RefundTxn[];
  /** Differences smaller than this are rounding, not a finding. */
  tolerance?: number;
}): ReconcileResult {
  const tolerance = input.tolerance ?? 0.01;
  const diffs: Diff[] = [];

  const sales = input.gateway.filter((t) => t.kind === 'sale');
  const gatewayRefundTxns = input.gateway.filter((t) => t.kind === 'refund');

  // ── Sales ──
  const ledgerByTxn = new Map<string, LedgerTxn>();
  for (const row of input.ledger) {
    const head = transactionHead(row.providerPaymentId);
    if (head) ledgerByTxn.set(head, row);
  }
  let matchedSales = 0;
  const seen = new Set<string>();
  for (const t of sales) {
    seen.add(t.id);
    const row = ledgerByTxn.get(t.id);
    const status = gatewayStatus(t);
    if (!row) {
      diffs.push({
        kind: 'missing_in_db', txnId: t.id,
        gateway: { amount: money(t.amount), status, createdAt: t.createdAt },
        note: 'الحركة موجودة عند البوابة ولا يوجد لها سجل في الدفتر',
      });
      continue;
    }
    matchedSales += 1;
    if (Math.abs(money(row.amount) - money(t.amount)) > tolerance) {
      diffs.push({
        kind: 'amount_mismatch', txnId: t.id,
        gateway: { amount: money(t.amount), status, createdAt: t.createdAt },
        db: { amount: money(row.amount), status: row.status, createdAt: row.createdAt },
        note: 'المبلغ عند البوابة لا يساوي المبلغ المسجل',
      });
    }
    if (!sameState(status, row.status)) {
      diffs.push({
        kind: 'status_mismatch', txnId: t.id,
        gateway: { amount: money(t.amount), status, createdAt: t.createdAt },
        db: { amount: money(row.amount), status: row.status, createdAt: row.createdAt },
        note: 'حالة الحركة عند البوابة لا تطابق حالتها في الدفتر',
      });
    }
  }
  for (const row of input.ledger) {
    const head = transactionHead(row.providerPaymentId);
    if (head && !seen.has(head)) {
      diffs.push({
        kind: 'missing_in_gateway', txnId: head,
        db: { amount: money(row.amount), status: row.status, createdAt: row.createdAt },
        note: 'الحركة مسجلة في الدفتر ولا توجد عند البوابة في هذه الفترة',
      });
    }
  }

  // ── Refunds ──
  const refundsByGatewayId = new Map<string, RefundTxn>();
  let manualRefunds = 0;
  for (const r of input.refunds) {
    if (r.mode === 'manual') { manualRefunds += 1; continue; }
    if (r.providerRefundId) refundsByGatewayId.set(r.providerRefundId, r);
  }
  let matchedRefunds = 0;
  const seenRefunds = new Set<string>();
  for (const t of gatewayRefundTxns) {
    seenRefunds.add(t.id);
    const row = refundsByGatewayId.get(t.id);
    const status = gatewayStatus(t);
    if (!row) {
      diffs.push({
        kind: 'missing_in_db', txnId: t.id,
        gateway: { amount: money(t.amount), status, createdAt: t.createdAt },
        note: 'استرداد عند البوابة بلا سجل في جدول المرتجعات',
      });
      continue;
    }
    matchedRefunds += 1;
    if (Math.abs(money(row.amount) - money(t.amount)) > tolerance) {
      diffs.push({
        kind: 'amount_mismatch', txnId: t.id,
        gateway: { amount: money(t.amount), status, createdAt: t.createdAt },
        db: { amount: money(row.amount), status: row.status, createdAt: row.createdAt },
        note: 'مبلغ الاسترداد عند البوابة لا يساوي المسجل',
      });
    }
    if (!sameState(status, row.status)) {
      diffs.push({
        kind: 'status_mismatch', txnId: t.id,
        gateway: { amount: money(t.amount), status, createdAt: t.createdAt },
        db: { amount: money(row.amount), status: row.status, createdAt: row.createdAt },
        note: 'حالة الاسترداد عند البوابة لا تطابق حالته في جدول المرتجعات',
      });
    }
  }
  for (const r of input.refunds) {
    if (r.mode === 'manual') continue;
    if (r.providerRefundId && !seenRefunds.has(r.providerRefundId)) {
      diffs.push({
        kind: 'missing_in_gateway', txnId: r.providerRefundId,
        db: { amount: money(r.amount), status: r.status, createdAt: r.createdAt },
        note: 'استرداد مسجل عندنا ولا يوجد عند البوابة في هذه الفترة',
      });
    }
  }

  return {
    diffs,
    summary: {
      gatewaySales: sales.length,
      gatewayRefunds: gatewayRefundTxns.length,
      ledgerRows: input.ledger.length,
      refundRows: input.refunds.length,
      matchedSales,
      matchedRefunds,
      manualRefunds,
      gatewayGross: money(sales.filter((t) => gatewayStatus(t) !== 'failed').reduce((a, t) => a + money(t.amount), 0)),
      ledgerGross: money(input.ledger.reduce((a, r) => a + money(r.amount), 0)),
      gatewayRefunded: money(gatewayRefundTxns.filter((t) => t.success).reduce((a, t) => a + money(t.amount), 0)),
      ledgerRefunded: money(input.refunds.filter((r) => r.status === 'completed').reduce((a, r) => a + money(r.amount), 0)),
    },
  };
}

// ─── Manual export (the fallback when the API is not available) ───

/** Split one CSV line, honouring double quotes. */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

const HEADER_ALIASES: Record<string, string[]> = {
  id: ['id', 'transaction id', 'transaction_id', 'txn id', 'رقم العملية'],
  parentId: ['parent_transaction_id', 'parent transaction id', 'parent id', 'original transaction id'],
  amount: ['amount', 'amount_cents', 'amount egp', 'المبلغ'],
  success: ['success', 'status', 'state', 'الحالة'],
  refunded: ['is_refunded', 'refunded'],
  pending: ['pending', 'is_pending'],
  createdAt: ['created_at', 'created at', 'date', 'datetime', 'التاريخ'],
  kind: ['type', 'transaction_type', 'kind'],
};

/**
 * Read a transactions export (the CSV the gateway dashboard downloads) into the
 * same shape the API produces, so both routes go through one comparison.
 * Header names are matched loosely: the export's wording changes between
 * dashboard versions, the columns do not.
 */
export function parseGatewayCsv(text: string): GatewayTxn[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = splitCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  const col = (key: string): number => {
    const aliases = HEADER_ALIASES[key] ?? [key];
    return header.findIndex((h) => aliases.includes(h));
  };
  const iId = col('id');
  if (iId < 0) throw new Error('CSV needs a transaction id column (id / transaction_id)');
  const iAmount = col('amount');
  const iSuccess = col('success');
  const iParent = col('parentId');
  const iRefunded = col('refunded');
  const iPending = col('pending');
  const iCreated = col('createdAt');
  const iKind = col('kind');

  const truthy = (v: string | undefined): boolean => {
    const s = (v ?? '').trim().toLowerCase();
    return ['1', 'true', 'yes', 'success', 'successful', 'paid', 'completed', 'ناجحة', 'مدفوع'].includes(s);
  };

  const rows: GatewayTxn[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const id = (cells[iId] ?? '').trim();
    if (!id) continue;
    const rawAmount = (cells[iAmount] ?? '0').replace(/[^\d.-]/g, '');
    const amount = iAmount >= 0 && header[iAmount] === 'amount_cents' ? Number(rawAmount) / 100 : Number(rawAmount);
    const parentId = iParent >= 0 ? (cells[iParent] ?? '').trim() || null : null;
    const kindCell = iKind >= 0 ? (cells[iKind] ?? '').toLowerCase() : '';
    const kind: GatewayKind = parentId || kindCell.includes('refund') || kindCell.includes('استرداد') ? 'refund' : 'sale';
    rows.push({
      id,
      kind,
      parentId,
      amount: money(amount),
      success: iSuccess >= 0 ? truthy(cells[iSuccess]) : true,
      pending: iPending >= 0 ? truthy(cells[iPending]) : false,
      refunded: iRefunded >= 0 ? truthy(cells[iRefunded]) : false,
      createdAt: iCreated >= 0 ? (cells[iCreated] ?? '').trim() : '',
    });
  }
  return rows;
}
