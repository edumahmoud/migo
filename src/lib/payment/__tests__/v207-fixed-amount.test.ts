import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
/**
 * v207: fixed amount per payment on top of the percentage, capped at the price.
 */
import { describe, test, expect, mock } from 'bun:test';

let teacherFixed: number | null = null;
let globalFixed = 0;

function chain(table: string) {
  const result = () => {
    if (table === 'order_fees') return { data: [], error: null };
    if (table === 'orders') return { data: { subject_id: 's1' }, error: null };
    if (table === 'subjects') return { data: { teacher_id: 't1' }, error: null };
    if (table === 'users') return { data: { commission_fixed_amount: teacherFixed }, error: null };
    if (table === 'commission_rates') return { data: { fixed_amount: globalFixed }, error: null };
    return { data: null, error: null };
  };
  const c: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order', 'limit']) c[m] = () => c;
  c.maybeSingle = async () => result();
  c.then = (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res);
  return c;
}

mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient(({
  supabaseServer: { from: (t: string) => chain(t) },
})));

const { calculateSharesFromOrderFees } = await import('@/lib/payment/commission');

describe('v207 fixed amount', () => {
  test('500 at 20% + fixed 10: platform 110, teacher 390', async () => {
    teacherFixed = 10; globalFixed = 0;
    const r = await calculateSharesFromOrderFees('o1', 500, 500, 20);
    expect(r.platformShare).toBe(110);
    expect(r.teacherShare).toBe(390);
  });

  test('teacher value null falls back to the global default', async () => {
    teacherFixed = null; globalFixed = 7;
    const r = await calculateSharesFromOrderFees('o2', 500, 500, 20);
    expect(r.platformShare).toBe(107);
    expect(r.teacherShare).toBe(393);
  });

  test('fixed amount larger than the price: teacher gets zero, platform keeps the price', async () => {
    teacherFixed = 600; globalFixed = 0;
    const r = await calculateSharesFromOrderFees('o3', 8, 8, 20);
    expect(r.platformShare).toBe(8);
    expect(r.teacherShare).toBe(0);
  });

  test('no fixed amount: same as before', async () => {
    teacherFixed = 0; globalFixed = 0;
    const r = await calculateSharesFromOrderFees('o4', 250, 250, 5);
    expect(r.platformShare).toBe(12.5);
    expect(r.teacherShare).toBe(237.5);
  });
});
