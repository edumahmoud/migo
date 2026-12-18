import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * The budget has to be wired into the routes, or none of it matters: the AI layer
 * was given a flat 53s that started after auth, so a slow request was killed at
 * the platform's 60s with no response at all.
 */

const SUMMARY = readFileSync('src/app/api/gemini/summary/route.ts', 'utf8');
const TRANSLATE = readFileSync('src/app/api/gemini/translate/route.ts', 'utf8');
const REGEN = readFileSync('src/app/api/summaries/route.ts', 'utf8');
const VIEW = readFileSync('src/components/shared/summary-view.tsx', 'utf8');

describe('summary route', () => {
  test('the model budget comes from the time actually left', () => {
    expect(SUMMARY).toContain('aiBudgetFor(Date.now() - requestStartTime)');
    expect(SUMMARY).toContain('generateSummaryOutcome(sanitizedContent, studentName, summaryBudget)');
  });

  test('with no usable time it answers instead of starting a call that cannot finish', () => {
    expect(SUMMARY).toContain('if (summaryBudget === 0)');
    expect(SUMMARY).toContain('retryable: true');
  });

  test('a partial result says so', () => {
    expect(SUMMARY).toContain('summaryOutcome.truncated ? partialNotice()');
  });

  test('the chunked refine deadline is computed from what is left', () => {
    expect(SUMMARY).toContain('refineDeadlineFor(requestStartTime)');
    expect(SUMMARY).not.toContain('requestStartTime + 50000');
  });
});

describe('translate route', () => {
  test('it takes the remaining budget and reports a partial translation', () => {
    expect(TRANSLATE).toContain('aiBudgetFor(Date.now() - requestStartTime)');
    expect(TRANSLATE).toContain('translateContentOutcome(currentContent, target_language, translateStudentName, translateBudget)');
    expect(TRANSLATE).toContain('translateOutcome.truncated ? partialNotice()');
  });
});

describe('regenerate route', () => {
  test('it takes the remaining budget and reports a partial summary', () => {
    expect(REGEN).toContain('aiBudgetFor(Date.now() - requestStartTime)');
    expect(REGEN).toContain('regenOutcome.truncated ? partialNotice()');
  });
});

describe('the client', () => {
  test('it retries at most once, so the model is not run three times over', () => {
    expect(VIEW).toContain('maxRetries: number = 1');
    expect(VIEW).not.toContain('}, 3);');
  });

  test('it shows the partial warning when the server sends one', () => {
    expect(VIEW).toContain('function announcePartial');
    expect(VIEW).toContain('toast.warning(payload.warning');
  });
});
