import { describe, expect, test } from 'bun:test';
import { pageLooksEmpty } from '@/lib/page-empty';

describe('reloading a resumed page', () => {
  test('a page with text is never reloaded', () => {
    expect(pageLooksEmpty('الفيديو الأول', false)).toBe(false);
  });

  test('a video or PDF page with no text is never reloaded', () => {
    expect(pageLooksEmpty('', true)).toBe(false);
    expect(pageLooksEmpty('   ', true)).toBe(false);
  });

  test('only a page with nothing painted at all is reloaded', () => {
    expect(pageLooksEmpty('', false)).toBe(true);
    expect(pageLooksEmpty('  \n ', false)).toBe(true);
  });
});
