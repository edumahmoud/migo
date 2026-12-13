import { describe, expect, it } from 'bun:test';
import {
  CAPABILITIES,
  CAPABILITY_KEYS,
  DEFAULT_SUPERVISOR_CAPABILITIES,
  isKnownCapability,
} from '../capabilities';

describe('the capability list', () => {
  it('has no duplicate keys', () => {
    expect(new Set(CAPABILITY_KEYS).size).toBe(CAPABILITY_KEYS.length);
  });

  it('grants nothing financial, destructive or administrative by default', () => {
    const defaults = new Set(DEFAULT_SUPERVISOR_CAPABILITIES);
    for (const key of [
      'financials.read', 'ledger.read', 'refunds.read', 'refunds.approve', 'refunds.execute',
      'payouts.read', 'payouts.execute', 'gateways.manage', 'audit.read', 'data.purge',
      'users.edit', 'users.delete', 'roles.change', 'grants.approve', 'settings.edit',
    ]) {
      expect(defaults.has(key)).toBe(false);
    }
  });

  it('gives a new supervisor the reading capabilities the job needs', () => {
    const defaults = new Set(DEFAULT_SUPERVISOR_CAPABILITIES);
    for (const key of ['dashboard.read', 'reports.read', 'complaints.read', 'cheat_alerts.read']) {
      expect(defaults.has(key)).toBe(true);
    }
  });

  it('every default is a real capability', () => {
    for (const key of DEFAULT_SUPERVISOR_CAPABILITIES) expect(isKnownCapability(key)).toBe(true);
  });

  it('refuses an unknown name, so a typo can never become a permission', () => {
    expect(isKnownCapability('financials.read')).toBe(true);
    expect(isKnownCapability('financials.readd')).toBe(false);
    expect(isKnownCapability('')).toBe(false);
  });

  it('every capability carries a label in both languages', () => {
    for (const c of CAPABILITIES) {
      expect(c.labelAr.length).toBeGreaterThan(0);
      expect(c.labelEn.length).toBeGreaterThan(0);
    }
  });
});
