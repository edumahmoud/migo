import { describe, it, expect } from 'bun:test';
import {
  computeGuardState,
  isValidGuardAction,
  buildGuardPatch,
} from '../signup-guard';

describe('signup guard (v219)', () => {
  it('is unlocked when there is no row or no lock', () => {
    expect(computeGuardState(null).locked).toBe(false);
    expect(computeGuardState({ locked_until: null, lock_reason: null, updated_at: null }).locked).toBe(false);
  });
  it('is locked while locked_until is in the future', () => {
    const row = {
      locked_until: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      lock_reason: 'signup_burst',
      updated_at: null,
    };
    const s = computeGuardState(row);
    expect(s.locked).toBe(true);
    expect(s.lock_reason).toBe('signup_burst');
  });
  it('an expired lock counts as unlocked', () => {
    const s = computeGuardState({
      locked_until: new Date(Date.now() - 1000).toISOString(),
      lock_reason: 'signup_burst',
      updated_at: null,
    });
    expect(s.locked).toBe(false);
  });
  it('validates actions', () => {
    expect(isValidGuardAction('lock')).toBe(true);
    expect(isValidGuardAction('unlock')).toBe(true);
    expect(isValidGuardAction('nuke')).toBe(false);
    expect(isValidGuardAction(undefined)).toBe(false);
  });
  it('lock patch engages a 30-minute lock', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    const p = buildGuardPatch('lock', now);
    expect(p.lock_reason).toBe('manual_superadmin');
    expect(p.locked_until).toBe('2026-12-03T12:30:00.000Z');
  });
  it('unlock patch clears the lock', () => {
    const p = buildGuardPatch('unlock');
    expect(p.locked_until).toBe(null);
    expect(p.lock_reason).toBe(null);
  });
});
