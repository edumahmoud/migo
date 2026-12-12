import { describe, expect, it } from 'bun:test';
import { buildSettlementIdempotencyKey } from '../settlement-idempotency';

describe('buildSettlementIdempotencyKey', () => {
  const ids = ['b-row', 'a-row'];

  it('is the same for the same teacher, amount and rows', () => {
    expect(buildSettlementIdempotencyKey('t1', 600, ids)).toBe(buildSettlementIdempotencyKey('t1', 600, [...ids].reverse()));
  });

  it('does not change between calls (no clock in the key)', () => {
    expect(buildSettlementIdempotencyKey('t1', 600, ids)).toBe(buildSettlementIdempotencyKey('t1', 600, ids));
  });

  it('differs when the rows differ', () => {
    expect(buildSettlementIdempotencyKey('t1', 600, ['a-row'])).not.toBe(buildSettlementIdempotencyKey('t1', 600, ids));
  });

  it('differs when the amount differs', () => {
    expect(buildSettlementIdempotencyKey('t1', 600, ids)).not.toBe(buildSettlementIdempotencyKey('t1', 600.5, ids));
  });

  it('ignores duplicate row ids', () => {
    expect(buildSettlementIdempotencyKey('t1', 600, ['a-row', 'a-row', 'b-row'])).toBe(buildSettlementIdempotencyKey('t1', 600, ids));
  });
});
