#!/usr/bin/env bun
/**
 * Compare a Paymob statement export with our own ledger.
 *
 * READ ONLY. It issues GET requests and one INSERT into `paymob_statement_imports`
 * (the record that this file was imported). It never writes to the ledger, never
 * starts a refund and never touches a payment.
 *
 * Why a CSV and not the API: the transaction-inquiry API needs the account's
 * legacy API key, and the money that matters is what the gateway settled, which
 * the dashboard exports as a file. The export is also the artifact an auditor
 * can keep. `docs/paymob-reconciliation.md` has the export steps.
 *
 * Usage:
 *   bun scripts/paymob-reconcile.ts --csv ~/Downloads/paymob-2026-12.csv
 *   bun scripts/paymob-reconcile.ts --csv file.csv --from 2026-12-01 --to 2027-01-01
 *   bun scripts/paymob-reconcile.ts --csv file.csv --json
 *   bun scripts/paymob-reconcile.ts --csv file.csv --force   (re-import a file already recorded)
 *
 * Environment:
 *   NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 *
 * Exit codes: 0 = no differences (or the file was already imported),
 *             1 = differences found, 2 = the run could not complete.
 */
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { basename } from 'path';
import { parseGatewayCsv, reconcile, type LedgerTxn, type RefundTxn } from '../src/lib/finance/paymob-reconcile';

type Flags = { csv?: string; from?: string; to?: string; json: boolean; force: boolean };

function parseArgs(argv: string[]): Flags {
  const flags: Flags = { json: false, force: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--csv') flags.csv = argv[++i];
    else if (arg === '--from') flags.from = argv[++i];
    else if (arg === '--to') flags.to = argv[++i];
    else if (arg === '--json') flags.json = true;
    else if (arg === '--force') flags.force = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('bun scripts/paymob-reconcile.ts --csv <export.csv> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--json] [--force]');
      process.exit(0);
    } else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return flags;
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`missing environment variable: ${name}`);
    process.exit(2);
  }
  return value;
}

const SUPABASE_URL = () => env('NEXT_PUBLIC_SUPABASE_URL').replace(/\/$/, '');
const SERVICE_KEY = () => env('SUPABASE_SERVICE_ROLE_KEY');

async function rest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${SUPABASE_URL()}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY(),
      Authorization: `Bearer ${SERVICE_KEY()}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    throw new Error(`Supabase ${path} → ${res.status} ${await res.text()}`);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

/** Page a PostgREST query so a busy month is never cut at the row cap. */
async function pageAll<T>(path: string, pageSize = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 500_000; from += pageSize) {
    const page = await rest<T[]>(path, { headers: { Range: `${from}-${from + pageSize - 1}` } });
    out.push(...page);
    if (page.length < pageSize) break;
  }
  return out;
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (!flags.csv) {
    console.error('--csv is required (the transactions export from the Paymob dashboard)');
    process.exit(2);
  }

  const raw = readFileSync(flags.csv, 'utf8');
  const sha256 = createHash('sha256').update(raw, 'utf8').digest('hex');
  const filename = basename(flags.csv);

  const existing = await rest<Array<{ imported_at: string; imported_by: string | null }>>(
    `paymob_statement_imports?sha256=eq.${sha256}&select=imported_at,imported_by`,
  );
  if (existing.length > 0 && !flags.force) {
    const at = existing[0].imported_at;
    console.log(`هذا الملف مستورد بالفعل في ${at}${existing[0].imported_by ? ` بواسطة ${existing[0].imported_by}` : ''}.`);
    console.log('لم يُقارن شيء. استخدم --force فقط إذا كنت متأكداً أنك تريد إعادة الاستيراد.');
    process.exit(0);
  }

  const gateway = parseGatewayCsv(raw);
  if (gateway.length === 0) {
    console.error('الملف لا يحتوي على أي حركة.');
    process.exit(2);
  }

  const dates = gateway.map((t) => t.createdAt).filter(Boolean).sort();
  const from = flags.from ?? (dates[0] ? dates[0].slice(0, 10) : null);
  const to = flags.to ?? (dates[dates.length - 1] ? dates[dates.length - 1].slice(0, 10) : null);
  if (!from || !to) {
    console.error('تعذّر تحديد الفترة من الملف. مرّر --from و--to.');
    process.exit(2);
  }
  const toExclusive = new Date(new Date(`${to}T00:00:00Z`).getTime() + 24 * 3600 * 1000).toISOString().slice(0, 10);

  const ledgerRows = await pageAll<{ provider_payment_id: string | null; gross_amount: number | string; status: string; created_at: string }>(
    `financial_ledger?created_at=gte.${from}&created_at=lt.${toExclusive}&select=provider_payment_id,gross_amount,status,created_at&order=created_at.asc`,
  );
  const refundRows = await pageAll<{ provider_refund_id: string | null; provider_transaction_id: string | null; amount: number | string; status: string; mode: string | null; created_at: string }>(
    `refunds?created_at=gte.${from}&created_at=lt.${toExclusive}&select=provider_refund_id,provider_transaction_id,amount,status,mode,created_at&order=created_at.asc`,
  );

  const ledger: LedgerTxn[] = ledgerRows.map((r) => ({
    providerPaymentId: r.provider_payment_id,
    amount: Number(r.gross_amount),
    status: r.status,
    createdAt: r.created_at,
  }));
  const refunds: RefundTxn[] = refundRows.map((r) => ({
    providerRefundId: r.provider_refund_id,
    parentTxnId: r.provider_transaction_id,
    amount: Number(r.amount),
    status: r.status,
    mode: r.mode,
    createdAt: r.created_at,
  }));

  const result = reconcile({ gateway, ledger, refunds });

  await rest('paymob_statement_imports', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      filename,
      sha256,
      period_from: from,
      period_to: to,
      rows: gateway.length,
      gross: result.summary.gatewayGross,
      refunded: result.summary.gatewayRefunded,
      diffs: result.diffs.length,
      imported_by: process.env.USER ?? 'script',
    }),
  });

  if (flags.json) {
    console.log(JSON.stringify({ filename, sha256, period: { from, to }, ...result }, null, 2));
  } else {
    const s = result.summary;
    console.log(`\nمطابقة ${filename} (${from} → ${to})`);
    console.log(`بصمة الملف: ${sha256}`);
    console.log(`عند البوابة: ${s.gatewaySales} عملية بيع بإجمالي ${s.gatewayGross}، و${s.gatewayRefunds} استرداد بإجمالي ${s.gatewayRefunded}`);
    console.log(`عندنا: ${s.ledgerRows} صف بإجمالي ${s.ledgerGross}، و${s.refundRows} استرداد بإجمالي ${s.ledgerRefunded} (منها ${s.manualRefunds} يدوي)`);
    console.log(`تمت مطابقة ${s.matchedSales} بيع و${s.matchedRefunds} استرداد.`);
    if (result.diffs.length === 0) {
      console.log('\nلا فروق.');
    } else {
      console.log(`\nفروق: ${result.diffs.length}`);
      for (const d of result.diffs) {
        console.log(`- [${d.kind}] ${d.txnId} — ${d.note}`);
        if (d.gateway) console.log(`    البوابة: ${d.gateway.amount} / ${d.gateway.status} / ${d.gateway.createdAt}`);
        if (d.db) console.log(`    الدفتر: ${d.db.amount} / ${d.db.status} / ${d.db.createdAt}`);
      }
    }
  }

  process.exit(result.diffs.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('فشل التشغيل:', err instanceof Error ? err.message : err);
  process.exit(2);
});
