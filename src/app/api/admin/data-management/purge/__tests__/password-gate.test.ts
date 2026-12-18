import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * The table list, the checkboxes, «معاينة (بدون حذف)» and «تنفيذ الحذف» used to be
 * on screen before the destruct password was entered. They now live behind the
 * unlock, and both purge routes refuse a request that does not carry the token
 * that unlock issues.
 */

const ROUTE = readFileSync('src/app/api/admin/data-management/purge/route.ts', 'utf8');
const CARD = readFileSync('src/components/admin/admin-purge-card.tsx', 'utf8');
const SECTION = readFileSync('src/components/admin/admin-data-management-section.tsx', 'utf8');

describe('the purge', () => {
  test('both methods check the destruct token', () => {
    expect(ROUTE).toContain('verifyToken');
    expect(ROUTE.match(/const locked = lockedOut\(request, auth\.user\.id\)/g)?.length).toBe(2);
  });

  test('the card sends the token with every call', () => {
    expect(CARD).toContain("{ token }: { token: string }");
    expect(CARD).toContain("'x-destruct-token': token");
  });

  test('the section renders it only after the unlock', () => {
    const unlocked = SECTION.slice(SECTION.indexOf("phase === 'unlocked' &&"));
    expect(unlocked).toContain('<AdminPurgeCard token={token');
    expect(SECTION.slice(0, SECTION.indexOf("phase === 'unlocked' &&"))).not.toContain('<AdminPurgeCard');
  });
});
