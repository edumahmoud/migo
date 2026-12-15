import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { buildPurchaseReceipt } from '@/lib/email/receipt-templates';
import { APP_BASE_URL } from '@/lib/app-url';

/**
 * A rendered receipt, built the way the sender builds it, must carry the host the app is served on.
 * This is the fixture render: no email is sent and nothing leaves the process.
 */
describe('a receipt email points at the app', () => {
  const mail = buildPurchaseReceipt({
    studentName: 'طالب اختبار',
    courses: [{ name: 'مقرر تجريبي', amount: 1000, code: 'ABC123' }],
    total: 1000,
    currency: 'EGP',
    transactionId: 'TX-0000000000',
    orderCode: 'ORDER-1',
    paidAt: '2026-12-15T09:00:00Z',
    baseUrl: APP_BASE_URL,
    logoUrl: null,
  });

  test('every link in the rendered message is on the current host', () => {
    const links = [...mail.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link.startsWith(APP_BASE_URL)).toBe(true);
    expect(mail.text).toContain(`${APP_BASE_URL}/refund`);
    expect(`${mail.html}${mail.text}`.toLowerCase()).not.toContain('netlify');
  });

  test('the receipt builder takes its base from the one app-url constant', () => {
    const source = readFileSync('src/lib/email/receipts.ts', 'utf8');
    expect(source).toContain("from '@/lib/app-url'");
    expect(source).toContain('return APP_BASE_URL;');
    expect(source.toLowerCase()).not.toContain('netlify');
  });
});
