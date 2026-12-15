import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * A metered action that fails must never leave a charge behind.
 *
 * This is the guard for the bug that cost him 78 coins: the OCR route held them, the extraction
 * failed, and the hold was never released. Each billable route has to prove it gives the money
 * back on its failure path, and no billable route may charge before it has validated the request.
 */
const BILLABLE_ROUTES = [
  'src/app/api/files/extract-pdf-vlm/route.ts',
  'src/app/api/gemini/summary/route.ts',
  'src/app/api/gemini/quiz/route.ts',
  'src/app/api/gemini/translate/route.ts',
  'src/app/api/gemini/evaluate/route.ts',
  'src/app/api/gemini/explain/route.ts',
  'src/app/api/question-bank/route.ts',
];

function source(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('every billable route gives the coins back when the work fails', () => {
  for (const path of BILLABLE_ROUTES) {
    test(`${path} has a failure reversal`, () => {
      const text = source(path);
      const releases = /releaseHold\(/.test(text);
      const refunds = /refundSpend\(/.test(text);
      const wraps = /withCoins\(/.test(text);
      expect(releases || refunds || wraps).toBe(true);
    });
  }

  test('the OCR route releases the hold in its catch, not only on success', () => {
    const text = source('src/app/api/files/extract-pdf-vlm/route.ts');
    const catchIndex = text.lastIndexOf('} catch (error)');
    expect(catchIndex).toBeGreaterThan(-1);
    const afterCatch = text.slice(catchIndex);
    expect(afterCatch).toContain('releaseHold(');
  });

  test('the summary route releases its hold when the request throws', () => {
    const text = source('src/app/api/gemini/summary/route.ts');
    const catchIndex = text.indexOf('} catch (error: unknown) {');
    expect(catchIndex).toBeGreaterThan(-1);
    expect(text.slice(catchIndex, catchIndex + 600)).toContain('releaseHold(');
  });

  test('evaluate and explain refund only after validation, so a malformed request never charges', () => {
    for (const path of ['src/app/api/gemini/evaluate/route.ts', 'src/app/api/gemini/explain/route.ts']) {
      const text = source(path);
      const validation = text.indexOf("if (!question || !studentAnswer)");
      const charge = text.indexOf('chargeCoins(');
      expect(validation).toBeGreaterThan(-1);
      expect(charge).toBeGreaterThan(-1);
      expect(charge).toBeGreaterThan(validation);
    }
  });
});
