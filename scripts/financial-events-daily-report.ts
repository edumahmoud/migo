#!/usr/bin/env bun
/**
 * Daily reconciliation report for the financial events log.
 *
 * READ ONLY. It calls `financial_events_shadow_read(from, to)` (v249) and prints the
 * comparison between the append-only events log and today's book: every figure the
 * dashboard shows, plus every entity (teacher, student, order, payment, refund, payout,
 * debit, day). It writes nothing, anywhere.
 *
 * Usage:
 *   bun scripts/financial-events-daily-report.ts                       (yesterday, Cairo)
 *   bun scripts/financial-events-daily-report.ts --from 2026-12-01 --to 2026-12-31
 *   bun scripts/financial-events-daily-report.ts --days 7
 *   bun scripts/financial-events-daily-report.ts --json
 *
 * Environment:
 *   NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 *
 * Exit codes: 0 = zero difference on every entity, 1 = differences found, 2 = the run could not complete.
 *
 * Why the comparison runs in SQL: the book side is classified by the
 * `financial_ledger_classified` view, which mirrors classifyRow() in
 * lib/finance/statement.ts row for row. The TypeScript twin of the same mapping
 * (lib/finance/financial-events.ts) is unit-tested against `summarize()` on the
 * December fixture, so the two directions are pinned to the same numbers.
 */
type Diff = {
  entity_kind: string;
  entity_id: string;
  metric: string;
  events_cents: number;
  ledger_cents: number;
  diff_cents: number;
};

type Flags = { from?: string; to?: string; days: number; json: boolean };

function parseArgs(argv: string[]): Flags {
  const flags: Flags = { days: 1, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--from') flags.from = argv[++i];
    else if (arg === '--to') flags.to = argv[++i];
    else if (arg === '--days') flags.days = Number(argv[++i]);
    else if (arg === '--json') flags.json = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('bun scripts/financial-events-daily-report.ts [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--days N] [--json]');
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

async function rpc<T>(fn: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${SUPABASE_URL()}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY(),
      Authorization: `Bearer ${SERVICE_KEY()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${fn} → ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Cairo calendar day, so "yesterday" means the user's yesterday. */
function cairoDay(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

const egp = (cents: number): string => (cents / 100).toLocaleString('en-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const METRIC_LABEL: Record<string, string> = {
  gross: 'المحصّل',
  refunds: 'المرتجعات',
  fees: 'رسوم البوابة',
  refund_fees: 'رسوم على مرتجعات',
  teachers: 'حصص المعلمين',
  platform_gross: 'إجمالي دخل المنصة',
  expenses: 'مصروفات المنصة',
  net_profit: 'صافي الربح',
  teacher_share_net: 'صافي حصة المعلم',
  teacher_share_refunded: 'حصة المعلم في المرتجعات',
  payouts_paid: 'تحويلات مدفوعة',
  debits_opened: 'مديونيات مفتوحة',
  debits_settled: 'مديونيات مسددة',
  amount: 'المبلغ',
  fee: 'الرسوم',
  teacher_share: 'حصة المعلم',
  platform_share: 'حصة المنصة',
  platform: 'حصة المنصة',
  opened: 'مفتوحة',
  settled: 'مسددة',
};

const ENTITY_LABEL: Record<string, string> = {
  total: 'الإجمالي',
  teacher: 'معلم',
  student: 'طالب',
  order: 'طلب',
  payment: 'عملية',
  refund: 'مرتجع',
  payout: 'تحويل',
  debit: 'مديونية',
  day: 'يوم',
};

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  const to = flags.to ?? cairoDay(-1);
  const from = flags.from ?? (flags.to ? flags.to : cairoDay(-Math.max(1, flags.days)));

  const rows = await rpc<Diff[]>('financial_events_shadow_read', { p_from: from, p_to: to });
  const diffs = rows.filter((r) => Number(r.diff_cents) !== 0);
  const totals = rows.filter((r) => r.entity_kind === 'total');

  if (flags.json) {
    console.log(JSON.stringify({ from, to, checked: rows.length, diffs, totals }, null, 2));
    process.exit(diffs.length === 0 ? 0 : 1);
  }

  console.log(`تقرير مطابقة سجل الأحداث المالية — من ${from} إلى ${to} (قراءة فقط)`);
  console.log('');
  console.log('الأرقام كما يراها الدفتر الحالي، وبجانبها ما يعطيه سجل الأحداث:');
  for (const t of totals) {
    console.log(
      `  ${(METRIC_LABEL[t.metric] ?? t.metric).padEnd(24)} الدفتر ${egp(Number(t.ledger_cents)).padStart(14)}` +
      `   السجل ${egp(Number(t.events_cents)).padStart(14)}` +
      `   الفرق ${egp(Number(t.diff_cents)).padStart(12)}`
    );
  }
  console.log('');

  const counted = rows.filter((r) => r.entity_kind !== 'total');
  if (diffs.length === 0) {
    console.log(`صفر فرق: ${counted.length} مقارنة على مستوى كل كيان (معلم، طالب، طلب، عملية، مرتجع، تحويل، مديونية، يوم).`);
    process.exit(0);
  }

  console.log(`فيه ${diffs.length} فرق من ${counted.length} مقارنة:`);
  for (const d of diffs.slice(0, 100)) {
    console.log(
      `  ${ENTITY_LABEL[d.entity_kind] ?? d.entity_kind} ${d.entity_id} — ${METRIC_LABEL[d.metric] ?? d.metric}:` +
      ` السجل ${egp(Number(d.events_cents))} / الدفتر ${egp(Number(d.ledger_cents))} (فرق ${egp(Number(d.diff_cents))})`
    );
  }
  if (diffs.length > 100) console.log(`  … و${diffs.length - 100} فرق آخر. استخدم --json للقائمة الكاملة.`);
  process.exit(1);
}

main().catch((err) => {
  console.error(`تعذّر إكمال التقرير: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
});
