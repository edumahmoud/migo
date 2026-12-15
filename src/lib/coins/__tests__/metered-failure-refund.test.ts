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

  test('the refine (format) handler charges ai_format, one job for the whole run', () => {
    const text = source('src/app/api/gemini/summary/route.ts');
    const putStart = text.indexOf('export async function PUT(');
    expect(putStart).toBeGreaterThan(-1);
    const put = text.slice(putStart);

    // The price comes from the table, not a literal.
    expect(put).toContain("action: 'ai_format'");
    // Held before the model work and settled after it.
    const hold = put.indexOf('holdCoins(');
    const work = put.indexOf('refineInChunks(');
    const settle = put.indexOf('settleHold(');
    expect(hold).toBeGreaterThan(-1);
    expect(work).toBeGreaterThan(hold);
    expect(settle).toBeGreaterThan(work);
    // Released when the request throws.
    const catchIndex = put.indexOf('} catch (error: unknown) {');
    expect(catchIndex).toBeGreaterThan(-1);
    expect(put.slice(catchIndex, catchIndex + 400)).toContain('releaseHold(');
  });

  test('a chunked format is one job, not one per part', () => {
    const chunker = source('src/lib/ai/chunked-refine.ts');
    // The chunker itself must never touch the wallet: it takes a plain refine function.
    expect(chunker).not.toContain('holdCoins');
    expect(chunker).not.toContain('chargeCoins');
    expect(chunker).not.toContain('settleHold');
    const route = source('src/app/api/gemini/summary/route.ts');
    const putStart = route.indexOf('export async function PUT(');
    const put = route.slice(putStart);
    const holds = (put.match(/holdCoins\(/g) || []).length;
    expect(holds).toBe(1);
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
