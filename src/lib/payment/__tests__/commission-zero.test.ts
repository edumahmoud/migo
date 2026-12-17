import { beforeEach, describe, expect, mock, test } from 'bun:test';

/**
 * A configured 0% commission is a real rate, not a missing one.
 *
 * The resolver reads the teacher's own rate first (users.commission_rate). That
 * value must survive when it is 0: a `||` fallback, or a truthiness check, would
 * send a deliberate zero to the global row and quietly charge the teacher a rate
 * nobody set for them. The user's decision (2026-12-17) is that the commission
 * comes from the teacher's settings even when it is zero.
 */

type Row = { commission_rate: number | null } | null;
let teacherRow: Row = null;
let globalLookups = 0;

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: (table: string) => {
      if (table === 'commission_rates') {
        globalLookups += 1;
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({ data: { rate_percentage: 12 }, error: null }),
                  }),
                }),
              }),
              order: () => ({
                limit: () => ({
                  maybeSingle: async () => ({ data: { rate_percentage: 12 }, error: null }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'users') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: teacherRow, error: null }) }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  },
}));

const { getEffectiveCommissionRate } = await import('@/lib/payment/commission');

beforeEach(() => {
  teacherRow = null;
  globalLookups = 0;
});

describe('a stored 0% commission is applied as zero', () => {
  test('a teacher with commission_rate = 0 resolves to 0, from their own setting', async () => {
    teacherRow = { commission_rate: 0 };
    const res = await getEffectiveCommissionRate('teacher-1');
    expect(res.rate).toBe(0);
    expect(res.source).toBe('per_teacher');
    expect(res.perTeacherOverrideApplied).toBe(true);
    // The global row says 12: reaching it would mean the zero was treated as unset.
    expect(globalLookups).toBe(0);
  });

  test('a non-zero teacher rate is used unchanged', async () => {
    teacherRow = { commission_rate: 15 };
    const res = await getEffectiveCommissionRate('teacher-1');
    expect(res.rate).toBe(15);
    expect(res.source).toBe('per_teacher');
  });

  test('only a null per-teacher rate falls back to the global row', async () => {
    teacherRow = { commission_rate: null };
    const res = await getEffectiveCommissionRate('teacher-1');
    expect(res.rate).toBe(12);
    expect(res.source).toBe('global');
    expect(globalLookups).toBe(1);
  });
});
