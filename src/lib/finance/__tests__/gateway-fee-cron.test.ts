import { describe, expect, test } from 'bun:test';
import vercelConfig from '../../../../vercel.json';

/**
 * The drain has to run on its own. Nothing else calls it: the queue only moves
 * when /api/cron/gateway-fee-drain is invoked, and until v302 nothing invoked it,
 * so every waiting job stayed unpriced.
 *
 * Vercel Hobby allows one cron run a day, so the schedule has to be daily.
 */
describe('the gateway fee drain is scheduled', () => {
  const crons = (vercelConfig as { crons?: Array<{ path: string; schedule: string }> }).crons ?? [];

  test('the drain is in vercel.json', () => {
    const entry = crons.find((c) => c.path === '/api/cron/gateway-fee-drain');
    expect(entry).toBeDefined();
  });

  test('it runs exactly once a day, which is all Hobby allows', () => {
    const entry = crons.find((c) => c.path === '/api/cron/gateway-fee-drain');
    expect(entry?.schedule).toBe('0 3 * * *');
  });

  test('no other cron is declared, since Hobby allows only one', () => {
    expect(crons).toHaveLength(1);
  });
});
