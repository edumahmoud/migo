import { describe, expect, it } from 'bun:test';
import { buildAttemptReference, stripAttemptSuffix } from '../reference';

const ID = '9b2f6f0e-1c3a-4d5e-8f70-1234567890ab';

describe('paymob attempt reference', () => {
  it('is unique per attempt and keeps the order id as prefix', () => {
    const a = buildAttemptReference(ID);
    const b = buildAttemptReference(ID);
    expect(a).not.toBe(b);
    expect(a.startsWith(`${ID}~`)).toBe(true);
  });

  it('strips the attempt suffix back to the order id', () => {
    expect(stripAttemptSuffix(buildAttemptReference(ID))).toBe(ID);
  });

  it('leaves plain ids and empty values unchanged', () => {
    expect(stripAttemptSuffix(ID)).toBe(ID);
    expect(stripAttemptSuffix(undefined)).toBeUndefined();
    expect(stripAttemptSuffix(null)).toBeNull();
  });
});
