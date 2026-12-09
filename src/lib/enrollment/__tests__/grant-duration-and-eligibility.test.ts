import { describe, expect, test } from 'bun:test';
import {
  arabicDigits,
  classifyExistingEnrollment,
  grantExpiryFor,
  isGrantActive,
  normalizeDigits,
  parseGrantDuration,
} from '@/lib/enrollment/grant-lifecycle';

const grantedAt = new Date('2026-12-09T11:00:00.000Z');

describe('a grant lasts the period the administrator picked', () => {
  test('a month is the same day next month', () => {
    expect(grantExpiryFor(grantedAt, { unit: 'month' })).toBe('2027-01-09T11:00:00.000Z');
  });

  test('a month from the 31st ends on the last day of a shorter month', () => {
    expect(grantExpiryFor(new Date('2027-01-31T09:00:00.000Z'), { unit: 'month' })).toBe('2027-02-28T09:00:00.000Z');
  });

  test('a year is the same day next year', () => {
    expect(grantExpiryFor(grantedAt, { unit: 'year' })).toBe('2027-12-09T11:00:00.000Z');
  });

  test('a year granted on 29 February ends on 28 February', () => {
    expect(grantExpiryFor(new Date('2028-02-29T08:00:00.000Z'), { unit: 'year' })).toBe('2029-02-28T08:00:00.000Z');
  });

  test('a custom period counts whole days', () => {
    expect(grantExpiryFor(grantedAt, { unit: 'days', days: 3 })).toBe('2026-12-12T11:00:00.000Z');
    expect(grantExpiryFor(grantedAt, { unit: 'days', days: 1 })).toBe('2026-12-10T11:00:00.000Z');
    expect(grantExpiryFor(grantedAt, { unit: 'days', days: 365 })).toBe('2027-12-09T11:00:00.000Z');
  });

  test('an unstated period is a month', () => {
    expect(grantExpiryFor(grantedAt)).toBe(grantExpiryFor(grantedAt, { unit: 'month' }));
  });
});

describe('the posted period is read, or replaced by a month', () => {
  test('the three shapes the form sends', () => {
    expect(parseGrantDuration({ unit: 'month' })).toEqual({ unit: 'month' });
    expect(parseGrantDuration({ unit: 'year' })).toEqual({ unit: 'year' });
    expect(parseGrantDuration({ unit: 'days', days: 7 })).toEqual({ unit: 'days', days: 7 });
  });

  test('a missing, zero, negative or absurd period falls back to a month', () => {
    expect(parseGrantDuration(undefined)).toEqual({ unit: 'month' });
    expect(parseGrantDuration({})).toEqual({ unit: 'month' });
    expect(parseGrantDuration({ unit: 'days', days: 0 })).toEqual({ unit: 'month' });
    expect(parseGrantDuration({ unit: 'days', days: -5 })).toEqual({ unit: 'month' });
    expect(parseGrantDuration({ unit: 'days', days: 999999 })).toEqual({ unit: 'month' });
    expect(parseGrantDuration({ unit: 'century' })).toEqual({ unit: 'month' });
  });
});

describe('a seat a student already holds is never taken over by a grant', () => {
  test('no row, or a row that is not approved, can be granted', () => {
    expect(classifyExistingEnrollment(null)).toBe('eligible');
    expect(classifyExistingEnrollment({ status: 'closed', enrollment_method: 'self_paid' })).toBe('eligible');
    expect(classifyExistingEnrollment({ status: 'pending', enrollment_method: 'teacher_add' })).toBe('eligible');
  });

  test('a paid, agent-bought or teacher-added seat is not eligible', () => {
    expect(classifyExistingEnrollment({ status: 'approved', enrollment_method: 'self_paid' })).toBe('ineligible_paid');
    expect(classifyExistingEnrollment({ status: 'approved', enrollment_method: 'agent_register' })).toBe('ineligible_paid');
    expect(classifyExistingEnrollment({ status: 'approved', enrollment_method: 'teacher_add' })).toBe('ineligible_paid');
    expect(classifyExistingEnrollment({ status: 'approved', enrollment_method: null })).toBe('ineligible_paid');
  });

  test('an existing grant is reported as a grant, not as a paid seat', () => {
    expect(classifyExistingEnrollment({ status: 'approved', enrollment_method: 'admin_grant' })).toBe('already_granted');
  });
});

describe('a granted seat is active until its end date', () => {
  test('inside the period it is active, after it it is not', () => {
    expect(isGrantActive('2027-01-09T11:00:00.000Z', new Date('2027-01-09T10:59:59.000Z'))).toBe(true);
    expect(isGrantActive('2027-01-09T11:00:00.000Z', new Date('2027-01-09T11:00:01.000Z'))).toBe(false);
    expect(isGrantActive(null)).toBe(false);
  });
});

describe('the day count reads and writes in Arabic digits', () => {
  test('an Arabic keyboard gives the API Latin digits', () => {
    expect(normalizeDigits('٣٠')).toBe('30');
    expect(normalizeDigits('365')).toBe('365');
    expect(normalizeDigits('۱۲۰')).toBe('120');
  });

  test('the field shows the count in the same digits as the date', () => {
    expect(arabicDigits('30')).toBe('٣٠');
    expect(arabicDigits('3650')).toBe('٣٦٥٠');
  });

  test('typing Arabic digits still ends on the same date as typing Latin ones', () => {
    const typed = Number(normalizeDigits('٣٠'));
    expect(grantExpiryFor(grantedAt, { unit: 'days', days: typed })).toBe(
      grantExpiryFor(grantedAt, { unit: 'days', days: 30 }),
    );
  });
});
