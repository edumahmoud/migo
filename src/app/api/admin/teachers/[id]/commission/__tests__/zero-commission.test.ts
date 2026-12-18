import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { assessFeeSetting } from '@/lib/finance/fee-guard';

/**
 * Zero commission is a decision the platform is allowed to make: the admin types 0 and it saves.
 * It used to be refused as a loss-making setting, so the number he meant could not be stored.
 */

const ROUTE = readFileSync('src/app/api/admin/teachers/[id]/commission/route.ts', 'utf8');

describe('zero commission', () => {
  test('the guard still flags zero as loss-making, so the exemption has to be explicit', () => {
    const assessment = assessFeeSetting({ commissionPercent: 0, gatewayFeeShareTeacherPercent: 0, gatewayFeePercent: 2.5 });
    expect(assessment.ok).toBe(false);
  });

  test('the route skips the refusal for an explicit zero', () => {
    expect(ROUTE).toContain('const isExplicitZero = roundedValue === 0;');
    expect(ROUTE).toContain('if (roundedValue !== null && !isExplicitZero) {');
  });

  test('the zero is still recorded, so the choice is visible', () => {
    expect(ROUTE).toContain("action: 'commission.set_to_zero'");
  });

  test('every other value is still gated', () => {
    // The acknowledgement path must stay reachable for non-zero values.
    expect(ROUTE).toContain("code: 'platform_loses_money'");
    expect(ROUTE).toContain('needsAcknowledgement: true');
  });
});
