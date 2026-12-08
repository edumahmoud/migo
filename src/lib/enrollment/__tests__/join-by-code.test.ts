import { describe, test, expect } from 'bun:test';
import { decideJoinByCode } from '../join-by-code';

describe('decideJoinByCode — a course code never grants a paid course for free', () => {
  test('paid course, no existing enrolment → payment required', () => {
    expect(decideJoinByCode({ price: 350 })).toEqual({ kind: 'payment_required' });
  });

  test('free course → immediate enrolment', () => {
    expect(decideJoinByCode({ price: 0 })).toEqual({ kind: 'free_enroll' });
    expect(decideJoinByCode({ price: null })).toEqual({ kind: 'free_enroll' });
  });

  test('existing enrolment is never changed, whatever its status', () => {
    for (const status of ['approved', 'pending', 'rejected']) {
      expect(decideJoinByCode({ price: 350, existingStatus: status }))
        .toEqual({ kind: 'already_enrolled', status });
    }
  });

  test('a paid course stays paid even when the price arrives as a string-ish number', () => {
    expect(decideJoinByCode({ price: Number('300.00') })).toEqual({ kind: 'payment_required' });
  });
});
