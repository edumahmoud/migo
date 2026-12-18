import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * The storage card was a large panel for every account, even one using none of its
 * space. A healthy account gets one line and a small button; the full card is for
 * the case it exists for — the space running out.
 */

const VIEW = readFileSync('src/components/shared/storage-plans-view.tsx', 'utf8');

describe('the storage widget', () => {
  test('a healthy account gets a single compact row', () => {
    expect(VIEW).toContain('{!is_full && !isWarning ? (');
    expect(VIEW).toContain('rounded-xl border border-border/60 bg-muted/30 px-3 py-2');
  });

  test('the compact row keeps the number and the way to add space', () => {
    expect(VIEW).toContain("t('storagePlans.usedOf'");
    expect(VIEW).toContain('setShowPlansModal(true)');
  });

  test('the full card still appears when the space is full or nearly full', () => {
    expect(VIEW).toContain('is_full ? \'border-rose-300\'');
    expect(VIEW).toContain("t('storagePlans.fullHint')");
  });
});
