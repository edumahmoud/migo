import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const db = await new PGlite();
const q = async (sql, params) => (await db.query(sql, params)).rows;

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table public.users (id uuid primary key);
`);

for (const file of ['/tmp/migo-clone/supabase/migrations/v324_coins.sql', '/tmp/migo-clone/supabase/migrations/v325_coin_reservations.sql', '/tmp/migo-clone/supabase/migrations/v326_coins_provider_and_sweeper.sql']) {
  await db.exec(readFileSync(file, 'utf8'));
}
console.log('migrations applied');

const user = '11111111-1111-1111-1111-111111111111';
await q(`insert into public.users (id) values ($1)`, [user]);
await q(`insert into public.coin_accounts (user_id, balance) values ($1, 0)`, [user]);

// a paid order, then credit it twice
const order = (await q(`insert into public.coin_orders (user_id, coins, price_egp, provider, provider_order_ref, status)
  values ($1, 1000, 100, 'sandbox', 'coin_a', 'pending') returning id`, [user]))[0].id;
const c1 = (await q(`select public.coin_credit_from_payment($1, 'txn_1') as r`, [order]))[0].r;
const c2 = (await q(`select public.coin_credit_from_payment($1, 'txn_1') as r`, [order]))[0].r;
console.log('credit first :', JSON.stringify(c1));
console.log('credit repeat:', JSON.stringify(c2));

// hold -> settle -> settle again
const h1 = (await q(`select public.coin_reserve($1, 40, 'summary:one') as r`, [user]))[0].r;
const s1 = (await q(`select public.coin_settle('summary:one') as r`))[0].r;
const s2 = (await q(`select public.coin_settle('summary:one') as r`))[0].r;
console.log('hold         :', JSON.stringify(h1));
console.log('settle       :', JSON.stringify(s1));
console.log('settle again :', JSON.stringify(s2));

// hold -> release gives the coins back
const h2 = (await q(`select public.coin_reserve($1, 100, 'summary:two') as r`, [user]))[0].r;
const r1 = (await q(`select public.coin_release('summary:two') as r`))[0].r;
const r2 = (await q(`select public.coin_release('summary:two') as r`))[0].r;
console.log('hold 100     :', JSON.stringify(h2));
console.log('release      :', JSON.stringify(r1));
console.log('release again:', JSON.stringify(r2));

// insufficient: ask for more than the balance, twice, and check nothing was left behind
const balBefore = (await q(`select balance from public.coin_accounts where user_id=$1`, [user]))[0].balance;
const short1 = (await q(`select public.coin_reserve($1, 5000, 'summary:short1') as r`, [user]))[0].r;
const short2 = (await q(`select public.coin_reserve($1, 5000, 'summary:short2') as r`, [user]))[0].r;
const balAfter = (await q(`select balance from public.coin_accounts where user_id=$1`, [user]))[0].balance;
const holds = (await q(`select count(*)::int as n from public.coin_reservations where status='held'`))[0].n;
console.log('balance before/after short attempts:', balBefore, balAfter, 'open holds:', holds);
console.log('short #1     :', JSON.stringify(short1));
console.log('short #2     :', JSON.stringify(short2));

// the guard that makes two simultaneous requests safe: only what fits can be held
const a = (await q(`select public.coin_reserve($1, 700, 'job:a') as r`, [user]))[0].r;
const b = (await q(`select public.coin_reserve($1, 700, 'job:b') as r`, [user]))[0].r;
console.log('hold 700 (a) :', JSON.stringify(a));
console.log('hold 700 (b) :', JSON.stringify(b));

// the same reference twice never debits twice
const same1 = (await q(`select public.coin_reserve($1, 50, 'job:same') as r`, [user]))[0].r;
const same2 = (await q(`select public.coin_reserve($1, 50, 'job:same') as r`, [user]))[0].r;
console.log('same ref 1st :', JSON.stringify(same1));
console.log('same ref 2nd :', JSON.stringify(same2));

// one-shot spend wrapper
const spend = (await q(`select public.coin_spend($1, 10, 'grade:one', 'study_grade') as r`, [user]))[0].r;
console.log('coin_spend   :', JSON.stringify(spend));

const ledger = await q(`select reason, delta, ref_key from public.coin_ledger order by created_at`);
console.log('ledger rows  :', ledger.length);
for (const row of ledger) console.log('  ', row.reason, row.delta, row.ref_key);

const final = (await q(`select balance from public.coin_accounts where user_id=$1`, [user]))[0].balance;
const neg = (await q(`select count(*)::int as n from public.coin_accounts where balance < 0`))[0].n;
console.log('final balance:', final, 'negative accounts:', neg);

// ── one provider transaction cannot credit two orders ──
const orderB = (await q(`insert into public.coin_orders (user_id, coins, price_egp, provider, provider_order_ref, status)
  values ($1, 500, 50, 'paymob', 'coin_b', 'pending') returning id`, [user]))[0].id;
const sharedFirst = (await q(`select public.coin_credit_from_payment($1, 'txn_shared') as r`, [orderB]))[0].r;
const orderC = (await q(`insert into public.coin_orders (user_id, coins, price_egp, provider, provider_order_ref, status)
  values ($1, 500, 50, 'paymob', 'coin_c', 'pending') returning id`, [user]))[0].id;
const sharedSecond = (await q(`select public.coin_credit_from_payment($1, 'txn_shared') as r`, [orderC]))[0].r;
console.log('txn_shared -> order B:', JSON.stringify(sharedFirst));
console.log('txn_shared -> order C:', JSON.stringify(sharedSecond));

// ── a hold left behind by an interrupted job is released by the sweeper ──
const stranded = (await q(`select public.coin_reserve($1, 30, 'job:stranded') as r`, [user]))[0].r;
await q(`update public.coin_reservations set created_at = now() - interval '2 hours' where ref_key = 'job:stranded'`);
const beforeSweep = (await q(`select balance from public.coin_accounts where user_id=$1`, [user]))[0].balance;
const sweep1 = (await q(`select public.coin_expire_holds(900) as r`))[0].r;
const sweep2 = (await q(`select public.coin_expire_holds(900) as r`))[0].r;
const afterSweep = (await q(`select balance from public.coin_accounts where user_id=$1`, [user]))[0].balance;
console.log('stranded hold :', JSON.stringify(stranded));
console.log('balance before/after sweep:', beforeSweep, afterSweep);
console.log('sweep #1      :', JSON.stringify(sweep1));
console.log('sweep #2      :', JSON.stringify(sweep2));

const held = (await q(`select count(*)::int as n from public.coin_reservations where status='held'`))[0].n;
const final2 = (await q(`select balance from public.coin_accounts where user_id=$1`, [user]))[0].balance;
console.log('open holds after sweep:', held, 'final balance:', final2);
