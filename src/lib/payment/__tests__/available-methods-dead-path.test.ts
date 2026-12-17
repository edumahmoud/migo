import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';

/**
 * `available-methods` used to end with a v134 block that queried the
 * `payment_methods` table for teacher-managed channels (Vodafone Cash, InstaPay).
 * v76 dropped that table on purpose when Paymob took over every method, so the
 * query returned an error object (supabase-js does not throw), the block's catch
 * never fired, and nothing was ever appended. Removing it changes no response.
 *
 * These assertions pin both halves: the dead path is gone, and the gateway-backed
 * methods the screen actually offers are still all there.
 */
const SRC = readFileSync('src/app/api/payment/available-methods/route.ts', 'utf8');

describe('the dead manual-channel path is gone', () => {
  test('no read of the dropped payment_methods table', () => {
    expect(SRC.includes("from('payment_methods')")).toBe(false);
  });

  test('no teacher lookup that existed only to feed it', () => {
    expect(SRC.includes("from('teacher_student_links')")).toBe(false);
  });
});

describe('the methods the screen actually offers are untouched', () => {
  test('card, wallet and fawry are still reported', () => {
    for (const id of ["id: 'card'", "id: 'wallet'", "id: 'fawry'"]) {
      expect(SRC.includes(id)).toBe(true);
    }
  });

  test('availability still comes from the gateway adapters', () => {
    expect(SRC.includes('listProviderMethods')).toBe(true);
    expect(SRC.includes("from('payment_gateways')")).toBe(true);
  });

  test('the fail-open card response is still there', () => {
    expect(SRC.includes("id: 'card', label: 'بطاقة (Visa/Mastercard)'")).toBe(true);
  });

  test('only available methods are returned, with allMethods alongside', () => {
    expect(SRC.includes('methods: availableMethods')).toBe(true);
    expect(SRC.includes('allMethods: methods')).toBe(true);
  });
});
