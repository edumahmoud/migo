// =====================================================
// Kashier hosted checkout — the page wears our brand
// =====================================================
// The hosted page renders in our sheet, so it must not arrive in Kashier's own
// green on a grey page: the session carries the platform colour, a white
// background, Arabic, the course description and our two short notes. The
// payment methods themselves are untouched — whatever the gateway config
// allows is what the page offers.

import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { KashierAdapter } from '../adapter';

async function sessionBody(
  configuration: Record<string, unknown> = { mode: 'test', merchantRedirect: 'https://app.example/?payment_callback=success' },
): Promise<Record<string, unknown>> {
  const calls: Array<Record<string, unknown>> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    return new Response(JSON.stringify({ _id: 'sess-brand', sessionUrl: 'https://pay.kashier.io/sess-brand' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    await new KashierAdapter().createPayment(
      { orderId: 'order-brand', amount: 500, currency: 'EGP', description: 'مقرر دفع' },
      { secretKey: 'sk', apiKey: 'ak', merchantId: 'MID-1' },
      configuration as never,
    );
  } finally {
    globalThis.fetch = original;
  }
  return calls[0] ?? {};
}

describe('Kashier session — branding', () => {
  test('the accent is the platform teal and the page background is white', async () => {
    const body = await sessionBody();
    expect(body.brandColor).toBe('#0d9488');
    expect(body.iframeBackgroundColor).toBe('#ffffff');
  });

  test('the page opens in Arabic on the card method', async () => {
    const body = await sessionBody();
    expect(body.display).toBe('ar');
    expect(body.defaultMethod).toBe('card');
  });

  test('both payment methods stay offered', async () => {
    const body = await sessionBody();
    expect(body.allowedMethods).toBe('card,wallet');
  });

  test('our own description and notes ride along', async () => {
    const body = await sessionBody();
    expect(body.description).toBe('مقرر دفع');
    const notes = (body.metaData as { displayNotes?: Record<string, string> } | undefined)?.displayNotes;
    expect(notes?.payment).toContain('كاشير');
    expect(Object.keys(notes ?? {}).length).toBeGreaterThan(0);
  });

  test('a gateway config can override the colours without touching the rest', async () => {
    const body = await sessionBody({
      mode: 'test',
      merchantRedirect: 'https://app.example/?payment_callback=success',
      brandColor: '#0ea5e9',
      iframeBackgroundColor: '#f8fafc',
    });
    expect(body.brandColor).toBe('#0ea5e9');
    expect(body.iframeBackgroundColor).toBe('#f8fafc');
    expect(body.allowedMethods).toBe('card,wallet');
  });
});

describe('Kashier session — the sheet shows what is being paid for', () => {
  test('the sheet header carries the course and the amount', async () => {
    const { readFileSync } = await import('node:fs');
    const SHEET = readFileSync('src/components/student/kashier-checkout-sheet.tsx', 'utf8');
    const DIALOG = readFileSync('src/components/student/payment-summary-dialog.tsx', 'utf8');
    expect(SHEET).toContain('courseLabel');
    expect(SHEET).toContain('amountLabel');
    expect(DIALOG).toContain('courseLabel={items[0]?.subjectName}');
    expect(DIALOG).toContain('amountLabel={`${totalAmount.toFixed(2)} ${currency}`}');
  });
});

// The spinner that sits over the gateway iframe must not outlive the frame's
// own load: the `contentLoaded` postMessage can be missed (the page can finish
// before our listener is attached), and a stuck spinner hides a checkout the
// student can already use.
describe('Kashier sheet — the loading overlay clears', () => {
  test('the frame load and a short safety timer both drop the overlay', () => {
    const src = readFileSync('src/components/student/kashier-checkout-sheet.tsx', 'utf8');
    expect(src).toContain('onLoad={() => setPhase((current) => (current === \'loading\' ? \'ready\' : current))}');
    expect(src).toContain('12000');
    expect(src).toContain("current === 'loading' ? 'ready' : current");
  });
});
