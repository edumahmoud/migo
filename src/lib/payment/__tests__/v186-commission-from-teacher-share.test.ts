import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
/**
 * v186 — the platform commission comes out of the teacher's share only.
 * The student pays the exact price. Behavioral tests for the ledger split.
 */
import { describe, test, expect, mock } from 'bun:test';

let feeRows: Array<Record<string, unknown>> = [];

mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient(({
  supabaseServer: {
    from: () => ({
      select: () => ({
        eq: () => ({
          order: async () => ({ data: feeRows, error: null }),
        }),
      }),
    }),
  },
})));

const { calculateSharesFromOrderFees } = await import('@/lib/payment/commission');

describe('v186 calculateSharesFromOrderFees', () => {
  test('student pays 250, rate 5%: platform 12.50, teacher 237.50, sum = gross', async () => {
    feeRows = [];
    const r = await calculateSharesFromOrderFees('o1', 250, 250, 5);
    expect(r.kind).toBe('v88');
    expect(r.grossAmount).toBe(250);
    expect(r.platformShare).toBe(12.5);
    expect(r.teacherShare).toBe(237.5);
    expect(r.netAmount).toBe(237.5);
    expect(r.platformShare + r.teacherShare).toBe(r.grossAmount);
  });

  test('rate is free per teacher (0% and 17.5%)', async () => {
    feeRows = [];
    const zero = await calculateSharesFromOrderFees('o2', 300, 300, 0);
    expect(zero.platformShare).toBe(0);
    expect(zero.teacherShare).toBe(300);
    const odd = await calculateSharesFromOrderFees('o3', 200, 200, 17.5);
    expect(odd.platformShare).toBe(35);
    expect(odd.teacherShare).toBe(165);
  });

  test('extra fees (tax) go to the platform; teacher share unaffected', async () => {
    feeRows = [{
      code: 'tax', name_ar: 'ضريبة', name_en: 'Tax', fee_kind: 'percentage',
      value: 14, base_amount: 250, calculated_amount: 35, sort_order: 1,
    }];
    const r = await calculateSharesFromOrderFees('o4', 285, 250, 5);
    expect(r.platformShare).toBe(47.5);
    expect(r.teacherShare).toBe(237.5);
    expect(r.platformShare + r.teacherShare).toBe(285);
  });

  test('legacy order with a platform_commission row keeps the row amount', async () => {
    feeRows = [{
      code: 'platform_commission', name_ar: 'عمولة', name_en: 'Commission', fee_kind: 'percentage',
      value: 5, base_amount: 250, calculated_amount: 12.5, sort_order: 1,
    }];
    const r = await calculateSharesFromOrderFees('o5', 262.5, 250, 5);
    expect(r.platformShare).toBe(12.5);
    expect(r.teacherShare).toBe(237.5);
  });

  test('genuine pre-v88 order (no base_amount, no rows) still uses the legacy split', async () => {
    feeRows = [];
    const r = await calculateSharesFromOrderFees('o6', 100, null, 10);
    expect(r.kind).toBe('legacy');
    expect(r.platformShare + r.teacherShare).toBe(100);
  });
});
