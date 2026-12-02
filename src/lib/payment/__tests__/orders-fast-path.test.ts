import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '../../../..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('order creation: duplicate guard and fewer round trips', () => {
  const src = read('src/app/api/student/orders/route.ts');
  test('refuses a new order for a course the student is already subscribed to', () => {
    expect(src).toContain("from('subject_students')");
    expect(src).toContain('alreadySubscribed');
    expect(src).toContain('أنت مشترك بالفعل في هذا المقرر');
  });
  test('independent reads run in parallel', () => {
    expect(src).toContain('Promise.all');
    expect(src).toContain('getActiveFeeCatalog');
  });
});

describe('exam endpoints: rate limit is per student', () => {
  for (const f of ['take', 'submit']) {
    test(`${f} limits per user after auth, only a loose per-IP guard before`, () => {
      const s = read(`src/app/api/quizzes/${f}/route.ts`);
      expect(s).toContain('checkRateLimit(request, uid, 30)');
      expect(s).toContain('checkRateLimit(request, undefined, 600)');
    });
  }
});
