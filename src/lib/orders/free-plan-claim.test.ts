import { describe, expect, it } from 'bun:test';
import { claimFreePlan, attachFreeClaimOrder, releaseFreeClaim } from './free-plan';

/**
 * The free plan is one activation per student per course. These tests pin the three
 * outcomes the route branches on: a first claim succeeds, a second one is refused,
 * and a database error is not mistaken for either.
 */

function client(behaviour: { error?: { code?: string; message?: string } | null; data?: unknown }) {
  const calls: Array<{ table: string; op: string; row?: unknown }> = [];
  const db = {
    from(table: string) {
      return {
        insert(row: Record<string, unknown>) {
          calls.push({ table, op: 'insert', row });
          return {
            select: () => ({
              maybeSingle: async () => ({ data: behaviour.data ?? null, error: behaviour.error ?? null }),
            }),
          };
        },
        update(row: Record<string, unknown>) {
          calls.push({ table, op: 'update', row });
          return { eq: async () => ({ error: null }) };
        },
        delete() {
          calls.push({ table, op: 'delete' });
          return { eq: async () => ({ error: null }) };
        },
      };
    },
  };
  return { db: db as never, calls };
}

describe('claimFreePlan', () => {
  it('records the first free activation', async () => {
    const { db, calls } = client({ data: { id: 'claim-1' }, error: null });
    const out = await claimFreePlan(db, { studentId: 's1', subjectId: 'sub1', planId: 'p1' });
    expect(out).toEqual({ kind: 'claimed', claimId: 'claim-1' });
    expect(calls[0].table).toBe('free_plan_claims');
    expect(calls[0].row).toEqual({ student_id: 's1', subject_id: 'sub1', plan_id: 'p1' });
  });

  it('refuses a second activation on the same course', async () => {
    const { db } = client({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } });
    const out = await claimFreePlan(db, { studentId: 's1', subjectId: 'sub1' });
    expect(out).toEqual({ kind: 'already_used' });
  });

  it('does not call a database failure "already used"', async () => {
    const { db } = client({ data: null, error: { code: '42P01', message: 'relation "free_plan_claims" does not exist' } });
    const out = await claimFreePlan(db, { studentId: 's1', subjectId: 'sub1' });
    expect(out.kind).toBe('error');
  });
});

describe('claim bookkeeping', () => {
  it('attaches the order to the claim', async () => {
    const { db, calls } = client({ data: null, error: null });
    await attachFreeClaimOrder(db, 'claim-1', 'order-1');
    expect(calls[0]).toEqual({ table: 'free_plan_claims', op: 'update', row: { order_id: 'order-1' } });
  });

  it('releases the claim when the activation itself failed', async () => {
    const { db, calls } = client({ data: null, error: null });
    await releaseFreeClaim(db, 'claim-1');
    expect(calls[0]).toEqual({ table: 'free_plan_claims', op: 'delete' });
  });
});
