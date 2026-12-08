import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const RETURN_PAGE = readFileSync('src/app/payment/return/page.tsx', 'utf8');
const APP_PAGE = readFileSync('src/app/page.tsx', 'utf8');
const ACTIVATION = readFileSync('src/components/auth/student-activation-page.tsx', 'utf8');
const AR = JSON.parse(readFileSync('src/i18n/messages/ar.json', 'utf8')) as Record<string, unknown>;
const EN = JSON.parse(readFileSync('src/i18n/messages/en.json', 'utf8')) as Record<string, unknown>;

describe('payment return page — the way back reaches the courses, not the home tab', () => {
  test('the settled button is a full page load to the courses section', () => {
    expect(RETURN_PAGE).toContain('href="/?goto=subjects"');
    expect(RETURN_PAGE).not.toContain('href="/"');
  });

  test('the dashboard opens the courses section for that link', () => {
    expect(APP_PAGE).toContain("searchParams.get('goto')");
    expect(APP_PAGE).toContain("setStudentSection('subjects' as StudentSection)");
  });

  test('while the payment is still being confirmed the button reads as busy', () => {
    expect(RETURN_PAGE).toContain('جارٍ تأكيد الدفع...');
    expect(RETURN_PAGE).toContain('aria-busy="true"');
  });
});

describe('activation screen — one tap makes one order', () => {
  test('a second submit is refused while the first is in flight', () => {
    expect(ACTIVATION).toContain('if (submitting) return;');
  });

  test('the button says what it is doing while it waits', () => {
    expect(ACTIVATION).toContain('activation.preparingPayment');
  });

  test('the new copy exists in both locales', () => {
    const ar = (AR as { activation?: Record<string, string> }).activation ?? {};
    const en = (EN as { activation?: Record<string, string> }).activation ?? {};
    expect(typeof ar.preparingPayment).toBe('string');
    expect(typeof en.preparingPayment).toBe('string');
  });
});
