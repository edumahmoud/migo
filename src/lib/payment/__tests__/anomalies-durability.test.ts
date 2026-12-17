import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { recordPaymentAnomaly } from '@/lib/payment/anomalies';

function fakeClient(result: { error?: { code?: string; message?: string } | null; throws?: boolean }) {
  return {
    from() {
      const b: Record<string, unknown> = {};
      b.insert = async () => {
        if (result.throws) throw new Error('network down');
        return { error: result.error ?? null };
      };
      return b;
    },
  };
}

describe('payment anomaly durability', () => {
  test('a successful write reports recorded', async () => {
    const r = await recordPaymentAnomaly({ kind: 'amount_mismatch' }, fakeClient({}) as never);
    expect(r).toEqual({ recorded: true, duplicate: false });
  });

  test('a duplicate from a provider retry counts as recorded', async () => {
    const r = await recordPaymentAnomaly({ kind: 'amount_mismatch' }, fakeClient({ error: { code: '23505', message: 'duplicate key' } }) as never);
    expect(r).toEqual({ recorded: true, duplicate: true });
  });

  test('a failed write reports not recorded with its reason', async () => {
    const r = await recordPaymentAnomaly({ kind: 'amount_mismatch' }, fakeClient({ error: { code: '42P01', message: 'relation does not exist' } }) as never);
    expect(r.recorded).toBe(false);
    if (!r.recorded) expect(r.error).toContain('relation does not exist');
  });

  test('a thrown error is reported, not swallowed', async () => {
    const r = await recordPaymentAnomaly({ kind: 'amount_mismatch' }, fakeClient({ throws: true }) as never);
    expect(r.recorded).toBe(false);
  });

  const webhook = readFileSync('src/app/api/payment/webhook/route.ts', 'utf8');

  test('every mismatch exit answers 503 when the anomaly was not recorded', () => {
    const guards = webhook.match(/if \(!anomaly\.recorded\)/g) ?? [];
    expect(guards.length).toBe(4);
    const notRecorded = webhook.match(/anomaly_not_recorded/g) ?? [];
    expect(notRecorded.length).toBe(4);
    expect(webhook).toContain("{ status: 503 }");
  });

  test('no mismatch exit answers 200 before the guard', () => {
    for (const label of ['session_amount_mismatch', 'session_currency_mismatch', 'amount_mismatch', 'currency_mismatch']) {
      const idx = webhook.indexOf(`ignored: '${label}'`);
      expect(idx).toBeGreaterThan(-1);
      const guardIdx = webhook.lastIndexOf('if (!anomaly.recorded)', idx);
      expect(guardIdx).toBeGreaterThan(-1);
    }
  });
});
