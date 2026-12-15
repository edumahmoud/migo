import { describe, expect, test } from 'bun:test';
import vercelConfig from '../../../../vercel.json';

/**
 * The drain has to run on its own. Nothing else calls it: the queue only moves
 * when /api/cron/gateway-fee-drain is invoked, and until v302 nothing invoked it,
 * so every waiting job stayed unpriced.
 *
 * Vercel Hobby allows any number of cron jobs but each one only once a day, and an expression
 * that would run more often fails the deployment. Both schedules are therefore daily.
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

  test('the coins reconcile is declared too, and daily', () => {
    const entry = crons.find((c) => c.path === '/api/cron/coins-reconcile');
    expect(entry).toBeDefined();
    expect(entry?.schedule).toBe('0 4 * * *');
  });

  test('no cron runs more than once a day, which Hobby refuses at deploy time', () => {
    for (const cron of crons) {
      const [minute, hour] = cron.schedule.split(' ');
      expect(/\*/.test(minute)).toBe(false);
      expect(/\*|\//.test(hour)).toBe(false);
    }
  });
});
