import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { CAPABILITIES, CAPABILITY_KEYS } from '@/lib/permissions/capabilities';

/**
 * The permissions screen read as if it had duplicates: "الشكاوي والتعليقات" next to
 * "الرد على الشكاوي" and "تنبيهات الغش" next to "تصعيد تنبيهات الغش" are different
 * rights — seeing and acting — so each pair now says which is which, and the screen
 * gained select-all/clear-all at the group and page level.
 */

const SCREEN = readFileSync('src/components/admin/admin-supervisor-permissions-section.tsx', 'utf8');

describe('capability list', () => {
  test('no key or label appears twice', () => {
    expect(new Set(CAPABILITY_KEYS).size).toBe(CAPABILITY_KEYS.length);
    const labels = CAPABILITIES.map((c) => c.labelAr);
    expect(new Set(labels).size).toBe(labels.length);
  });

  test('the view/act pairs explain themselves', () => {
    const byLabel = (label: string) => CAPABILITIES.find((c) => c.labelAr === label);
    expect(byLabel('الشكاوي والتعليقات')?.hintAr).toContain('عرض');
    expect(byLabel('الرد على الشكاوي')?.hintAr).toContain('الرد');
    expect(byLabel('تنبيهات الغش')?.hintAr).toContain('عرض');
    expect(byLabel('تصعيد تنبيهات الغش')?.hintAr).toContain('التصعيد');
  });
});

describe('the screen', () => {
  test('it has select-all and clear-all for the page', () => {
    expect(SCREEN).toContain("select_all: 'اختيار الكل'");
    expect(SCREEN).toContain("clear_all: 'إلغاء الكل'");
    expect(SCREEN).toContain('new Set(CAPABILITIES.map((c) => c.key))');
  });

  test('it has them per group too', () => {
    expect(SCREEN).toContain("group_all: 'الكل'");
    expect(SCREEN).toContain("group_none: 'لا شيء'");
  });

  test('the login code is the current role code, not a leftover student one', () => {
    expect(SCREEN).toContain('code_hint');
    expect(SCREEN).toContain('A- للمشرف');
    expect(SCREEN).toContain('r.admin_code ?? r.student_code');
  });
});
