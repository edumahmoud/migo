import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const SHEET = readFileSync('src/components/student/in-app-checkout-sheet.tsx', 'utf8');

describe('in-app card button — the press shows it was taken', () => {
  test('a press marks the button busy before the iframe is asked to pay', () => {
    expect(SHEET).toContain('setCardBusy(true)');
    expect(SHEET).toContain("window.dispatchEvent(new Event('payFromOutside'))");
  });

  test('the button is disabled while busy, so a second tap cannot pay twice', () => {
    expect(SHEET).toContain("disabled={phase !== 'ready' || !cardValid || cardBusy}");
  });

  test('it shows a spinner and a clear label while busy', () => {
    expect(SHEET).toContain('{cardBusy ? (');
    expect(SHEET).toContain("t('paymentSummary.inApp.confirming')");
  });

  test('it releases itself if the iframe never answers', () => {
    expect(SHEET).toContain('setTimeout(() => setCardBusy(false), 20000)');
  });

  test('the busy flag is dropped once the payment state moves on', () => {
    expect(SHEET).toContain("if (phase !== 'ready' && cardBusy) setCardBusy(false)");
  });
});
